import { logger } from "back-end/src/util/logger";

// Logged-in app requests skip the API rate limiter, and each report is a
// Sentry event, so a repeated rejection is reported once per window.
const REPORT_WINDOW_MS = 10 * 60 * 1000;
const MAX_REMEMBERED = 500;

const lastReportedAt = new Map<string, number>();

export function reportRejection(rejection: {
  operationId: string;
  status: number;
  reason: string | undefined;
  path: string;
}): void {
  const key = `${rejection.operationId}\n${rejection.status}\n${rejection.reason}`;
  const now = Date.now();
  const last = lastReportedAt.get(key);
  if (last !== undefined && now - last < REPORT_WINDOW_MS) return;
  if (lastReportedAt.size >= MAX_REMEMBERED) lastReportedAt.clear();
  lastReportedAt.set(key, now);
  logger.error(
    {
      status: rejection.status,
      reason: rejection.reason,
      path: rejection.path,
    },
    `Rejected ${rejection.operationId}`,
  );
}
