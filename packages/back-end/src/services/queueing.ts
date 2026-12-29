import { setImmediate } from "node:timers/promises";
import Agenda, {
  DefineOptions,
  Job,
  JobAttributesData,
  Processor,
} from "agenda";
import mongoose from "mongoose";
import { GB_AGENDA_DEFAULT_LOCK_LIMIT } from "back-end/src/util/secrets";
import { getCollection } from "back-end/src/util/mongo.util";
import { logger } from "back-end/src/util/logger";
import { trackJob } from "./tracing";
import { addJobLifecycleChecks } from "./jobLifecycle";
import { runAsRequestSource } from "./growthbook";

const AGENDA_COLLECTION = "agendaJobs";
export const getAgendaJobs = () => getCollection(AGENDA_COLLECTION);

let agendaInstance: Agenda | null = null;
let shuttingDown = false;

// What a job logs, the system did.
const runAsSystem =
  <T extends JobAttributesData>(fn: (job: Job<T>) => Promise<void>) =>
  (job: Job<T>) =>
    runAsRequestSource("system", () => fn(job));

export function createAgenda() {
  const agenda = new Agenda({
    // Cosmos DB's MongoDB API only supports one sort field for findOneAndUpdate.
    sort: { nextRunAt: 1 },
    defaultLockLimit: GB_AGENDA_DEFAULT_LOCK_LIMIT,
    defaultLockLifetime: 10 * 60 * 1000,
  }).mongo(mongoose.connection.db, AGENDA_COLLECTION);
  const originalDefine = agenda.define;

  agenda.define = function <T>(
    this: Agenda,
    name: string,
    options: DefineOptions | Processor<T>,
    processor?: Processor<T>,
  ): void {
    if (!processor) {
      processor = options as Processor<T>;
      options = {};
    }

    originalDefine.call(
      this,
      name,
      options as DefineOptions | Processor<unknown>,
      // @ts-expect-error Agenda's Processor<T> is incompatible with Processor<JobAttributesData> - T may not extend JobAttributesData
      runAsSystem(trackJob(name, addJobLifecycleChecks(processor))),
    );
  };

  return agenda;
}

export function getAgendaInstance() {
  return (agendaInstance ??= createAgenda());
}

export async function startAgenda() {
  if (shuttingDown) return;
  const agenda = getAgendaInstance();
  await agenda.start();
  // The signal may arrive while Agenda waits for its index to be created.
  if (shuttingDown) {
    await agenda.drain();
  }
}

// Agenda emits complete without awaiting async failure listeners.
const retriesByWorker = new WeakMap<Agenda, Set<Promise<void>>>();

export function onJobFailure<T extends Job>(
  agenda: Agenda,
  name: string,
  retry: (job: T) => Promise<void>,
) {
  const pendingRetries =
    retriesByWorker.get(agenda) ?? new Set<Promise<void>>();
  retriesByWorker.set(agenda, pendingRetries);
  agenda.on("fail:" + name, async (error: Error, job: T) => {
    const pending = retry(job);
    pendingRetries.add(pending);
    try {
      await pending;
    } catch (err) {
      logger.error(
        { err, jobName: name, jobId: job.attrs._id, cause: error.message },
        "Failed to schedule Agenda retry",
      );
    } finally {
      pendingRetries.delete(pending);
    }
  });
}

export async function drainAgenda(agenda: Agenda, timeoutMs: number) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const timedOut = new Promise<false>((resolve) => {
    deadline.addEventListener("abort", () => resolve(false), { once: true });
  });
  async function drain() {
    await agenda.drain();
    // Agenda 5 removes the last running job after emitting complete.
    await setImmediate();
    // stop() unlocks even running jobs, which need their leases for crash recovery.
    if (deadline.aborted) return false;
    await Promise.all([
      agenda.stop(),
      Promise.allSettled(retriesByWorker.get(agenda) ?? []),
    ]);
    return true;
  }
  return Promise.race([drain(), timedOut]);
}

export async function shutdownAgenda(timeoutMs: number) {
  shuttingDown = true;
  if (!agendaInstance) return;
  const startedAt = Date.now();
  logger.info({ timeoutMs }, "Draining Agenda jobs");
  const drained = await drainAgenda(agendaInstance, timeoutMs);
  const elapsedMs = Date.now() - startedAt;
  if (drained) {
    logger.info({ elapsedMs }, "Agenda drained");
  } else {
    logger.warn(
      {
        elapsedMs,
        pendingRetries: retriesByWorker.get(agendaInstance)?.size ?? 0,
      },
      "Agenda shutdown timed out. Interrupted jobs may run again after lock expiry.",
    );
  }
}
