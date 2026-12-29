import { once } from "node:events";
import { Job } from "agenda";
import "back-end/src/server";
import mongoInit from "back-end/src/init/mongo";
import addProxyUpdateJob from "back-end/src/jobs/proxyUpdate";
import addSdkWebhooksJob from "back-end/src/jobs/sdkWebhooks";
import addWebhooksJob from "back-end/src/jobs/webhooks";
import { getAgendaInstance, startAgenda } from "back-end/src/services/queueing";
import { logger } from "back-end/src/util/logger";

async function run() {
  await mongoInit();
  const agenda = getAgendaInstance();
  addProxyUpdateJob(agenda);
  addSdkWebhooksJob(agenda);
  addWebhooksJob(agenda);

  const names = ["proxyUpdate", "fireWebhook", "fireWebhooks"];
  const shutdown = once(process, "SIGTERM");
  const writes = Promise.withResolvers<void>();
  let started = 0;
  let completed = 0;
  agenda.on("complete", () => {
    if (++completed === names.length) setImmediate(writes.resolve);
  });

  for (const name of names) {
    agenda.define(name, async (job: Job<{ retryCount: number }>) => {
      // Delay only the retry writes until Agenda has emitted every completion.
      const save = job.save.bind(job);
      job.save = async () => {
        if (job.attrs.data.retryCount > 0) await writes.promise;
        return save();
      };
      if (++started === names.length) process.send?.("running");
      await shutdown;
      throw new Error("Test delivery failed during shutdown");
    });
    await agenda.now(name, { retryCount: 0 });
  }
  await startAgenda();
}

run().catch((err) => {
  logger.fatal({ err }, "Failed to start test worker");
  process.exit(1);
});
