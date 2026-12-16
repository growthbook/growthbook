import { getAgendaInstance } from "back-end/src/services/queueing";
import { logger } from "back-end/src/util/logger";

export const RUN_DAG_TICK = "runDagTick";

export async function queueDagTick(
  organization: string,
  dagId: string,
  {
    coalesce = false,
    delayMs = 0,
  }: { coalesce?: boolean; delayMs?: number } = {},
): Promise<void> {
  const job = getAgendaInstance().create(RUN_DAG_TICK, { organization, dagId });
  // Agenda can lose a one-off wakeup if it matches a running job.
  if (coalesce) job.unique({ organization, dagId });
  job.schedule(new Date(Date.now() + delayMs));
  await job.save();
}

export function queueDagTickAfter(
  organization: string,
  dagId: string,
  finished: Promise<unknown>,
): void {
  finished
    // A failure can trigger a retry or cleanup.
    .catch(() => {})
    .then(() => queueDagTick(organization, dagId))
    // The periodic sweep recovers missed wakeups.
    .catch((e) =>
      logger.error({ err: e, dagId }, "Failed to queue a DAG tick after a run"),
    );
}
