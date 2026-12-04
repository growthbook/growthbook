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
import { DagNodeHandler, DagNodeState } from "back-end/src/services/dags";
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
import { logger } from "back-end/src/util/logger";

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

async function startQueuedExperimentSnapshotNode(
  context: ApiReqContext,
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
  context: ApiReqContext,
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

export const experimentSnapshotDagNodeHandler: DagNodeHandler = {
  dangerousGetStates: async (targetIds, now) => {
    const snapshots = new Map(
      (await dangerousFindSnapshotStatusesByIds(targetIds)).map((snapshot) => [
        snapshot.id,
        snapshot,
      ]),
    );
    return new Map(
      targetIds.map((id) => [
        id,
        getExperimentSnapshotNodeState(snapshots.get(id), now),
      ]),
    );
  },
  dangerousDropQueued: dangerousDeleteQueuedSnapshotsByIds,
  actions: {
    start: ({ context, node }) =>
      startQueuedExperimentSnapshotNode(context, node.targetId),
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
