import { DagActionResult } from "back-end/src/services/dags";
import { getAgendaInstance } from "back-end/src/services/queueing";
import { logger } from "back-end/src/util/logger";

export const RUN_DAG_TICK = "runDagTick";

export async function queueDagTick(
  organization: string,
  dagId: string,
  {
    coalesce,
    runAt = new Date(),
  }: { coalesce?: "sweep" | "lock"; runAt?: Date } = {},
): Promise<void> {
  const job = getAgendaInstance().create(RUN_DAG_TICK, { organization, dagId });
  if (coalesce === "sweep") job.unique({ organization, dagId });
  if (coalesce === "lock") {
    // A pending tick can recheck the lock, but a running tick cannot.
    job.unique(
      {
        "data.organization": organization,
        "data.dagId": dagId,
        nextRunAt: { $lte: runAt },
      },
      { insertOnly: true },
    );
  }
  job.schedule(runAt);
  await job.save();
}

async function notifyDagRunEnded(
  organization: string,
  dagId: string,
): Promise<void> {
  try {
    await queueDagTick(organization, dagId);
  } catch (e) {
    // The periodic sweep recovers missed wakeups.
    logger.error({ err: e, dagId }, "Failed to queue a DAG tick after a run");
  }
}

export async function executeDagAction<T extends DagActionResult>(
  organization: string,
  dagId: string,
  action: () => Promise<T>,
): Promise<T> {
  const result = await action();
  if (typeof result !== "object") return result;
  if ("running" in result) {
    const onSettled = () => notifyDagRunEnded(organization, dagId);
    // A failure can trigger a retry or cleanup.
    result.running.then(onSettled, onSettled);
  } else if ("deferredUntil" in result) {
    await queueDagTick(organization, dagId, { runAt: result.deferredUntil });
  }
  return result;
}

export async function startInitialDagNode<T>(
  organization: string,
  dagId: string,
  start: () => Promise<{ value: T; running: Promise<void> }>,
  cleanUp: (error: unknown) => Promise<void>,
): Promise<T> {
  try {
    const result = await executeDagAction(organization, dagId, start);
    return result.value;
  } catch (error) {
    await cleanUp(error);
    await notifyDagRunEnded(organization, dagId);
    throw error;
  }
}
