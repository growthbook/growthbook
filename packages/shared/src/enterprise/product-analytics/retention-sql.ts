import { format } from "shared/sql";
import { parseWarehouseDate } from "shared/dates";
import { SqlDialect } from "shared/types/sql";
import { FactTableInterface, FactTableMap } from "shared/types/fact-table";
import { DataSourceType } from "shared/types/datasource";
import { getFactTableIdColumnExpression } from "../../experiments/experiments";
import {
  ExplorationConfig,
  ProductAnalyticsResult,
  ProductAnalyticsRetentionPeriod,
  RetentionEvent,
  RetentionPeriod,
} from "../../validators/product-analytics";
import {
  CTE,
  DateRange,
  calculateProductAnalyticsDateRange,
  generateRowFilterSQL,
  getTimestampColumnExpression,
  toMinimalFactTable,
} from "./common-sql";
import {
  addRetentionPeriods,
  startOfRetentionPeriod,
  validateRetentionDataset,
  validateRetentionFactTables,
} from "./retention";

export const RETENTION_SUPPORTED_DATASOURCE_TYPES: readonly DataSourceType[] = [
  "postgres",
  "clickhouse",
  "growthbook_clickhouse",
  "bigquery",
  "snowflake",
  "athena",
  "presto",
  "databricks",
  "redshift",
];

export function isRetentionSupportedDatasourceType(
  type: DataSourceType,
): boolean {
  return RETENTION_SUPPORTED_DATASOURCE_TYPES.includes(type);
}

/**
 * Last instant a return event can count: the end of the latest cohort's final
 * period. Cohorts start inside the date range; their return periods run past it.
 */
export function getRetentionReturnScanEnd(
  dateRange: DateRange,
  period: RetentionPeriod,
  periodCount: number,
): Date {
  return addRetentionPeriods(
    startOfRetentionPeriod(dateRange.endDate, period),
    period,
    periodCount + 1,
  );
}

function eventScanSql({
  event,
  factTable,
  unit,
  dialect,
  timeFilter,
  select,
}: {
  event: RetentionEvent;
  factTable: FactTableInterface;
  unit: string;
  dialect: SqlDialect;
  timeFilter: (ts: string) => string;
  select: (unitExpr: string, ts: string) => string;
}): string {
  const minimal = toMinimalFactTable(factTable);
  const ts = getTimestampColumnExpression(minimal, dialect);
  if (!ts) {
    throw new Error("Retention events require a timestamp column");
  }
  const unitExpr = getFactTableIdColumnExpression(factTable, unit, dialect);
  const where = [
    timeFilter(ts),
    `${unitExpr} IS NOT NULL`,
    ...generateRowFilterSQL(event.rowFilters, minimal, dialect),
  ];
  return `
    SELECT ${select(unitExpr, ts)}
    FROM (
      ${factTable.sql}
    ) t
    WHERE ${where.join("\n      AND ")}
  `;
}

/** Every period start from the first cohort through the end of the return scan. */
export function getRetentionCalendar(
  dateRange: DateRange,
  period: RetentionPeriod,
  periodCount: number,
): Date[] {
  const end = getRetentionReturnScanEnd(dateRange, period, periodCount);
  const starts: Date[] = [];
  let current = startOfRetentionPeriod(dateRange.startDate, period);
  while (current.getTime() < end.getTime()) {
    starts.push(current);
    current = addRetentionPeriods(current, period, 1);
  }
  return starts;
}

/**
 * Rows of (row_kind, cohort_period, period_offset, units):
 * - `cohort`: units whose first start event falls in `cohort_period` (offset 0).
 * - `active`: of those, units with a return event `period_offset` periods later.
 * - `last_active`: of those, units whose latest return within the shown
 *   periods is at `period_offset`.
 * Periods are numbered by joining to a calendar built here, so offsets are
 * integer subtraction and the SQL needs no dialect-specific date arithmetic.
 */
