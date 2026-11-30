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
