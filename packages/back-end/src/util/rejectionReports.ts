import { logger } from "back-end/src/util/logger";

// Logged-in app requests skip the API rate limiter, and each report is a
// Sentry event, so each operation has a budget per window.
const REPORT_WINDOW_MS = 10 * 60 * 1000;
const MAX_REPORTS_PER_OPERATION = 20;

const windows = new Map<string, { start: number; reported: number }>();

export function reportRejection(rejection: {
  operationId: string;
  status: number;
  reason: string | undefined;
  route: string;
}): void {
  const now = Date.now();
  let window = windows.get(rejection.operationId);
  if (!window || now - window.start >= REPORT_WINDOW_MS) {
    window = { start: now, reported: 0 };
    windows.set(rejection.operationId, window);
  }
  if (window.reported >= MAX_REPORTS_PER_OPERATION) return;
  window.reported++;
  logger.error(
    {
      status: rejection.status,
      reason: rejection.reason,
      route: rejection.route,
    },
    `Rejected ${rejection.operationId}`,
  );
}

export function resetRejectionReports(): void {
  windows.clear();
}
