import "./init/aliases";
import "./init/distrustRoots";
import "./init/dotenv";
import "./instrumentation";
import { setTimeout as delay } from "node:timers/promises";
import app from "./app";
import { logger } from "./util/logger";
import { drainServer } from "./services/shutdown";
import { metrics } from "./util/metrics";
import { uploadsInit } from "./init/uploads";
import {
  SHUTDOWN_DRAIN_TIMEOUT_MS,
  KEEP_ALIVE_TIMEOUT_MS,
  OAUTH_AS_ENABLED,
  OAUTH_ISSUER,
} from "./util/secrets";
import {
  initializeGrowthBookClient,
  destroyGrowthBookClient,
} from "./services/growthbook";
import { shutdownIngestorTraces } from "./services/ingestorTraces";

// Initialize GrowthBook singleton before starting server
initializeGrowthBookClient().catch((error) => {
  logger.error({ err: error }, "Failed to initialize GrowthBook at startup");
});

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

process.on("SIGTERM", onClose);
process.on("SIGINT", onClose);
process.on("SIGUSR2", onClose);

let closing = false;
async function onClose(signal: NodeJS.Signals) {
  if (closing) return;
  closing = true;
  const timeoutMs =
    signal === "SIGUSR2"
      ? Math.min(3000, SHUTDOWN_DRAIN_TIMEOUT_MS)
      : SHUTDOWN_DRAIN_TIMEOUT_MS;
  logger.info({ signal, timeoutMs }, "Shutting down");
  const result = await drainServer(server, timeoutMs);
  if (result.agendaFailed) process.exitCode = 1;
  const outcome = result.timedOut
    ? "timeout"
    : result.agendaFailed
      ? "error"
      : "drained";
  const summary = { signal, outcome, timeoutMs, ...result };
  if (result.timedOut) {
    logger.warn(
      summary,
      "Shutdown timed out. Interrupted jobs may run again after lock expiry.",
    );
  } else {
    logger.info(summary, "Shutdown drain finished");
  }
  try {
    const tags = { signal, outcome };
    metrics.getHistogram("shutdown.duration_ms").record(result.elapsedMs, tags);
    metrics
      .getHistogram("shutdown.jobs_at_start")
      .record(result.jobsAtStart, tags);
    metrics
      .getHistogram("shutdown.jobs_pending")
      .record(result.runningJobs.length, tags);
    metrics
      .getHistogram("shutdown.runners_at_start")
      .record(result.runnersAtStart, tags);
    metrics
      .getHistogram("shutdown.runners_pending")
      .record(result.pendingRunners, tags);
  } catch (err) {
    logger.warn({ err }, "Failed to report shutdown metrics");
  }
  destroyGrowthBookClient();
  const flushed = Promise.allSettled([
    shutdownIngestorTraces(),
    Promise.resolve().then(() => metrics.shutdown()),
  ]);
  const results = await Promise.race([
    flushed,
    delay(1500, null, { ref: false }),
  ]);
  if (!results) logger.warn("Shutdown telemetry flush timed out");
  for (const result of results ?? []) {
    if (result.status === "rejected") {
      logger.warn({ err: result.reason }, "Failed to flush shutdown telemetry");
    }
  }
  process.exit(process.exitCode ?? 0);
}
