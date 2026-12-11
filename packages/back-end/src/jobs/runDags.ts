import Agenda, { Job } from "agenda";
import { DagInterface, DagNode } from "shared/validators";
import { DagModel } from "back-end/src/models/DagModel";
import { DimensionFindingsModel } from "back-end/src/enterprise/models/DimensionFindingsModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import {
  cloneSnapshotAsQueued,
  createExperimentSnapshotModel,
  dangerousDeleteQueuedSnapshotsByIds,
  dangerousFindSnapshotStatusesByIds,
  deleteQueuedSnapshots,
  errorQueuedSnapshot,
  errorSnapshotIfStillRunning,
  findSnapshotsByIds,
  SnapshotRunStatus,
} from "back-end/src/models/ExperimentSnapshotModel";
import { INCREMENTAL_LOCK_STALE_MS } from "back-end/src/models/IncrementalRefreshModel";
import { QUERY_CANCELLED_BY_USER_ERROR } from "back-end/src/queryRunners/QueryExecutor";
import {
  DagAction,
  DagNodeState,
  getDagActions,
} from "back-end/src/services/dags";
import { startQueuedBreakdown } from "back-end/src/services/experiments";
import {
  queueDagTick,
  queueDagTickAfter,
  RUN_DAG_TICK,
} from "back-end/src/services/dagTicks";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import {
  SNAPSHOT_CANCELLED_ERROR,
  SNAPSHOT_INTERRUPTED_ERROR,
} from "back-end/src/services/snapshotCancellation";
import {
  SnapshotInProgressError,
  getErrorMessage,
  QueuedSnapshotSupersededError,
} from "back-end/src/util/errors";
import { logger } from "back-end/src/util/logger";
import { isDuplicateKeyError } from "back-end/src/util/mongo.util";

const QUEUE_DAG_TICKS = "queueDagTicks";

type RunDagTickJob = Job<{ organization: string; dagId: string }>;

type AgendaJobContext = Awaited<
  ReturnType<typeof getContextForAgendaJobByOrgId>
>;

export default async function (agenda: Agenda) {
  agenda.define(QUEUE_DAG_TICKS, sweepDags);
  agenda.define(RUN_DAG_TICK, runDagTick);

  const sweepJob = agenda.create(QUEUE_DAG_TICKS, {});
  sweepJob.unique({});
  sweepJob.repeatEvery("1 minute");
  await sweepJob.save();
}

/** The state of each node's current attempt, keyed by target ID, in one query per node type. */
async function getStatesByTargetId(
  nodes: DagNode[],
): Promise<Map<string, DagNodeState>> {
  const targetIdsByType: Record<DagNode["type"], string[]> = {
    "experiment-snapshot": [],
    "dimension-findings-cleanup": [],
  };
  nodes.forEach((node) => targetIdsByType[node.type].push(node.targetId));

  const snapshots = new Map(
    (
      await dangerousFindSnapshotStatusesByIds(
        targetIdsByType["experiment-snapshot"],
      )
    ).map((snapshot) => [snapshot.id, snapshot]),
  );
  const findings = new Map(
    (
      await DimensionFindingsModel.dangerousFindCompletionByIds(
        targetIdsByType["dimension-findings-cleanup"],
      )
    ).map((doc) => [doc.id, doc]),
  );

  const now = new Date();
  return new Map(
    nodes.map((node) => {
      switch (node.type) {
        case "experiment-snapshot":
          return [
            node.targetId,
            getExperimentSnapshotNodeState(
              snapshots.get(node.targetId),
              now,
              node.previousTargetIds.length > 0,
            ),
          ];
        case "dimension-findings-cleanup":
          return [
            node.targetId,
            getDimensionFindingsCleanupNodeState(findings.get(node.targetId)),
          ];
        default:
          node.type satisfies never;
          throw new Error(`Unknown DAG node type: ${node.type}`);
      }
    }),
  );
}

// A DAG older than this is closed as it stands, so one that can never finish
// stops being read on every sweep.
const DAG_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const DAG_CLOSE_WITHOUT_TICK_GRACE_MS = 60 * 60 * 1000;

