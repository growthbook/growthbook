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
  hasNewerIncrementalOverallUpdate,
  SnapshotRunStatus,
} from "back-end/src/models/ExperimentSnapshotModel";
import { INCREMENTAL_LOCK_STALE_MS } from "back-end/src/models/IncrementalRefreshModel";
import { QUERY_CANCELLED_BY_USER_ERROR } from "back-end/src/queryRunners/QueryExecutor";
import {
  DagActionResult,
  DagNodeFoundState,
  DagNodeHandler,
  DagNodeRetries,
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
import { generateId } from "back-end/src/util/uuid";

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
  snapshot: SnapshotRunStatus,
  now: Date,
): DagNodeFoundState {
  switch (snapshot.status) {
    case "queued":
      return { status: "queued", createdAt: snapshot.dateCreated };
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
): Promise<DagActionResult> {
  const [snapshot] = await findSnapshotsByIds(context, [snapshotId]);
  if (!snapshot || snapshot.status !== "queued") return "skipped";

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
    if (e instanceof SnapshotInProgressError) return "blocked";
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

const createSnapshotRetry: DagNodeRetries["createRetry"] = async ({
  context,
  failedTargetId,
  retryTargetId,
}) => {
  const [failed] = await findSnapshotsByIds(context, [failedTargetId]);
  if (!failed) return null;
  // A newer Overall Results update deletes the breakdowns still queued behind
  // an older one, so a retry stored after that would bring one back.
  if (
    failed.sourceSnapshotId &&
    (await hasNewerIncrementalOverallUpdate(context, failed.sourceSnapshotId))
  ) {
    return null;
  }

  const retry = { ...cloneSnapshotAsQueued(failed), id: retryTargetId };
  try {
    await createExperimentSnapshotModel({ context, data: retry });
    return { createdAt: retry.dateCreated };
  } catch (e) {
    if (!isDuplicateKeyError(e)) throw e;
    const [stored] = await findSnapshotsByIds(context, [retryTargetId]);
    return { createdAt: stored?.dateCreated ?? retry.dateCreated };
  }
};

export const experimentSnapshotDagNodeHandler: DagNodeHandler = {
  dangerousGetFoundStates: async (nodes) => {
    const targetIds = [...new Set(nodes.map((node) => node.targetId))];
    const snapshots = await dangerousFindSnapshotStatusesByIds(targetIds);
    const now = new Date();
    return new Map(
      snapshots.map((snapshot) => [
        snapshot.id,
        getExperimentSnapshotNodeState(snapshot, now),
      ]),
    );
  },
  dangerousDropQueued: (targetId) =>
    dangerousDeleteQueuedSnapshotsByIds([targetId]),
  actions: {
    start: ({ context, node }) =>
      startQueuedExperimentSnapshotNode(context, node.targetId),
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
  retries: {
    newTargetId: () => generateId("snp_"),
    createRetry: createSnapshotRetry,
  },
};
