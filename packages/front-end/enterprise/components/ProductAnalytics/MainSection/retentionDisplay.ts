import type {
  ExplorationConfig,
  ProductAnalyticsExploration,
  ProductAnalyticsRetentionRow,
  RetentionPeriod,
  RetentionType,
} from "shared/validators";

const PERIOD_NAMES: Record<RetentionPeriod, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
};

export function retentionPeriodName(period: RetentionPeriod): string {
  return PERIOD_NAMES[period];
}

export function retentionPeriodLabel(
  period: RetentionPeriod,
  offset: number,
): string {
  return `${PERIOD_NAMES[period]} ${offset}`;
}

export function formatRetentionRate(rate: number): string {
  return new Intl.NumberFormat(undefined, {
    style: "percent",
    maximumFractionDigits: rate > 0 && rate < 0.1 ? 1 : 0,
  }).format(rate);
}

/** A cohort's `yyyy-MM-dd` period start, shown as a calendar date in UTC. */
export function formatCohortStart(isoDate: string | null): string {
  if (!isoDate) return "";
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDate;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export interface RetentionCohort {
  start: string | null;
  row: ProductAnalyticsRetentionRow;
}

export function getRetentionCohorts(
  exploration: ProductAnalyticsExploration | null,
): RetentionCohort[] {
  return (exploration?.result?.rows ?? []).flatMap((row) =>
    row.retention
      ? [{ start: row.dimensions[0] ?? null, row: row.retention }]
      : [],
  );
}

export function getRetentionSettings(config: ExplorationConfig | null): {
  period: RetentionPeriod;
  retentionType: RetentionType;
  unit: string | null;
} | null {
  if (config?.dataset?.type !== "retention") return null;
  return {
    unit: config.dataset.unit,
    period: config.dataset.period,
    retentionType: config.dataset.retentionType ?? "exact",
  };
}