export function getActions(
  dag: Pick<DagInterface, "nodes" | "dateCreated">,
  statesByTargetId: Map<string, DagNodeState>,
  now: Date,
): DagAction[] {
  const stateOf = (node: DagNode): DagNodeState =>
    statesByTargetId.get(node.targetId) ?? { status: "missing" };

  if (now.getTime() - dag.dateCreated.getTime() > DAG_MAX_AGE_MS) {
    // Nothing would ever start a node left queued by a DAG that is done
    return [
      ...dag.nodes
        .filter((node) => ["queued", "waiting"].includes(stateOf(node).status))
        .map((node) => ({ type: "drop" as const, nodeId: node.id })),
      { type: "done" },
    ];
  }

  return getDagActions(
    dag,
    new Map(
      dag.nodes.map((node) => {
        const state = stateOf(node);
        // A tick reserved this retry and may have stopped before storing it
        if (state.status === "missing" && node.retryPending) {
          return [node.id, { status: "pending" }];
        }
        return [node.id, state];
      }),
    ),
  );
}

// Every active DAG and its snapshots' statuses are read each minute.
// A DAG whose queued node can never start stays active until DAG_MAX_AGE_MS,
// unless its experiment is updated first. Lower the cap if that list grows.
export async function sweepDags() {
  const dags = await DagModel.dangerousFindAllActive();
  const states = await getStatesByTargetId(dags.flatMap((dag) => dag.nodes));
  const now = new Date();

  for (const dag of dags) {
    // A tick closes its own DAG at the cap. One still active well past it has
    // a tick that cannot do so (for example its organization was deleted), so
    // it is closed here without one.
    if (
      now.getTime() - dag.dateCreated.getTime() >
      DAG_MAX_AGE_MS + DAG_CLOSE_WITHOUT_TICK_GRACE_MS
    ) {
      for (const node of dag.nodes) await dangerousDropQueuedNode(node);
      await DagModel.dangerousMarkDone(dag.id);
      continue;
    }
    if (!getActions(dag, states, now).length) continue;
    await queueDagTick(dag.organization, dag.id, { coalesce: true });
  }
}

/** Drops a node's target if it is still queued, with no organization context. */
async function dangerousDropQueuedNode(node: DagNode): Promise<void> {
  switch (node.type) {
    case "experiment-snapshot":
      return dangerousDeleteQueuedSnapshotsByIds([node.targetId]);
    case "dimension-findings-cleanup":
      // Cleanup still runs for a DAG that is closed as it stands
      return DimensionFindingsModel.dangerousMarkComplete(node.targetId);
    default:
      node.type satisfies never;
      throw new Error(`Unknown DAG node type: ${node.type}`);
  }
}

export async function runDagTick(job: RunDagTickJob) {
  const { organization, dagId } = job.attrs.data ?? {};
  if (!organization || !dagId) return;

  const context = await getContextForAgendaJobByOrgId(organization);
  const dag = await context.models.dags.getById(dagId);
  if (!dag || dag.status !== "active") return;

  const actions = getActions(
    dag,
    await getStatesByTargetId(dag.nodes),
    new Date(),
  );
  let failed = false;
  for (const action of actions) {
    try {
      if (action.type === "done") {
        // Left active after a failure so the next sweep tries again
        if (!failed) await context.models.dags.markDone(dag);
        continue;
      }
      const node = dag.nodes.find((n) => n.id === action.nodeId);
      if (!node) continue;
      switch (node.type) {
        case "experiment-snapshot":
          await applyExperimentSnapshotNodeAction(
            context,
            dag,
            node,
            action.type,
          );
          break;
        case "dimension-findings-cleanup":
          await applyDimensionFindingsCleanupNodeAction(
            context,
            node,
            action.type,
          );
          break;
        default:
          node.type satisfies never;
          throw new Error(`Unknown DAG node type: ${node.type}`);
      }
    } catch (e) {
      failed = true;
      logger.error(
        { err: e, dagId: dag.id, action },
        "Failed to apply a DAG action",
      );
    }
  }
}

// Experiment snapshot handling below here

