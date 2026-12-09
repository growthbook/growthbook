import Agenda, { Job } from "agenda";
import { runWarehouseImport } from "back-end/src/services/savedGroupWarehouseImports";
import { MAX_WAREHOUSE_IMPORT_RUN_MS } from "back-end/src/models/SavedGroupWarehouseImportModel";
import { logger } from "back-end/src/util/logger";

const JOB_NAME = "runSavedGroupWarehouseImport";

// Each import parses and writes up to millions of rows on the job process's
// one thread, so few run at once; the rest wait in the queue.
const MAX_IMPORTS_PER_PROCESS = 2;

// As long as an import may run, so Agenda doesn't hand a running import's job
// to another process, which would stop counting it against the limit above.
// A job run again after that finds the import over its limit and fails it.
const LOCK_LIFETIME_MS = MAX_WAREHOUSE_IMPORT_RUN_MS;

type RunSavedGroupWarehouseImportJob = Job<{
  organization: string;
  importId: string;
}>;

let agenda: Agenda;

/**
 * Registers the job that runs a warehouse import's query and hands its file
 * to the remote Saved Group, outside the request that started it. It runs on
 * whichever processes run Agenda jobs, which is every back-end process unless
 * the API servers set CRON_DISABLED. Queued for each import by
 * `queueWarehouseImport`.
 */
export default function (ag: Agenda) {
  agenda = ag;
  agenda.define(
    JOB_NAME,
    {
      concurrency: MAX_IMPORTS_PER_PROCESS,
      lockLimit: MAX_IMPORTS_PER_PROCESS,
      lockLifetime: LOCK_LIFETIME_MS,
    },
    async (job: RunSavedGroupWarehouseImportJob) => {
      const { organization, importId } = job.attrs.data;
      if (!organization || !importId) return;
      try {
        await runWarehouseImport(organization, importId);
      } catch (e) {
        // The import is failed by runWarehouseImport, or later by expiry.
        logger.error(
          { err: e, organization, importId },
          "Could not run a warehouse import",
        );
      }
    },
  );
}

export async function queueWarehouseImport(
  organization: string,
  importId: string,
) {
  const job = agenda.create(JOB_NAME, {
    organization,
    importId,
  }) as RunSavedGroupWarehouseImportJob;
  job.unique({ importId, organization });
  job.schedule(new Date());
  await job.save();
}
