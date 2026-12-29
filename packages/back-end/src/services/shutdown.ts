import { once } from "node:events";
import type { Server } from "node:http";
import {
  getActiveQueryRunnerCount,
  waitForActiveQueryRunners,
} from "back-end/src/queryRunners/QueryRunner";
import { logger } from "back-end/src/util/logger";
import { getAgendaShutdownState, shutdownAgenda } from "./queueing";

export async function drainServer(server: Server, timeoutMs: number) {
  const startedAt = Date.now();
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const jobsAtStart = getAgendaShutdownState().runningJobs.length;
  const runnersAtStart = getActiveQueryRunnerCount();
  let httpPending = true;
  const httpClosed = new Promise<void>((resolve) => {
    server.close(() => {
      httpPending = false;
      resolve();
    });
  });
  // A connection can become idle after server.close() reaps idle sockets.
  const idle = setInterval(() => server.closeIdleConnections(), 250).unref();
  let agendaFailed = false;
  const agendaClosed = shutdownAgenda(deadline.signal).catch((err) => {
    logger.error({ err }, "Failed to drain Agenda");
    agendaFailed = true;
  });

  const drained = Promise.all([httpClosed, agendaClosed]).then(() => {
    if (!deadline.signal.aborted) return waitForActiveQueryRunners();
  });
  await Promise.race([drained, once(deadline.signal, "abort")]);
  clearTimeout(timer);
  clearInterval(idle);

  if (deadline.signal.aborted) server.closeAllConnections();
  return {
    elapsedMs: Date.now() - startedAt,
    timedOut: deadline.signal.aborted,
    agendaFailed,
    httpPending,
    jobsAtStart,
    runnersAtStart,
    pendingRunners: getActiveQueryRunnerCount(),
    ...getAgendaShutdownState(),
  };
}