export function buildRetentionSql(
  config: ExplorationConfig,
  factTableMap: FactTableMap,
  dialect: SqlDialect,
): { sql: string } {
  if (config.dataset.type !== "retention") {
    throw new Error("buildRetentionSql called with a non-retention dataset");
  }
  const dataset = config.dataset;
  const shapeErrors = validateRetentionDataset(
    dataset,
    config.dimensions,
    config.dateRange,
  );
  if (shapeErrors.length) throw new Error(shapeErrors[0]);

  // validateRetentionDataset has already rejected null ids.
  const unit = dataset.unit as string;
  const startFactTable = factTableMap.get(
    dataset.startEvent.factTableId as string,
  );
  const returnFactTable = factTableMap.get(
    dataset.returnEvent.factTableId as string,
  );
  if (!startFactTable) {
    throw new Error(`Fact table ${dataset.startEvent.factTableId} not found`);
  }
  if (!returnFactTable) {
    throw new Error(`Fact table ${dataset.returnEvent.factTableId} not found`);
  }
  const factTableErrors = validateRetentionFactTables(
    dataset,
    startFactTable,
    returnFactTable,
  );
  if (factTableErrors.length) throw new Error(factTableErrors[0]);

  const { period, periodCount } = dataset;
  const dateRange = calculateProductAnalyticsDateRange(config.dateRange);
  const scanStart = dialect.toTimestamp(dateRange.startDate);
  const cohortEnd = dialect.toTimestamp(dateRange.endDate);
  const returnEnd = dialect.toTimestamp(
    getRetentionReturnScanEnd(dateRange, period, periodCount),
  );

  // Periods are compared as `yyyy-MM-dd` text: a typed date literal would have
  // to match the timestamp column's type, which varies (BigQuery won't compare
  // TIMESTAMP with DATETIME or coerce a literal inside date_trunc).
  const periodKey = (expr: string) =>
    dialect.castToString(dialect.castToDate(dialect.dateTrunc(expr, period)));
  const calendarSql = getRetentionCalendar(dateRange, period, periodCount)
    .map(
      (start, index) =>
        `SELECT '${start.toISOString().slice(0, 10)}' AS period_start, ${index} AS period_index`,
    )
    .join("\n        UNION ALL\n        ");

  const ctes: CTE[] = [
    { name: "__retention_calendar", sql: calendarSql },
    {
      name: "__retention_first_start",
      sql: `
        SELECT retention_unit, MIN(ts) AS first_ts
        FROM (
          ${eventScanSql({
            event: dataset.startEvent,
            factTable: startFactTable,
            unit,
            dialect,
            timeFilter: (ts) =>
              `${ts} >= ${scanStart} AND ${ts} <= ${cohortEnd}`,
            select: (unitExpr, ts) =>
              `${unitExpr} AS retention_unit, ${ts} AS ts`,
          })}
        ) s
        GROUP BY retention_unit
      `,
    },
    {
      name: "__retention_cohorts",
      sql: `
        SELECT
          f.retention_unit,
          cal.period_start AS cohort_period,
          cal.period_index AS cohort_index
        FROM __retention_first_start f
        JOIN __retention_calendar cal
          ON cal.period_start = ${periodKey("f.first_ts")}
      `,
    },
    {
      name: "__retention_returns",
      sql: `
        SELECT DISTINCT r.retention_unit, cal.period_index AS active_index
        FROM (
          ${eventScanSql({
            event: dataset.returnEvent,
            factTable: returnFactTable,
            unit,
            dialect,
            timeFilter: (ts) =>
              `${ts} >= ${scanStart} AND ${ts} < ${returnEnd}`,
            select: (unitExpr, ts) =>
              `${unitExpr} AS retention_unit, ${periodKey(ts)} AS active_period`,
          })}
        ) r
        JOIN __retention_calendar cal ON cal.period_start = r.active_period
      `,
    },
    {
      // Period 0 is the whole cohort, and every cohort is followed for the same
      // number of periods so "in or after" compares cohorts over one window.
      name: "__retention_activity",
      sql: `
        SELECT
          c.retention_unit,
          c.cohort_period,
          r.active_index - c.cohort_index AS period_offset
        FROM __retention_cohorts c
        JOIN __retention_returns r
          ON r.retention_unit = c.retention_unit
          AND r.active_index > c.cohort_index
          AND r.active_index <= c.cohort_index + ${periodCount}
      `,
    },
    {
      name: "__retention_last_active",
      sql: `
        SELECT retention_unit, cohort_period, MAX(period_offset) AS period_offset
        FROM __retention_activity
        GROUP BY retention_unit, cohort_period
      `,
    },
  ];

  const sql = format(
    `
    WITH
      ${ctes.map((c) => `${c.name} AS (\n${c.sql}\n)`).join(",\n      ")}
    SELECT 'cohort' AS row_kind, cohort_period, 0 AS period_offset, COUNT(*) AS units
    FROM __retention_cohorts
    GROUP BY cohort_period
    UNION ALL
    SELECT 'active' AS row_kind, cohort_period, period_offset, COUNT(*) AS units
    FROM __retention_activity
    GROUP BY cohort_period, period_offset
    UNION ALL
    SELECT 'last_active' AS row_kind, cohort_period, period_offset, COUNT(*) AS units
    FROM __retention_last_active
    GROUP BY cohort_period, period_offset
    `,
    dialect.formatDialect,
  );

  return { sql };
}

