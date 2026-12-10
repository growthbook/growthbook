import "./init/aliases";
import "./init/distrustRoots";
import "./init/dotenv";
import "./instrumentation";
import app from "./app";
import { logger } from "./util/logger";
import { getAgendaInstance } from "./services/queueing";
import { uploadsInit } from "./init/uploads";
import { init } from "./init";
import {
  ECS_TASK_PROTECTION,
  KEEP_ALIVE_TIMEOUT_MS,
  OAUTH_AS_ENABLED,
  OAUTH_ISSUER,
  SHUTDOWN_DRAIN_TIMEOUT_MS,
} from "./util/secrets";
import { waitForActiveQueryRunners } from "./queryRunners/QueryRunner";
import {
  initializeGrowthBookClient,
  destroyGrowthBookClient,
} from "./services/growthbook";
import { shutdownIngestorTraces } from "./services/ingestorTraces";
import { startEcsTaskProtection } from "./services/ecsTaskProtection";

// Initialize GrowthBook singleton before starting server
initializeGrowthBookClient().catch((error) => {
  logger.error({ err: error }, "Failed to initialize GrowthBook at startup");
});

if (ECS_TASK_PROTECTION) {
  // After init, so a handoff finds Agenda connected and queueInit can't restart it afterwards
  init()
    .then(() => startEcsTaskProtection())
    .catch((error) => {
      logger.error({ err: error }, "Failed to start ECS task protection");
    });
}

const server = app.listen(app.get("port"), () => {
  logger.info(
    `Back-end is running at http://localhost:${app.get("port")} in ${app.get(
      "env",
    )} mode. Press CTRL-C to stop`,
  );
  // Boot-time operational check (real server only; not exercised by tests, which
  // import app directly). Self-contained and warn-only.
  void uploadsInit();
  // OAuth clients compare the issuer byte for byte, and a request's host isn't stable.
  if (OAUTH_AS_ENABLED && !OAUTH_ISSUER) {
    logger.warn(
      "The OAuth Authorization Server is on, but neither OAUTH_ISSUER nor API_HOST is set, " +
        "so it advertises each request's host as its issuer. MCP sign-in breaks if the API " +
        "is reached under more than one hostname or behind a proxy that rewrites the host. " +
        "Set OAUTH_ISSUER or API_HOST, or set OAUTH_AS_ENABLED=0 to turn it off.",
    );
  }
});

server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;

export default server;

process.on("unhandledRejection", (rejection: unknown) => {
  if (["string", "number", "boolean"].includes(typeof rejection)) {
    logger.error(new Error(rejection + ""), "Unhandled Rejection");
    return;
  }
  logger.error(rejection, "Unhandled Rejection");
});
process.on("uncaughtException", (err: Error) => {
  logger.error(err, "Uncaught Exception");
});

process.on("SIGTERM", async () => {
  logger.info("SIGTERM signal received");
  onClose();
});
process.on("SIGINT", async () => {
  logger.info("SIGINT signal received");
  onClose();
});
// The image's supervisor sends this for a memory-limit restart, which kills soon after
process.on("SIGUSR2", async () => {
  logger.info("SIGUSR2 signal received; shutting down without draining");
  onClose(0);
});
function onClose(drainTimeoutMs = SHUTDOWN_DRAIN_TIMEOUT_MS) {
  // Take no new jobs and let running ones finish; stop() then unlocks any left for another server
  const agenda = getAgendaInstance();
  const jobsDrained = agenda.drain();
  const deadline = new Promise<false>((resolve) =>
    setTimeout(() => resolve(false), drainTimeoutMs),
  );
  // Not after HTTP closes, which a long request can hold past the kill
  const agendaStopped = Promise.race([jobsDrained, deadline])
    .then(() => agenda.stop())
    .then(() => logger.info("Agenda closed"));

  // stop Express server
  server.close(async () => {
    logger.info("HTTP server closed");

    // Only now, so runners started by requests in flight at SIGTERM are waited for too
    const drained = await Promise.race([
      Promise.all([jobsDrained, waitForActiveQueryRunners()]).then(() => true),
      deadline,
    ]);
    logger.info({ drained }, "Done waiting for running jobs and queries");
    await agendaStopped;

    // Only after the drain, so drained work still sees loaded feature flags
    destroyGrowthBookClient();

    await shutdownIngestorTraces();
    process.exit(0);
  });

  // close() only reaps sockets that are already idle; one that goes idle after
  // its in-flight request finishes would hold the server open for keepAliveTimeout
  setInterval(() => server.closeIdleConnections(), 250).unref();
}
