import { DagInterface, DagNode } from "shared/validators";
import { ExperimentSignalsInterface } from "shared/enterprise";
import { DagAction, DagNodeState } from "back-end/src/services/dags";
import { getErrorMessage } from "back-end/src/util/errors";
import { logger } from "back-end/src/util/logger";
import { ApiReqContext } from "back-end/types/api";
import { ReqContext } from "back-end/types/request";

export async function computeSignals(
  context: ReqContext | ApiReqContext,
  signalsId: string,
): Promise<void> {
  const signals = await context.models.experimentSignals.getById(signalsId);
  if (!signals) {
    throw new Error("Could not find the experiment signals to compute");
  }
  // TODO: compute the signals from the update's breakdowns
  await context.models.experimentSignals.update(signals, { status: "success" });
}

// How the DAG job runs an experiment-signals node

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

export async function applyExperimentSignalsNodeAction(
  context: ReqContext | ApiReqContext,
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
      return signals.deleteQueued([node.targetId]);
    case "fail-stalled":
      // Signals are computed within a tick, so they have no running state
      throw new Error("An experiment signals node cannot stall");
    default:
      action satisfies never;
      throw new Error(`Unknown DAG action: ${action}`);
  }
}
