import { DagInterface, DagNode } from "shared/validators";
import { ApiReqContext } from "back-end/types/api";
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
  DagActionResult,
  DagNodeFoundState,
  DagNodeHandler,
} from "back-end/src/services/dags";
import { startQueuedBreakdown } from "back-end/src/services/experiments";
import {
  SNAPSHOT_CANCELLED_ERROR,
  SNAPSHOT_INTERRUPTED_ERROR,
} from "back-end/src/services/snapshotCancellation";
import {
  SnapshotInProgressError,
  getErrorMessage,
  QueuedSnapshotSupersededError,
} from "back-end/src/util/errors";
import { isDuplicateKeyError } from "back-end/src/util/mongo.util";
import { logger } from "back-end/src/util/logger";

// A run that a user cancelled or a newer Overall Results update interrupted
// was stopped on purpose, so running it again would undo that.
const NON_RETRYABLE_EXPERIMENT_SNAPSHOT_ERRORS = [
  SNAPSHOT_INTERRUPTED_ERROR,
  SNAPSHOT_CANCELLED_ERROR,
  QUERY_CANCELLED_BY_USER_ERROR,
];

// A retry that started at once would spend every attempt on one short outage.
function retryStartAt(createdAt: Date, retryNumber: number): Date {
  const seconds = retryNumber === 1 ? 10 : retryNumber === 2 ? 30 : 45;
  return new Date(createdAt.getTime() + seconds * 1000);
}

// How long a snapshot may stay running without saving any queries before the
// DAG marks it as failed.
const UNSTARTED_EXPERIMENT_SNAPSHOT_STALE_MS = INCREMENTAL_LOCK_STALE_MS;

export function getExperimentSnapshotNodeState(
  snapshot: SnapshotRunStatus,
  now: Date,
  retryNumber = 0,
): DagNodeFoundState {
  switch (snapshot.status) {
    case "queued":
      return {
        status: "queued",
        deferred:
          retryNumber > 0 &&
          !!snapshot.dateCreated &&
          now < retryStartAt(snapshot.dateCreated, retryNumber),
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

async function startQueuedExperimentSnapshotNode(
  context: ApiReqContext,
  dag: DagInterface,
  node: DagNode,
): Promise<DagActionResult> {
  const snapshotId = node.targetId;
  const [snapshot] = await findSnapshotsByIds(context, [snapshotId]);
  if (!snapshot || snapshot.status !== "queued") return "skipped";

  // A worker can crash between inserting the retry and clearing its reservation.
  if (
    node.retryPending &&
    !(await context.models.dags.endRetryReservation(
      dag.id,
      node.id,
      snapshotId,
    ))
  ) {
    return "skipped";
  }

  const { runnerKind } = snapshot;
  const experiment = await getExperimentById(context, snapshot.experiment);
  if (!experiment || !runnerKind) {
    await deleteQueuedSnapshots(context, { ids: [snapshotId] });
    return "completed";
  }

  try {
    const queryRunner = await startQueuedBreakdown({
      queued: { ...snapshot, runnerKind },
      context,
      experiment,
    });
    return { running: queryRunner.waitForResults() };
  } catch (e) {
    if (e instanceof SnapshotInProgressError) return { blocked: "lock-busy" };
    if (e instanceof QueuedSnapshotSupersededError) {
      await deleteQueuedSnapshots(context, { ids: [snapshotId] });
      return "completed";
    }
    // The runner records failures after it claims the snapshot.
    await errorQueuedSnapshot(context, snapshotId, getErrorMessage(e));
    logger.error(
      { err: e, snapshotId },
      "Failed to start a queued experiment snapshot",
    );
    return "completed";
  }
}

async function retryExperimentSnapshotNode(
  context: ApiReqContext,
  dag: DagInterface,
  node: DagNode,
): Promise<DagActionResult> {
  // During recovery, targetId already points to the new attempt.
  const failedId = node.retryPending
    ? node.previousTargetIds[node.previousTargetIds.length - 1]
    : node.targetId;
  const [failed] = failedId
    ? await findSnapshotsByIds(context, [failedId])
    : [];
  if (!failed) {
    if (
      node.retryPending &&
      (await context.models.dags.endRetryReservation(
        dag.id,
        node.id,
        node.targetId,
      ))
    ) {
      return "completed";
    }
    return "skipped";
  }

  const clone = cloneSnapshotAsQueued(failed);
  const retry = node.retryPending ? { ...clone, id: node.targetId } : clone;
  if (
    !node.retryPending &&
    !(await context.models.dags.reserveRetry(dag.id, node, retry.id))
  ) {
    return "skipped";
  }
  let createdAt = retry.dateCreated;
  try {
    await createExperimentSnapshotModel({ context, data: retry });
  } catch (e) {
    // Another worker may have recovered the same reservation.
    if (!isDuplicateKeyError(e)) throw e;
    const [stored] = await findSnapshotsByIds(context, [retry.id]);
    createdAt = stored?.dateCreated ?? createdAt;
  }
  if (
    !(await context.models.dags.endRetryReservation(dag.id, node.id, retry.id))
  ) {
    await deleteQueuedSnapshots(context, { ids: [retry.id] });
    return "skipped";
  }
  const retryNumber =
    node.previousTargetIds.length + (node.retryPending ? 0 : 1);
  return { deferredUntil: retryStartAt(createdAt, retryNumber) };
}

export const experimentSnapshotDagNodeHandler: DagNodeHandler = {
  dangerousGetFoundStates: async (nodes) => {
    const retryNumbers = new Map(
      nodes.map((node) => [node.targetId, node.previousTargetIds.length]),
    );
    const targetIds = [...retryNumbers.keys()];
    const snapshots = await dangerousFindSnapshotStatusesByIds(targetIds);
    const now = new Date();
    return new Map(
      snapshots.map((snapshot) => [
        snapshot.id,
        getExperimentSnapshotNodeState(
          snapshot,
          now,
          retryNumbers.get(snapshot.id),
        ),
      ]),
    );
  },
  dangerousDropQueued: (targetId) =>
    dangerousDeleteQueuedSnapshotsByIds([targetId]),
  actions: {
    start: ({ context, dag, node }) =>
      startQueuedExperimentSnapshotNode(context, dag, node),
    retry: ({ context, dag, node }) =>
      retryExperimentSnapshotNode(context, dag, node),
    drop: async ({ context, node }) => {
      await deleteQueuedSnapshots(context, { ids: [node.targetId] });
      return "completed";
    },
    "fail-stalled": async ({ context, node }) => {
      const changed = await errorSnapshotIfStillRunning(
        context,
        node.targetId,
        { error: "The update did not start." },
        "unknown",
        { concludedBy: "dag" },
      );
      return changed ? "completed" : "skipped";
    },
  },
};
