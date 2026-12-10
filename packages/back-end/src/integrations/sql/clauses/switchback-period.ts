import { SqlDialect } from "shared/types/sql";

export interface SwitchbackPeriodClauses {
  periodMs: number;
  // 0-based period index of an event, bucketed from the schedule anchor.
  periodIndexExpr: (tsCol: string) => string;
  // Position (ms) of an event within its own period.
  offsetMsExpr: (tsCol: string) => string;
  // True when an event falls outside the burn-in and burn-out windows.
  activeWindowClause: (tsCol: string) => string;
}

// Single source of truth for switchback period bucketing and burn-in/out
// trimming, shared by the full-refresh units/fact-metrics queries and the
// incremental pipeline so they bucket and trim identically.
export function getSwitchbackPeriodClauses(
  dialect: SqlDialect,
  {
    analysisStartDate,
    scheduleAnchorDate,
    periodHours,
    burnInHours,
    burnOutHours,
  }: {
    analysisStartDate: Date;
    scheduleAnchorDate?: Date;
    periodHours: number;
    burnInHours: number;
    burnOutHours: number;
  },
): SwitchbackPeriodClauses {
  const periodMs = periodHours * 60 * 60 * 1000;
  const burnInMs = burnInHours * 60 * 60 * 1000;
  const burnOutMs = burnOutHours * 60 * 60 * 1000;
  const periodAnchor = scheduleAnchorDate ?? analysisStartDate;
  const diffMsExpr = (tsCol: string) =>
    dialect.castToFloat(
      dialect.dateDiffMs(dialect.toTimestamp(periodAnchor), tsCol),
    );
  const periodIndexExpr = (tsCol: string) =>
    `FLOOR(${diffMsExpr(tsCol)} / ${periodMs})`;
  const offsetMsExpr = (tsCol: string) =>
    `(${diffMsExpr(tsCol)} - ${periodIndexExpr(tsCol)} * ${periodMs})`;
  const activeWindowClause = (tsCol: string) =>
    `${offsetMsExpr(tsCol)} >= ${burnInMs} AND ${offsetMsExpr(tsCol)} < ${
      periodMs - burnOutMs
    }`;
  return { periodMs, periodIndexExpr, offsetMsExpr, activeWindowClause };
}
