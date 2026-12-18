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

export async function notifyDagRunEnded(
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

export function trackDagRun(
  organization: string,
  dagId: string,
  running: Promise<void>,
): void {
  const onSettled = () => notifyDagRunEnded(organization, dagId);
  // A failure can trigger a retry or cleanup.
  running.then(onSettled, onSettled);
}
