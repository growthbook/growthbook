import { Agenda, InMemoryNotificationChannel, Job } from "agenda";
import { MongoBackend } from "@agendajs/mongo-backend";
import { parseEnvInt } from "shared/util";
import { getMongoDb } from "back-end/src/util/mongo.util";
import { logger } from "back-end/src/util/logger";
import { trackJob } from "./tracing";
import { addJobLifecycleChecks } from "./jobLifecycle";
import { runAsRequestSource } from "./growthbook";

export const AGENDA_COLLECTION = "agendaJobs";

let agendaInstance: Agenda | undefined;
let agendaConnection: Promise<void> | null = null;

// Rejects when agenda can't connect, e.g. no permission to build its job index.
export async function agendaConnected(): Promise<void> {
  getAgendaInstance();
  await agendaConnection;
}

// Shutdown can come before MongoDB connects, when no instance can be built yet.
export async function stopAgenda(): Promise<void> {
  await agendaInstance?.stop();
}

// What a job logs, the system did.
const runAsSystem =
  <T>(fn: (job: Job<T>) => Promise<void>) =>
  (job: Job<T>) =>
    runAsRequestSource("system", () => fn(job));

export const getAgendaInstance = (): Agenda => {
  if (!agendaInstance) {
    const backend = new MongoBackend({
      mongo: getMongoDb(),
      collection: AGENDA_COLLECTION,
    });
    // Agenda's ready never settles if this fails, so keep the promise for agendaConnected().
    const connect = backend.connect.bind(backend);
    backend.connect = () => {
      agendaConnection = connect();
      return agendaConnection;
    };

    agendaInstance = new Agenda({
      backend,
      // Like agenda 5, run a job this process saves now without waiting for the next poll
      notificationChannel: new InMemoryNotificationChannel(),
      defaultLockLimit: parseEnvInt(
        process.env.GB_AGENDA_DEFAULT_LOCK_LIMIT,
        5,
        { min: 1, name: "GB_AGENDA_DEFAULT_LOCK_LIMIT" },
      ),
      defaultLockLifetime: 10 * 60 * 1000, // 10 minutes
    });
    // Agenda's own listener swallows these; agenda 5 surfaced them as unhandled rejections
    agendaInstance.on("error", (err) => logger.error({ err }, "Agenda error"));
    const originalDefine = agendaInstance.define.bind(agendaInstance);

    // Only the async-processor overload; nothing here uses agenda's done callback.
    agendaInstance.define = function <T>(
      name: string,
      processor: (job: Job<T>) => Promise<void>,
      options?: Parameters<Agenda["define"]>[2],
    ): void {
      originalDefine<T>(
        name,
        runAsSystem(trackJob(name, addJobLifecycleChecks(processor))),
        options,
      );
    } as Agenda["define"];
  }

  return agendaInstance;
};
