import Agenda, { Job } from "agenda";
import { runWarehouseImport } from "back-end/src/services/savedGroupWarehouseImports";
import { WAREHOUSE_IMPORT_TIME_LIMIT_MS } from "back-end/src/models/SavedGroupWarehouseImportModel";
import { logger } from "back-end/src/util/logger";

const JOB_NAME = "runSavedGroupWarehouseImport";

// Each import parses and writes up to millions of rows on the job process's
// one thread, so few run at once; the rest wait in the queue.
const MAX_IMPORTS_PER_PROCESS = 2;

// Agenda's lock on the job, not a limit on the import: when it lapses, Agenda
// may run the job again on another process, but never stops the running
// import. As long as the time limit, so a running import keeps counting
// against the limit above. A job run again finds the import already claimed
// and exits.
const LOCK_LIFETIME_MS = WAREHOUSE_IMPORT_TIME_LIMIT_MS;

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
        // runWarehouseImport fails the import itself. If it couldn't, the
        // import's heartbeat goes stale and the import is failed as dead.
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
