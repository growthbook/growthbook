import { logger } from "back-end/src/util/logger";

// Logged-in app requests skip the API rate limiter, and each report is a
// Sentry event. A refusal's message can carry request values, so each
// operation also has a budget per window, whatever its messages.
const REPORT_WINDOW_MS = 10 * 60 * 1000;
const MAX_REPORTS_PER_OPERATION = 20;

const windows = new Map<string, { start: number; reported: Set<string> }>();

export function reportRejection(rejection: {
  operationId: string;
  status: number;
  reason: string | undefined;
  path: string;
}): void {
  const now = Date.now();
  let window = windows.get(rejection.operationId);
  if (!window || now - window.start >= REPORT_WINDOW_MS) {
    window = { start: now, reported: new Set() };
    windows.set(rejection.operationId, window);
  }
  const key = `${rejection.status}\n${rejection.reason}`;
  if (
    window.reported.has(key) ||
    window.reported.size >= MAX_REPORTS_PER_OPERATION
  ) {
    return;
  }
  window.reported.add(key);
  logger.error(
    {
      status: rejection.status,
      reason: rejection.reason,
      path: rejection.path,
    },
    `Rejected ${rejection.operationId}`,
  );
}
