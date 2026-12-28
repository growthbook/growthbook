import { DagInterface, DagNode } from "shared/validators";
import { ApiReqContext } from "back-end/types/api";
import { DagNodeHandler, getRetryStartAt } from "back-end/src/services/dags";

/**
 * Queues another attempt of a failed node, or finishes queueing one that a
 * crashed worker reserved. The node is pointed at the new target before that
 * target is stored, so a crash in between leaves a reservation to resume
 * instead of a queued target that no DAG knows about.
 */
export async function retryDagNode({
  context,
  dag,
  node,
  handler,
}: {
  context: ApiReqContext;
  dag: DagInterface;
  node: DagNode;
  handler: Pick<DagNodeHandler, "actions" | "retries">;
}): Promise<"completed" | "skipped" | { deferredUntil: Date }> {
  const { actions, retries } = handler;
  if (!retries) {
    throw new Error(`DAG nodes of type ${node.type} cannot be retried`);
  }

  const retryTargetId = node.retryPending
    ? node.targetId
    : retries.newTargetId();
  const failedTargetIds = node.retryPending
    ? node.previousTargetIds
    : [...node.previousTargetIds, node.targetId];
  const failedTargetId = failedTargetIds[failedTargetIds.length - 1];

  if (
    !node.retryPending &&
    !(await context.models.dags.reserveRetry(dag.id, node, retryTargetId))
  ) {
    return "skipped";
  }

  const retry = failedTargetId
    ? await retries.createRetry({ context, failedTargetId, retryTargetId })
    : null;
  const stillWanted = await context.models.dags.endRetryReservation(
    dag.id,
    node.id,
    retryTargetId,
  );
  if (!retry) return stillWanted ? "completed" : "skipped";
  if (!stillWanted) {
    await actions.drop({
      context,
      dag,
      node: { ...node, targetId: retryTargetId },
    });
    return "skipped";
  }
  return {
    deferredUntil: getRetryStartAt(retry.createdAt, failedTargetIds.length),
  };
}
