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
import { DagNodeFoundState, DagNodeHandler } from "back-end/src/services/dags";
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
import {
  queueDagTick,
  queueDagTickAfter,
} from "back-end/src/services/dagTicks";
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
const RETRY_START_DELAY_MS = 40 * 1000;

// How long a snapshot may stay running without saving any queries before the
// DAG marks it as failed.
const UNSTARTED_EXPERIMENT_SNAPSHOT_STALE_MS = INCREMENTAL_LOCK_STALE_MS;

export function getExperimentSnapshotNodeState(
  snapshot: SnapshotRunStatus,
  now: Date,
  isRetry = false,
): DagNodeFoundState {
  switch (snapshot.status) {
    case "queued":
      return {
        status:
          isRetry &&
          !!snapshot.dateCreated &&
          now.getTime() - snapshot.dateCreated.getTime() < RETRY_START_DELAY_MS
            ? "retry-delayed"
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

async function startQueuedExperimentSnapshotNode(
  context: ApiReqContext,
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
  context: ApiReqContext,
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

export const experimentSnapshotDagNodeHandler: DagNodeHandler = {
  // A snapshot that is not found was deleted, as cancelling a running one does
  dangerousGetFoundStates: async (nodes) => {
    const targets = new Map(nodes.map((node) => [node.targetId, node]));
    const targetIds = [...targets.keys()];
    const snapshots = await dangerousFindSnapshotStatusesByIds(targetIds);
    const now = new Date();
    return new Map(
      snapshots.map((snapshot) => [
        snapshot.id,
        getExperimentSnapshotNodeState(
          snapshot,
          now,
          !!targets.get(snapshot.id)?.previousTargetIds.length,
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
    drop: ({ context, node }) =>
      deleteQueuedSnapshots(context, { ids: [node.targetId] }),
    "fail-stalled": async ({ context, node }) => {
      await errorSnapshotIfStillRunning(
        context,
        node.targetId,
        { error: "The update did not start." },
        "unknown",
        { concludedBy: "dag" },
      );
    },
  },
};
