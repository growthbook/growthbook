import Agenda, { Job } from "agenda";
import {
  DagInterface,
  DagNode,
  ExperimentSignalsInterface,
} from "shared/validators";
import { DagModel } from "back-end/src/models/DagModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { ExperimentSignalsModel } from "back-end/src/models/ExperimentSignalsModel";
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
import { QUERY_CANCELLED_BY_USER_ERROR } from "back-end/src/queryRunners/QueryRunner";
import {
  DagAction,
  DagNodeState,
  getDagActions,
} from "back-end/src/services/dags";
import { startQueuedBreakdown } from "back-end/src/services/experiments";
import { computeSignals } from "back-end/src/services/experimentSignals";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { getAgendaInstance } from "back-end/src/services/queueing";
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

const QUEUE_DAG_TICKS = "queueDagTicks";
const RUN_DAG_TICK = "runDagTick";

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
    "experiment-signals": [],
  };
  nodes.forEach((node) => targetIdsByType[node.type].push(node.targetId));

  const snapshots = new Map(
    (
      await dangerousFindSnapshotStatusesByIds(
        targetIdsByType["experiment-snapshot"],
      )
    ).map((snapshot) => [snapshot.id, snapshot]),
  );
  const signals = new Map(
    (
      await ExperimentSignalsModel.dangerousFindStatusesByIds(
        targetIdsByType["experiment-signals"],
      )
    ).map((doc) => [doc.id, doc.status]),
  );

  const now = new Date();
  return new Map(
    nodes.map((node) => {
      switch (node.type) {
        case "experiment-snapshot":
          return [
            node.targetId,
            getExperimentSnapshotNodeState(snapshots.get(node.targetId), now),
          ];
        case "experiment-signals":
          return [
            node.targetId,
            getExperimentSignalsNodeState(signals.get(node.targetId)),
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
        .filter((node) => stateOf(node).status === "queued")
        .map((node) => ({ type: "drop" as const, nodeId: node.id })),
      { type: "done" },
    ];
  }

  return getDagActions(
    dag,
    new Map(dag.nodes.map((node) => [node.id, stateOf(node)])),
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
    const job = getAgendaInstance().create(RUN_DAG_TICK, {
      organization: dag.organization,
      dagId: dag.id,
    });
    job.unique({ organization: dag.organization, dagId: dag.id });
    job.schedule(new Date());
    await job.save();
  }
}

/** Deletes a node's target if it is still queued, with no organization context. */
async function dangerousDropQueuedNode(node: DagNode): Promise<void> {
  switch (node.type) {
    case "experiment-snapshot":
      return dangerousDeleteQueuedSnapshotsByIds([node.targetId]);
    case "experiment-signals":
      return ExperimentSignalsModel.dangerousDeleteQueuedByIds([node.targetId]);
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
        if (!failed) await context.models.dags.markDone(dag.id);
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
        case "experiment-signals":
          await applyExperimentSignalsNodeAction(
            context,
            dag,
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

// How long a snapshot may stay running without saving any queries before the
// DAG marks it as failed.
const UNSTARTED_EXPERIMENT_SNAPSHOT_STALE_MS = INCREMENTAL_LOCK_STALE_MS;

export function getExperimentSnapshotNodeState(
  snapshot: SnapshotRunStatus | undefined,
  now: Date,
): DagNodeState {
  // Cancelling a running snapshot deletes it
  if (!snapshot) return { status: "missing" };
  switch (snapshot.status) {
    case "queued":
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
      return startQueuedExperimentSnapshotNode(context, node.targetId);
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
  snapshotId: string,
): Promise<void> {
  const [snapshot] = await findSnapshotsByIds(context, [snapshotId]);
  if (!snapshot || snapshot.status !== "queued") return;

  const { runnerKind } = snapshot;
  const experiment = await getExperimentById(context, snapshot.experiment);
  if (!experiment || !runnerKind) {
    await deleteQueuedSnapshots(context, { ids: [snapshotId] });
    return;
  }

  try {
    await startQueuedBreakdown({
      queued: { ...snapshot, runnerKind },
      context,
      experiment,
    });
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
  const [failed] = await findSnapshotsByIds(context, [node.targetId]);
  if (!failed) return;

  const retry = cloneSnapshotAsQueued(failed);
  // The node points at the new attempt before it is stored, so a failure
  // between the two never leaves a queued snapshot that no DAG will start.
  if (!(await context.models.dags.replaceNodeTarget(dag.id, node, retry.id))) {
    // Another tick already retried this attempt
    return;
  }
  await createExperimentSnapshotModel({ context, data: retry });
}

// Experiment signals handling below here

export function getExperimentSignalsNodeState(
  status: ExperimentSignalsInterface["status"] | undefined,
): DagNodeState {
  if (!status) return { status: "missing" };
  switch (status) {
    case "queued":
    case "success":
      return { status };
    case "error":
      return { status: "error", retryable: true };
    default:
      status satisfies never;
      throw new Error(`Unknown experiment signals status: ${status}`);
  }
}

async function applyExperimentSignalsNodeAction(
  context: AgendaJobContext,
  dag: DagInterface,
  node: DagNode,
  action: Exclude<DagAction["type"], "done">,
): Promise<void> {
  const signals = context.models.experimentSignals;
  switch (action) {
    case "start":
      try {
        await computeSignals(context, node.targetId);
      } catch (e) {
        await signals.errorQueued(node.targetId, getErrorMessage(e));
        logger.error(
          { err: e, signalsId: node.targetId },
          "Failed to compute experiment signals",
        );
      }
      return;
    case "retry":
      // The attempt is recorded before the document is queued again, so a
      // failure between the two never leaves it to be retried without limit.
      if (
        await context.models.dags.replaceNodeTarget(dag.id, node, node.targetId)
      ) {
        await signals.updateById(node.targetId, {
          status: "queued",
          error: undefined,
        });
      }
      return;
    case "drop":
      return signals.deleteQueued({ ids: [node.targetId] });
    case "fail-stalled":
      // Signals are computed within a tick, so they have no running state
      throw new Error("An experiment signals node cannot stall");
    default:
      action satisfies never;
      throw new Error(`Unknown DAG action: ${action}`);
  }
}
