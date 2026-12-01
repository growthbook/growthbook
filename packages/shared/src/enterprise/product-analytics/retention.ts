import { FactTableInterface } from "shared/types/fact-table";
import {
  ExplorationDateRange,
  ProductAnalyticsDimension,
  ProductAnalyticsRetentionPeriod,
  ProductAnalyticsRetentionRow,
  RetentionDataset,
  RetentionPeriod,
  RetentionType,
} from "../../validators/product-analytics";
import { calculateProductAnalyticsDateRange } from "./common-sql";

// Each cohort is a table row and a calendar entry in the SQL.
export const MAX_RETENTION_COHORTS = 400;

const PERIOD_ADJECTIVES: Record<RetentionPeriod, string> = {
  day: "daily",
  week: "weekly",
  month: "monthly",
};

/** Cohorts a date range splits into: one per period it touches. */
export function getRetentionCohortCount(
  dateRange: ExplorationDateRange,
  period: RetentionPeriod,
): number {
  const { startDate, endDate } = calculateProductAnalyticsDateRange(dateRange);
  const last = startOfRetentionPeriod(endDate, period).getTime();
  let count = 0;
  let current = startOfRetentionPeriod(startDate, period);
  while (current.getTime() <= last && count <= MAX_RETENTION_COHORTS) {
    count++;
    current = addRetentionPeriods(current, period, 1);
  }
  return count;
}

export function getRetentionCohortCapError(
  dateRange: ExplorationDateRange,
  period: RetentionPeriod,
): string | null {
  return getRetentionCohortCount(dateRange, period) > MAX_RETENTION_COHORTS
    ? `Retention can show up to ${MAX_RETENTION_COHORTS} ${PERIOD_ADJECTIVES[period]} cohorts. Shorten the date range or use a longer period.`
    : null;
}

/** Shape rules shared by the API layer, the SQL builder and the explorer. */
export function validateRetentionDataset(
  dataset: RetentionDataset,
  dimensions: ProductAnalyticsDimension[],
  dateRange: ExplorationDateRange,
): string[] {
  const errors: string[] = [];
  if (!dataset.unit) errors.push("Retention unit is required");
  if (!dataset.startEvent.factTableId) {
    errors.push("Retention start event requires a fact table");
  }
  if (!dataset.returnEvent.factTableId) {
    errors.push("Retention return event requires a fact table");
  }
  if (dimensions.length > 0) {
    errors.push("Retention doesn't support grouping yet");
  }
  const cohortCapError = getRetentionCohortCapError(dateRange, dataset.period);
  if (cohortCapError) errors.push(cohortCapError);
  return errors;
}

export function validateRetentionFactTables(
  dataset: RetentionDataset,
  startFactTable: Pick<FactTableInterface, "userIdTypes" | "datasource">,
  returnFactTable: Pick<FactTableInterface, "userIdTypes" | "datasource">,
): string[] {
  const errors: string[] = [];
  const unit = dataset.unit;
  if (unit && !startFactTable.userIdTypes.includes(unit)) {
    errors.push(
      `Retention unit "${unit}" is not on the start event's fact table`,
    );
  }
  if (unit && !returnFactTable.userIdTypes.includes(unit)) {
    errors.push(
      `Retention unit "${unit}" is not on the return event's fact table`,
    );
  }
  if (startFactTable.datasource !== returnFactTable.datasource) {
    errors.push(
      "Retention start and return events must use the same data source",
    );
  }
  return errors;
}

/** UTC start of the period `date` falls in. Weeks start on Monday, matching
 *  `SqlDialect.dateTrunc`. */
export function startOfRetentionPeriod(
  date: Date,
  period: RetentionPeriod,
): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  const d = date.getUTCDate();
  switch (period) {
    case "day":
      return new Date(Date.UTC(y, m, d));
    case "week": {
      const daysSinceMonday = (date.getUTCDay() + 6) % 7;
      return new Date(Date.UTC(y, m, d - daysSinceMonday));
    }
    case "month":
      return new Date(Date.UTC(y, m, 1));
    default: {
      const exhaustive: never = period;
      return exhaustive;
    }
  }
}

export function addRetentionPeriods(
  periodStart: Date,
  period: RetentionPeriod,
  count: number,
): Date {
  const y = periodStart.getUTCFullYear();
  const m = periodStart.getUTCMonth();
  const d = periodStart.getUTCDate();
  switch (period) {
    case "day":
      return new Date(Date.UTC(y, m, d + count));
    case "week":
      return new Date(Date.UTC(y, m, d + count * 7));
    case "month":
      return new Date(Date.UTC(y, m + count, 1));
    default: {
      const exhaustive: never = period;
      return exhaustive;
    }
  }
}

export function getRetainedCount(
  period: ProductAnalyticsRetentionPeriod,
  retentionType: RetentionType,
): number | null {
  return retentionType === "unbounded"
    ? period.retainedOrAfter
    : period.retained;
}

export interface RetentionCurvePoint {
  offset: number;
  retained: number;
  cohortSize: number;
  // null when no cohort has reached this period yet.
  rate: number | null;
  // False when any contributing cohort's period is still in progress.
  complete: boolean;
}

/**
 * Cohorts weighted by size. Each point only counts cohorts that have reached
 * that period, so younger cohorts don't drag later points toward zero.
 */
export function computeRetentionCurve(
  rows: ProductAnalyticsRetentionRow[],
  retentionType: RetentionType,
): RetentionCurvePoint[] {
  const periodCount = Math.max(0, ...rows.map((row) => row.periods.length));
  const points: RetentionCurvePoint[] = [];
  for (let offset = 0; offset < periodCount; offset++) {
    let retained = 0;
    let cohortSize = 0;
    let complete = true;
    for (const row of rows) {
      const period = row.periods[offset];
      if (!period) continue;
      const count = getRetainedCount(period, retentionType);
      if (count === null) continue;
      retained += count;
      cohortSize += row.cohortSize;
      if (!period.complete) complete = false;
    }
    points.push({
      offset,
      retained,
      cohortSize,
      rate: cohortSize > 0 ? retained / cohortSize : null,
      complete,
    });
  }
  return points;
}