// A run that a user cancelled or a newer Overall Results update interrupted
// was stopped on purpose, so running it again would undo that.
const NON_RETRYABLE_EXPERIMENT_SNAPSHOT_ERRORS = [
  SNAPSHOT_INTERRUPTED_ERROR,
  SNAPSHOT_CANCELLED_ERROR,
  QUERY_CANCELLED_BY_USER_ERROR,
];

// A retry that started at once would spend every attempt on one short outage.
const RETRY_START_DELAY_MS = 40 * 1000;

// How long a snapshot may stay running without saving any queries before the
// DAG marks it as failed.
const UNSTARTED_EXPERIMENT_SNAPSHOT_STALE_MS = INCREMENTAL_LOCK_STALE_MS;

export function getExperimentSnapshotNodeState(
  snapshot: SnapshotRunStatus | undefined,
  now: Date,
  isRetry = false,
): DagNodeState {
  // Cancelling a running snapshot deletes it
  if (!snapshot) return { status: "missing" };
  switch (snapshot.status) {
    case "queued":
      return {
        status:
          isRetry &&
          !!snapshot.dateCreated &&
          now.getTime() - snapshot.dateCreated.getTime() < RETRY_START_DELAY_MS
            ? "waiting"
            : "queued",
      };
    case "success":
      return { status: snapshot.status };
    case "running":
      return {
        status: "running",
        stalled:
          snapshot.queryCount === 0 &&
          !!snapshot.runStarted &&
          now.getTime() - snapshot.runStarted.getTime() >
            UNSTARTED_EXPERIMENT_SNAPSHOT_STALE_MS,
      };
    case "error":
      return {
        status: "error",
        retryable: !NON_RETRYABLE_EXPERIMENT_SNAPSHOT_ERRORS.some((error) =>
          snapshot.error?.startsWith(error),
        ),
      };
    default:
      snapshot.status satisfies never;
      throw new Error(`Unknown snapshot status: ${snapshot.status}`);
  }
}

async function applyExperimentSnapshotNodeAction(
  context: AgendaJobContext,
  dag: DagInterface,
  node: DagNode,
  action: Exclude<DagAction["type"], "done">,
): Promise<void> {
  switch (action) {
    case "start":
      return startQueuedExperimentSnapshotNode(context, dag, node);
    case "retry":
      return retryExperimentSnapshotNode(context, dag, node);
    case "drop":
      return deleteQueuedSnapshots(context, { ids: [node.targetId] });
    case "fail-stalled":
      await errorSnapshotIfStillRunning(
        context,
        node.targetId,
        { error: "The update did not start." },
        "unknown",
        { concludedBy: "dag" },
      );
      return;
    default:
      action satisfies never;
      throw new Error(`Unknown DAG action: ${action}`);
  }
}

async function startQueuedExperimentSnapshotNode(
  context: AgendaJobContext,
  dag: DagInterface,
  node: DagNode,
): Promise<void> {
  const snapshotId = node.targetId;
  const [snapshot] = await findSnapshotsByIds(context, [snapshotId]);
  if (!snapshot || snapshot.status !== "queued") return;

  // The retry is stored, so its reservation is over. Left in place, a run
  // that is later cancelled (and so deleted) would be stored again.
  if (
    node.retryPending &&
    !(await context.models.dags.endRetryReservation(
      dag.id,
      node.id,
      snapshotId,
    ))
  ) {
    return;
  }

  const { runnerKind } = snapshot;
  const experiment = await getExperimentById(context, snapshot.experiment);
  if (!experiment || !runnerKind) {
    await deleteQueuedSnapshots(context, { ids: [snapshotId] });
    return;
  }

  try {
    const queryRunner = await startQueuedBreakdown({
      queued: { ...snapshot, runnerKind },
      context,
      experiment,
    });
    queueDagTickAfter(dag.organization, dag.id, queryRunner.waitForResults());
  } catch (e) {
    // The lock was refused: it stays queued for the next sweep, at no cost
    if (e instanceof SnapshotInProgressError) return;
    if (e instanceof QueuedSnapshotSupersededError) {
      await deleteQueuedSnapshots(context, { ids: [snapshotId] });
      return;
    }
    // Only matches a failure before the snapshot started; a later one was
    // already recorded on the running snapshot.
    await errorQueuedSnapshot(context, snapshotId, getErrorMessage(e));
    logger.error(
      { err: e, snapshotId },
      "Failed to start a queued experiment snapshot",
    );
  }
}

