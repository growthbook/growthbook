import Agenda, {
  AgendaConfig,
  DefineOptions,
  Job,
  JobAttributesData,
  Processor,
} from "agenda";
import mongoose from "mongoose";
import type { IndexSpecification } from "mongodb";
import { parseEnvInt } from "shared/util";
import { logger } from "back-end/src/util/logger";
import { trackJob } from "./tracing";
import { addJobLifecycleChecks } from "./jobLifecycle";
import { runAsRequestSource } from "./growthbook";

let agendaInstance: Agenda;

// What a job logs, the system did.
const runAsSystem =
  <T extends JobAttributesData>(fn: (job: Job<T>) => Promise<void>) =>
  (job: Job<T>) =>
    runAsRequestSource("system", () => fn(job));

export const getAgendaInstance = (): Agenda => {
  if (!agendaInstance) {
    const config: AgendaConfig = {
      mongo: mongoose.connection.db,
      defaultLockLimit: parseEnvInt(
        process.env.GB_AGENDA_DEFAULT_LOCK_LIMIT,
        5,
        { min: 1, name: "GB_AGENDA_DEFAULT_LOCK_LIMIT" },
      ),
      defaultLockLifetime: 10 * 60 * 1000, // 10 minutes
    };

    agendaInstance = new Agenda(config);
    const originalDefine = agendaInstance.define;

    agendaInstance.define = function <T>(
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
  }

  return agendaInstance;
};

/**
 * Builds a plain index on the agendaJobs collection in the background. Call it
 * from the module whose query needs the index, so the two are removed together.
 *
 * Takes keys only. GrowthBook Cloud already has some of these with default
 * names and no options, and createIndex conflicts if either differs.
 */
export function ensureAgendaIndex(agenda: Agenda, keys: IndexSpecification) {
  agenda._collection.createIndex(keys).catch((err) => {
    logger.error({ err, keys }, "Error creating agendaJobs index");
  });
}
