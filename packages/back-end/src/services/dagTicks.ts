import { getAgendaInstance } from "back-end/src/services/queueing";
import { logger } from "back-end/src/util/logger";

export const RUN_DAG_TICK = "runDagTick";

/**
 * Queues a tick for a DAG, which a job worker runs as soon as it sees it, or
 * once `delayMs` has passed.
 *
 * `coalesce` keeps one job per DAG, for a caller that asks again on a
 * schedule. Agenda drops a request made while that job is running, so a
 * caller that will not ask again must leave it off: every request is then its
 * own job. Ticks of the same DAG may overlap either way.
 */
export async function queueDagTick(
  organization: string,
  dagId: string,
  {
    coalesce = false,
    delayMs = 0,
  }: { coalesce?: boolean; delayMs?: number } = {},
): Promise<void> {
  const job = getAgendaInstance().create(RUN_DAG_TICK, { organization, dagId });
  if (coalesce) job.unique({ organization, dagId });
  job.schedule(new Date(Date.now() + delayMs));
  await job.save();
}

/**
 * Queues a tick once a node's run in this process is over, however it ended,
 * so the DAG moves on without waiting for the sweep. `finished` must settle
 * only after the run has stored its outcome.
 */
export function queueDagTickAfter(
  organization: string,
  dagId: string,
  finished: Promise<unknown>,
): void {
  finished
    .catch(() => {})
    .then(() => queueDagTick(organization, dagId))
    // The sweep covers a tick that could not be queued
    .catch((e) =>
      logger.error({ err: e, dagId }, "Failed to queue a DAG tick after a run"),
    );
}
