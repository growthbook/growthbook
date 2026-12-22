import { getAgendaInstance } from "back-end/src/services/queueing";
import { logger } from "back-end/src/util/logger";

export const RUN_DAG_TICK = "runDagTick";

export async function queueDagTick(
  organization: string,
  dagId: string,
  {
    coalesce,
    runAt = new Date(),
  }: { coalesce?: "sweep" | "blocked"; runAt?: Date } = {},
): Promise<void> {
  const job = getAgendaInstance().create(RUN_DAG_TICK, { organization, dagId });
  if (coalesce === "sweep") job.unique({ organization, dagId });
  if (coalesce === "blocked") {
    // A tick already waiting to run can do the recheck, but a running one cannot.
    job.unique(
      {
        "data.organization": organization,
        "data.dagId": dagId,
        nextRunAt: { $lte: runAt },
        lockedAt: null,
      },
      { insertOnly: true },
    );
  }
  job.schedule(runAt);
  await job.save();
}

/** Asks for the DAG to be checked now rather than at the next sweep. */
export async function requestDagTick(
  organization: string,
  dagId: string,
): Promise<void> {
  try {
    await queueDagTick(organization, dagId);
  } catch (e) {
    // The periodic sweep recovers missed requests.
    logger.error({ err: e, dagId }, "Failed to request a DAG tick");
  }
}

export function requestDagTickAfter(
  organization: string,
  dagId: string,
  run: Promise<void>,
): void {
  const onSettled = () => requestDagTick(organization, dagId);
  // A failure can trigger a retry or cleanup.
  run.then(onSettled, onSettled);
}
