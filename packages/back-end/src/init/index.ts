import { logger } from "back-end/src/util/logger";
import { ensureDefinitionsVersionIndex } from "back-end/src/models/DefinitionsVersionModel";
import { lowercaseLegacyUserEmails } from "back-end/src/models/UserModel";
import mongoInit from "./mongo";
import { queueInit } from "./queue";

let initPromise: Promise<void>;
export async function init() {
  if (!initPromise) {
    initPromise = (async () => {
      await mongoInit();
      // Before queueInit: agenda jobs can bump the definitions version, and
      // concurrent first-touch upserts without the unique index would create
      // duplicate per-org docs (breaking this index's creation on the next boot).
      await ensureDefinitionsVersionIndex();
      // A failure here only leaves some old emails as they were.
      await lowercaseLegacyUserEmails().catch((e) =>
        logger.error(e, "Failed to lowercase legacy user emails"),
      );
      await queueInit();
    })();
  }
  try {
    await initPromise;
  } catch (err) {
    logger.error(err, "Failed to initialize application");
    process.exit(1);
  }
}