async function retryExperimentSnapshotNode(
  context: AgendaJobContext,
  dag: DagInterface,
  node: DagNode,
): Promise<void> {
  // A reserved retry is one that a tick may not have finished storing. It is
  // stored again from the attempt that failed, under the ID that was reserved.
  const failedId = node.retryPending
    ? node.previousTargetIds[node.previousTargetIds.length - 1]
    : node.targetId;
  const [failed] = failedId
    ? await findSnapshotsByIds(context, [failedId])
    : [];
  if (!failed) {
    // Nothing to retry from. Without its reservation the node is finished.
    if (
      node.retryPending &&
      (await context.models.dags.endRetryReservation(
        dag.id,
        node.id,
        node.targetId,
      ))
    ) {
      await queueDagTick(dag.organization, dag.id);
    }
    return;
  }

  const clone = cloneSnapshotAsQueued(failed);
  const retry = node.retryPending ? { ...clone, id: node.targetId } : clone;
  if (
    !node.retryPending &&
    !(await context.models.dags.reserveRetry(dag.id, node, retry.id))
  ) {
    // Another tick already retried this attempt
    return;
  }
  try {
    await createExperimentSnapshotModel({ context, data: retry });
  } catch (e) {
    // Another tick stored this same retry first
    if (!isDuplicateKeyError(e)) throw e;
  }
  if (
    !(await context.models.dags.endRetryReservation(dag.id, node.id, retry.id))
  ) {
    await deleteQueuedSnapshots(context, { ids: [retry.id] });
    return;
  }
  // This tick's actions were decided before the retry existed
  await queueDagTick(dag.organization, dag.id, {
    delayMs: RETRY_START_DELAY_MS,
  });
}

// Dimension findings cleanup handling below here

export function getDimensionFindingsCleanupNodeState(
  findings: { completedAt: Date | null } | undefined,
): DagNodeState {
  // Deleting the update's snapshot deletes its findings
  if (!findings) return { status: "missing" };
  return { status: findings.completedAt === null ? "queued" : "success" };
}

/**
 * A breakdown stores its rows before it claims its snapshot and publishes them
 * after, so a cleanup landing in between would close the document over rows
 * that had already earned publication. Those are published here instead.
 */
async function publishWonDimensionFindings(
  context: AgendaJobContext,
  findingsId: string,
): Promise<void> {
  const doc = await context.models.dimensionFindings.getById(findingsId);
  if (!doc) return;

  const prepared = Object.entries(doc.dimensions).flatMap(
    ([dimensionId, entry]) =>
      entry.status === "prepared" && entry.snapshotId
        ? [{ dimensionId, breakdownSnapshotId: entry.snapshotId }]
        : [],
  );
  if (!prepared.length) return;

  const succeeded = new Set(
    (
      await dangerousFindSnapshotStatusesByIds(
        prepared.map((entry) => entry.breakdownSnapshotId),
      )
    )
      .filter((snapshot) => snapshot.status === "success")
      .map((snapshot) => snapshot.id),
  );

  for (const { dimensionId, breakdownSnapshotId } of prepared) {
    if (!succeeded.has(breakdownSnapshotId)) continue;
    await context.models.dimensionFindings.promoteDimensionFindingsEntry(
      doc.snapshotId,
      dimensionId,
      breakdownSnapshotId,
    );
  }
}

async function applyDimensionFindingsCleanupNodeAction(
  context: AgendaJobContext,
  node: DagNode,
  action: Exclude<DagAction["type"], "done">,
): Promise<void> {
  switch (action) {
    // drop: cleanup still runs for a DAG that is closed as it stands
    case "start":
    case "drop":
      await publishWonDimensionFindings(context, node.targetId);
      await context.models.dimensionFindings.markComplete(node.targetId);
      return;
    // The node is never running or failed
    case "retry":
    case "fail-stalled":
      return;
    default:
      action satisfies never;
      throw new Error(`Unknown DAG action: ${action}`);
  }
}
