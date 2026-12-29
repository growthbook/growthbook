import { setTimeout as delay } from "node:timers/promises";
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

// Agenda 5's stop() also unlocks running jobs. Agenda 6 handles this inside drain().
async function releasePrefetchedJobs(agenda: Agenda, deadline: AbortSignal) {
  const released = new Set<Job>();
  while (!deadline.aborted) {
    const filling =
      agenda._isLockingOnTheFly || agenda._isJobQueueFilling.size > 0;
    const locks = agenda._lockedJobs.flatMap((job) => {
      const { _id, lockedAt } = job.attrs;
      if (!lockedAt || released.has(job) || agenda._runningJobs.includes(job))
        return [];
      released.add(job);
      return [{ _id, lockedAt }];
    });
    if (locks.length) {
      // A different worker can own the same job after its original lease expires.
      await getAgendaJobs().updateMany(
        { $or: locks },
        { $set: { lockedAt: null } },
      );
    }
    if (!filling) return;
    // A MongoDB lock request started before drain() can still return another job.
    await delay(10);
  }
}

// Agenda emits complete without awaiting the writes started by fail listeners.
const retryWrites = new WeakMap<Agenda, Map<Promise<Job>, string>>();

export async function saveJobRetry(job: Job) {
  const pending =
    retryWrites.get(job.agenda) ?? new Map<Promise<Job>, string>();
  retryWrites.set(job.agenda, pending);
  const write = job.save();
  pending.set(write, job.attrs.name);
  try {
    await write;
  } catch (err) {
    logger.error(
      { err, jobName: job.attrs.name, jobId: job.attrs._id },
      "Failed to save Agenda retry",
    );
  } finally {
    pending.delete(write);
  }
}

async function waitForAll(writes: Iterable<Promise<unknown>>) {
  const results = await Promise.allSettled(writes);
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}

async function drainJobsAndRetries(agenda: Agenda) {
  await agenda.drain();
  await waitForAll(retryWrites.get(agenda)?.keys() ?? []);
}

export async function drainAgenda(agenda: Agenda, timeoutMs: number) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const timedOut = new Promise<false>((resolve) => {
    deadline.addEventListener("abort", () => resolve(false), { once: true });
  });
  const draining = waitForAll([
    drainJobsAndRetries(agenda),
    releasePrefetchedJobs(agenda, deadline),
  ]).then(() => true);
  return Promise.race([draining, timedOut]);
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
        timeoutMs,
        runningJobs: agendaInstance._runningJobs.map((job) => job.attrs.name),
        pendingRetries: Array.from(
          retryWrites.get(agendaInstance)?.values() ?? [],
        ),
        pendingPolls: Array.from(agendaInstance._isJobQueueFilling.keys()),
        lockingOnTheFly: agendaInstance._isLockingOnTheFly,
      },
      "Agenda shutdown timed out. Interrupted jobs may run again after lock expiry.",
    );
  }
}