function rowValue(row: Record<string, unknown>, name: string): unknown {
  if (name in row) return row[name];
  const upper = name.toUpperCase();
  if (upper in row) return row[upper];
  return row[name.toLowerCase()];
}

function parsePeriodStart(
  value: unknown,
  period: RetentionPeriod,
): Date | null {
  if (
    typeof value !== "string" &&
    typeof value !== "number" &&
    !(value instanceof Date)
  ) {
    return null;
  }
  const date = parseWarehouseDate(value);
  if (Number.isNaN(date.getTime())) return null;
  return startOfRetentionPeriod(date, period);
}

function parseCount(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

interface CohortCounts {
  start: Date;
  size: number;
  active: Map<number, number>;
  lastActive: Map<number, number>;
}

/**
 * One row per cohort, oldest first, labelled by its period start (`yyyy-MM-dd`).
 * `now` decides which periods have started and finished, so it is the run time.
 */
export function transformRetentionRowsToResult(
  config: ExplorationConfig,
  rows: Record<string, unknown>[],
  now: Date = new Date(),
): ProductAnalyticsResult {
  if (config.dataset.type !== "retention") {
    throw new Error(
      "transformRetentionRowsToResult called with a non-retention config",
    );
  }
  const { period, periodCount } = config.dataset;
  const cohorts = new Map<number, CohortCounts>();
  const cohortFor = (start: Date) => {
    const key = start.getTime();
    let cohort = cohorts.get(key);
    if (!cohort) {
      cohort = { start, size: 0, active: new Map(), lastActive: new Map() };
      cohorts.set(key, cohort);
    }
    return cohort;
  };

  for (const row of rows) {
    const cohortStart = parsePeriodStart(
      rowValue(row, "cohort_period"),
      period,
    );
    if (!cohortStart) continue;
    const units = parseCount(rowValue(row, "units"));
    const cohort = cohortFor(cohortStart);
    const kind = rowValue(row, "row_kind");
    if (kind === "cohort") {
      cohort.size += units;
      continue;
    }
    const offset = parseCount(rowValue(row, "period_offset"));
    if (offset < 1 || offset > periodCount) continue;
    const target = kind === "active" ? cohort.active : cohort.lastActive;
    target.set(offset, (target.get(offset) ?? 0) + units);
  }

  const result: ProductAnalyticsResult = { rows: [] };
  const sorted = [...cohorts.values()]
    .filter((cohort) => cohort.size > 0)
    .sort((a, b) => a.start.getTime() - b.start.getTime());

  for (const cohort of sorted) {
    const periods: ProductAnalyticsRetentionPeriod[] = [];
    // Units whose latest return is at or after each offset, built from the end.
    const retainedOrAfter: number[] = Array(periodCount + 2).fill(0);
    for (let offset = periodCount; offset >= 1; offset--) {
      retainedOrAfter[offset] =
        retainedOrAfter[offset + 1] + (cohort.lastActive.get(offset) ?? 0);
    }
    for (let offset = 0; offset <= periodCount; offset++) {
      const periodStart = addRetentionPeriods(cohort.start, period, offset);
      const periodEnd = addRetentionPeriods(cohort.start, period, offset + 1);
      const started = periodStart.getTime() <= now.getTime();
      periods.push({
        retained: !started
          ? null
          : offset === 0
            ? cohort.size
            : (cohort.active.get(offset) ?? 0),
        retainedOrAfter: !started
          ? null
          : offset === 0
            ? cohort.size
            : retainedOrAfter[offset],
        complete: periodEnd.getTime() <= now.getTime(),
      });
    }
    result.rows.push({
      dimensions: [cohort.start.toISOString().slice(0, 10)],
      retention: { cohortSize: cohort.size, periods },
    });
  }

  return result;
}
