import { getValidDate } from "shared/dates";
import {
  buildMinimalOrCondition,
  format,
  quoteColumnIdentifier,
  SQL_ROW_LIMIT,
  stripTrailingSemicolon,
  getSqlStringRules,
} from "shared/sql";
import {
  buildPrevResolvedExpr,
  conversionWindowToSeconds,
} from "shared/funnels";
import {
  buildManagedWarehouseAttributeAliasClause,
  MANAGED_WAREHOUSE_EVENTS_TABLE,
  MANAGED_WAREHOUSE_EXPERIMENT_VIEWS_TABLE,
} from "shared/util";
import { SqlDialect } from "shared/types/sql";
import {
  RowFilter,
  FactTableInterface,
  FactTableMap,
  FactMetricInterface,
  ColumnInterface,
  FactTableColumnType,
  MetricCappingSettings,
  NumberFormat,
  ColumnRef,
  StandardFactMetricInterface,
} from "shared/types/fact-table";
import { DataSourceSettings, DataSourceType } from "shared/types/datasource";
import {
  ProductAnalyticsDimension,
  ProductAnalyticsDynamicDimension,
  ProductAnalyticsStaticDimension,
  FactTableDataset,
  ExplorationConfig,
  DataSourceDataset,
  SqlDataset,
  ProductAnalyticsResult,
  ProductAnalyticsResultRow,
  FunnelDataset,
  PopulationQueryInput,
  SinceQualifiedPopulationQueryInput,
  FactTableStepForUnit,
  dateGranularity,
} from "../../validators/product-analytics";
import type { FactTablePopulationStep } from "../../validators/population";
import { hasPopulationSourceType } from "../../populations";
import {
  getRowFilterSQL,
  getColumnExpression,
  getFactTableIdColumnExpression,
  getAggregateFilters,
  getFactTableTimestampColumn,
  isFactCompoundMetric,
  isFactFunnelMetric,
} from "../../experiments/experiments";
import { getCappingTailState, FunnelStep } from "../../validators/fact-table";
import { hasTimestampColumn } from "./utils";
import { buildJourneySql, transformJourneyRowsToResult } from "./journey-sql";
import { factTableHasResolvableColumn } from "./columns";
import { getExperimentPreviewPopulation } from "./populations";

// Internal Type definitions
type MinimalFactTable = Pick<
  FactTableInterface,
  "sql" | "columns" | "filters" | "userIdTypes" | "userIdColumns"
> & {
  // SQL explorations may omit a timestamp (non-time-series). Fact tables
  // still default missing columns to "timestamp" in toMinimalFactTable.
  timestampColumn: string | null;
  quoteTimestampColumn: boolean;
};

function toMinimalFactTable(factTable: FactTableInterface): MinimalFactTable {
  return {
    ...factTable,
    timestampColumn: getFactTableTimestampColumn(factTable),
    quoteTimestampColumn: false,
  };
}

function getTimestampColumnExpression(
  factTable: MinimalFactTable,
  helpers: SqlDialect,
): string | null {
  if (!hasTimestampColumn(factTable.timestampColumn)) {
    return factTable.quoteTimestampColumn ? null : "timestamp";
  }
  if (!factTable.quoteTimestampColumn) return factTable.timestampColumn;

  return quoteColumnIdentifier(factTable.timestampColumn, helpers);
}

// The metric fields an exploration's SQL reads, so only edits to them bust its cache
export const EXPLORATION_METRIC_QUERY_FIELDS = [
  "metricType",
  "numerator",
  "denominator",
  "cappingSettings",
  "windowSettings",
  "quantileSettings",
] as const;

// Funnel fact metrics are excluded: product-analytics explorations describe
// their own funnels through the funnel dataset, and a funnel fact metric has no
// numerator column to roll up.
type MinimalMetric = Pick<
  StandardFactMetricInterface,
  "id" | "name" | (typeof EXPLORATION_METRIC_QUERY_FIELDS)[number]
>;
interface MinimalDatasourceInterface {
  type?: string;
  settings?: DataSourceSettings | null;
}

// Per-org managed-warehouse tables that carry the `attributes` JSON column, so a
// `data_source` exploration querying one directly can be given the same column aliases
// the fact table uses. Matches the table-name suffix (the information-schema path may be
// db-qualified / backtick-quoted).
const MANAGED_WAREHOUSE_PER_ORG_TABLES = new Set<string>([
  MANAGED_WAREHOUSE_EVENTS_TABLE,
  MANAGED_WAREHOUSE_EXPERIMENT_VIEWS_TABLE,
]);
function isManagedWarehousePerOrgTable(path: string): boolean {
  const table = path.replace(/`/g, "").split(".").pop()?.trim().toLowerCase();
  return table !== undefined && MANAGED_WAREHOUSE_PER_ORG_TABLES.has(table);
}
// What a series contributes to the result:
// - value: a returned value (a metric, or a fact table / data source / Population value)
// - denominator: the denominator half of a ratio metric
// - populationCount: the Population's member count, reported as each row's
//   `populationCount` rather than returned as a value
type SeriesRole = "value" | "denominator" | "populationCount";
type Series =
  | {
      role: "value" | "denominator";
      metric: MinimalMetric;
      unit?: string;
      // The series' position in the result
      index: number;
    }
  | {
      role: "populationCount";
      metric: MinimalMetric;
      unit: string;
    };
interface FactTableGroup {
  index: number;
  factTable: MinimalFactTable;
  series: Series[];
  units: string[];
}
interface SeriesData {
  role: SeriesRole;
  unit: string | null;
  alias: string;
  percentileCapValueExpr: string | null;
  /** Same column basis as `percentileCapValueExpr`; used for lower-tail percentile caps. */
  percentileLowerCapValueExpr: string | null;
  eventValueExpr: string;
  unitAggregationExpr: string | null;
  rollupAggregationExpr: string;
  rollupCountExpr: string | null;
  presenceExpr: string | null;
}
interface DimensionData {
  alias: string;
  valueExpr: string;
}
interface CTE {
  name: string;
  sql: string;
}
export interface DateRange {
  startDate: Date;
  endDate: Date;
}

function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${value}`);
}

// The Population count series has a fixed alias, so its columns are found by
// name rather than by position among the series.
const POPULATION_COUNT_ALIAS = "population_count";

// Columns of a `sinceQualified` population's `membersSql`. Named so they
// can't collide with a fact table's own columns when the two are joined.
export const POPULATION_MEMBER_COLUMNS = {
  unit: "gb_member_unit_id",
  variation: "gb_member_variation",
  enteredAt: "gb_member_entered_at",
} as const;
// Kept as its own CTE, as experiment results do, so an assignment query that
// starts with its own WITH clause is nested no deeper than it is there.
export const POPULATION_EXPOSURES_CTE = "_population_exposures";
export const VARIATION_DIMENSION_HAS_NO_VARIATIONS =
  "None of the variations to group by are in the population.";
export const VARIATION_DIMENSION_NEEDS_EXPERIMENT_POPULATION =
  "Grouping by variation requires a population defined by an experiment.";
const POPULATION_MEMBERS_CTE = "_population_members";

function getSeriesAliases(index: number) {
  return {
    base: `m${index}`,
    numerator: `m${index}_numerator`,
    denominator: `m${index}_denominator`,
    populationNumerator: `m${index}_population_numerator`,
  };
}

// How a series' running total since exposure is built for an experiment
// exposure population: members counted once, from the first date bucket they
// have a value in, or a running sum of each bucket's total.
type CumulativeSeries =
  | { kind: "members"; alias: string; unitCTE: string; unitColumn: string }
  | { kind: "sum"; alias: string };

// Null for series a running total isn't defined for, such as a max or a
// distinct count, which can't be added up across date buckets.
function getCumulativeKind(series: Series): CumulativeSeries["kind"] | null {
  if (series.role !== "value") return null;
  const { metricType, numerator } = series.metric;
  if (metricType === "proportion") return "members";
  const sums =
    numerator.column === "$$count" ||
    (numerator.column !== "$$distinctDates" &&
      (numerator.aggregation === undefined || numerator.aggregation === "sum"));
  return metricType === "mean" && sums ? "sum" : null;
}

function getSeriesAlias(series: Series): string {
  switch (series.role) {
    case "value":
      return getSeriesAliases(series.index).base;
    case "denominator":
      return getSeriesAliases(series.index).denominator;
    case "populationCount":
      return POPULATION_COUNT_ALIAS;
  }
  return assertNever(series);
}

// The rollup column holding a series' value
function getValueColumn(alias: string): string {
  return alias.endsWith("_denominator") ? alias : `${alias}_numerator`;
}

// Helpers to convert to internal types
function getSeriesAndUnitsFromValues(
  values:
    | FactTableDataset["values"]
    | DataSourceDataset["values"]
    | SqlDataset["values"],
): { series: Series[]; units: string[] } {
  const units = new Set<string>();

  const series: Series[] = [];
  let index = 0;
  for (const value of values) {
    const metric = createSimpleMetric(
      value.valueType,
      value.valueColumn,
      value.rowFilters,
      value.name,
    );
    series.push({
      metric,
      index: index++,
      unit: value.unit || undefined,
      role: "value",
    });

    if (value.unit) {
      units.add(value.unit);
    }
  }

  return { series, units: Array.from(units) };
}
// A population as a distinct-units count with an optional aggregate filter.
// Used for population previews and for a metric dataset's population.
function createPopulationMetric(
  population: FactTablePopulationStep,
  id: string,
  name: string,
): MinimalMetric {
  const metric = createSimpleMetric(
    "unit_count",
    null,
    population.rowFilters,
    name,
  );
  return {
    ...metric,
    id,
    numerator: {
      ...metric.numerator,
      factTableId: population.source.factTableId,
      ...(population.aggregateFilter && population.aggregateFilterColumn
        ? {
            aggregateFilter: population.aggregateFilter,
            aggregateFilterColumn: population.aggregateFilterColumn,
          }
        : {}),
    },
  };
}

// The Population count series, placed after a metric dataset's other series.
function createPopulationCountSeries(population: FactTableStepForUnit): Series {
  return {
    metric: createPopulationMetric(population, "population", "Population"),
    unit: population.unit,
    role: "populationCount",
  };
}

// A Fact Table population's members are a distinct-units count with an
// optional aggregate filter, applied per unit within each dimension bucket
// (e.g. per day), not across the whole date range.
function getPopulationFactTableGroup(
  population: PopulationQueryInput | null,
  factTableMap: FactTableMap,
): FactTableGroup {
  if (population?.membership !== "perBucket") {
    throw new Error("The population was not resolved");
  }
  const factTable = factTableMap.get(population.source.factTableId);
  if (!factTable) {
    throw new Error(`Fact table ${population.source.factTableId} not found`);
  }
  return {
    index: 0,
    factTable: toMinimalFactTable(factTable),
    series: [
      {
        index: 0,
        unit: population.unit,
        metric: createPopulationMetric(population, "population_0", "Members"),
        role: "value",
      },
    ],
    units: [population.unit],
  };
}

function getFactTableGroups({
  config,
  factTableMap,
  metricMap,
  datasource,
  population,
  dialect,
}: {
  config: ExplorationConfig;
  factTableMap: FactTableMap;
  metricMap: Map<string, FactMetricInterface>;
  datasource: MinimalDatasourceInterface;
  population: PopulationQueryInput | null;
  dialect: SqlDialect;
}): FactTableGroup[] {
  if (!config.dataset) {
    throw new Error("Dataset is required");
  }
  const datasourceSettings = datasource.settings || null;

  switch (config.dataset.type) {
    case "data_source": {
      if (!hasTimestampColumn(config.dataset.timestampColumn)) {
        throw new Error("Timestamp column is required");
      }
      // For a migrated managed warehouse, re-expose former materialized columns as
      // top-level aliases (same as the fact table) so bare references in a raw
      // `data_source` exploration keep resolving. No-op for legacy/other datasources.
      const aliasClause =
        datasource.type === "growthbook_clickhouse" &&
        isManagedWarehousePerOrgTable(config.dataset.path)
          ? buildManagedWarehouseAttributeAliasClause(datasourceSettings)
          : "";
      return [
        {
          index: 0,
          factTable: createStubFactTable(
            `SELECT *${aliasClause} FROM ${config.dataset.path}`,
            config.dataset.timestampColumn,
            config.dataset.columnTypes,
            datasourceSettings,
          ),
          ...getSeriesAndUnitsFromValues(config.dataset.values),
        },
      ];
    }
    case "sql":
      return [
        {
          index: 0,
          factTable: createStubFactTable(
            stripTrailingSemicolon(
              config.dataset.sql,
              getSqlStringRules(dialect),
            ),
            config.dataset.timestampColumn,
            config.dataset.columnTypes,
            datasourceSettings,
          ),
          ...getSeriesAndUnitsFromValues(config.dataset.values),
        },
      ];
    case "fact_table":
      return (() => {
        if (!config.dataset.factTableId) {
          throw new Error("Fact table ID is required");
        }
        const factTable = factTableMap.get(config.dataset.factTableId);
        if (!factTable) {
          throw new Error(`Fact table ${config.dataset.factTableId} not found`);
        }
        return [
          {
            index: 0,
            factTable: toMinimalFactTable(factTable),
            ...getSeriesAndUnitsFromValues(config.dataset.values),
          },
        ];
      })();
    case "population":
      return [getPopulationFactTableGroup(population, factTableMap)];
    case "funnel":
    case "journey":
      // Dispatched away from this code path in generateProductAnalyticsSQL;
      // these branches exist so the switch is exhaustive over the dataset union.
      throw new Error(
        `${config.dataset.type} datasets are not handled by getFactTableGroups`,
      );
    case "metric":
      return (() => {
        const groups: Record<string, FactTableGroup> = {};
        if (config.dataset.population && !population) {
          throw new Error("The exploration's Population was not resolved");
        }
        let seriesIndex = 0;
        for (const value of config.dataset.values) {
          const originalMetric = metricMap.get(value.metricId);
          if (!originalMetric) {
            throw new Error(`Metric ${value.metricId} not found`);
          }
          if (isFactFunnelMetric(originalMetric)) {
            throw new Error(
              `Metric ${value.metricId} is a funnel metric, which is not supported here. Use a funnel exploration instead.`,
            );
          }
          if (isFactCompoundMetric(originalMetric)) {
            throw new Error(
              `Metric ${value.metricId} is a compound metric, which is not supported here.`,
            );
          }

          const metric: MinimalMetric = {
            id: originalMetric.id,
            name: originalMetric.name,
            metricType: originalMetric.metricType,
            cappingSettings: originalMetric.cappingSettings,
            windowSettings: originalMetric.windowSettings,
            quantileSettings: originalMetric.quantileSettings,
            numerator: {
              ...originalMetric.numerator,
              rowFilters: [
                ...(originalMetric.numerator.rowFilters || []),
                ...(value.rowFilters || []),
              ],
            },
            denominator: originalMetric.denominator
              ? {
                  ...originalMetric.denominator,
                  rowFilters: [
                    ...(originalMetric.denominator.rowFilters || []),
                    ...(value.rowFilters || []),
                  ],
                }
              : null,
          };

          const factTable = factTableMap.get(metric.numerator.factTableId);
          if (!factTable) {
            throw new Error(
              `Fact table ${metric.numerator.factTableId} not found`,
            );
          }
          if (!groups[factTable.id]) {
            groups[factTable.id] = {
              index: Object.keys(groups).length,
              factTable: toMinimalFactTable(factTable),
              series: [],
              units: [],
            };
          }
          const group = groups[factTable.id];
          group.series.push({
            index: seriesIndex,
            metric,
            unit: value.unit || undefined,
            role: "value",
          });
          if (value.unit && !group.units.includes(value.unit)) {
            group.units.push(value.unit);
          }

          if (metric.metricType === "ratio" && metric.denominator) {
            const denominatorFactTable = factTableMap.get(
              metric.denominator.factTableId,
            );
            if (!denominatorFactTable) {
              throw new Error(
                `Fact table ${metric.denominator.factTableId} not found`,
              );
            }
            if (!groups[denominatorFactTable.id]) {
              groups[denominatorFactTable.id] = {
                index: Object.keys(groups).length,
                factTable: toMinimalFactTable(denominatorFactTable),
                series: [],
                units: [],
              };
            }
            const denominatorGroup = groups[denominatorFactTable.id];
            denominatorGroup.series.push({
              index: seriesIndex,
              metric,
              unit: value.denominatorUnit || undefined,
              role: "denominator",
            });
            if (
              value.denominatorUnit &&
              !denominatorGroup.units.includes(value.denominatorUnit)
            ) {
              denominatorGroup.units.push(value.denominatorUnit);
            }
          }
          seriesIndex++;
        }
        // A population from another source joins its members to every
        // group instead (see generateFactTableCTE).
        if (population && hasPopulationSourceType(population, "factTable")) {
          const group = groups[population.source.factTableId];
          if (
            !group ||
            Object.keys(groups).length > 1 ||
            group.series.some((s) => s.unit !== population.unit)
          ) {
            throw new Error(
              "Every metric must use the population's Fact Table and identifier type in order to be filtered by population membership.",
            );
          }
          group.series.push(createPopulationCountSeries(population));
        }
        return Object.values(groups);
      })();
  }
}
/**
 * A `customLookback` value only describes a window when it is a positive
 * number. Zero, negatives and non-finite values are treated as absent.
 */
export function isPositiveLookbackValue(
  value: number | null | undefined,
): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Start of the UTC calendar day `daysBack` days before today. Rolling presets are
 * inclusive of both end days, so "past N days" passes `N - 1`. Subtracting a raw
 * N without truncating leaves the start at the current time-of-day, which touches
 * N + 1 calendar days and renders as N + 1 day buckets.
 */
function startOfUtcDaysAgo(daysBack: number): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysBack);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/**
 * Start of the inclusive window covering the last `months` calendar months. Steps
 * back `months` then forward a day, since anchoring on the same day-of-month
 * would span `months` *and* a day.
 */
function startOfUtcMonthsAgo(months: number): Date {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - months);
  d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

export function isRollingDateRange(
  dateRange: ExplorationConfig["dateRange"],
): boolean {
  return (
    dateRange.predefined !== "yesterday" &&
    dateRange.predefined !== "lastCalendarYear" &&
    dateRange.predefined !== "customDateRange"
  );
}

export function calculateProductAnalyticsDateRange(
  dateRange: ExplorationConfig["dateRange"],
): DateRange {
  const startDate = new Date();
  const endDate = new Date();

  switch (dateRange.predefined) {
    case "today":
      startDate.setUTCHours(0, 0, 0, 0);
      return { startDate, endDate };
    case "yesterday": {
      // A complete day, unlike `today` which runs up to "now".
      startDate.setUTCDate(startDate.getUTCDate() - 1);
      startDate.setUTCHours(0, 0, 0, 0);
      const yesterdayEnd = new Date(startDate);
      yesterdayEnd.setUTCHours(23, 59, 59, 999);
      return { startDate, endDate: yesterdayEnd };
    }
    case "last7Days":
      return { startDate: startOfUtcDaysAgo(6), endDate };
    case "last30Days":
      return { startDate: startOfUtcDaysAgo(29), endDate };
    case "last90Days":
      return { startDate: startOfUtcDaysAgo(89), endDate };
    case "last12Months":
      return { startDate: startOfUtcMonthsAgo(12), endDate };
    case "lastCalendarYear": {
      // The whole prior calendar year — fixed until the year rolls over.
      const year = startDate.getUTCFullYear() - 1;
      return {
        startDate: new Date(Date.UTC(year, 0, 1, 0, 0, 0, 0)),
        endDate: new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999)),
      };
    }
    case "customLookback": {
      // A negative or non-finite lookback would move the start date past the
      // end and produce an inverted window, so anything that isn't a positive
      // number falls back to the 30-day default alongside a missing value.
      if (
        !isPositiveLookbackValue(dateRange.lookbackValue) ||
        !dateRange.lookbackUnit
      ) {
        return { startDate: startOfUtcDaysAgo(29), endDate };
      }
      const unit = dateRange.lookbackUnit;
      const value = dateRange.lookbackValue;
      if (unit === "hour") {
        // Sub-day windows stay on instants; truncating would widen "past 6
        // hours" to everything since midnight.
        startDate.setUTCHours(startDate.getUTCHours() - value);
        return { startDate, endDate };
      }
      if (unit === "day") {
        return { startDate: startOfUtcDaysAgo(value - 1), endDate };
      }
      if (unit === "week") {
        return { startDate: startOfUtcDaysAgo(value * 7 - 1), endDate };
      }
      return { startDate: startOfUtcMonthsAgo(value), endDate };
    }
    case "customDateRange": {
      // The user picked calendar days, not instants, so expand the start to
      // `00:00:00.000` UTC and the end to `23:59:59.999` UTC. Without the
      // end-of-day expansion, picking "Apr 1 → May 1" would silently drop
      // everything that happened on May 1.
      const startDate = getValidDate(dateRange.startDate);
      startDate.setUTCHours(0, 0, 0, 0);
      const endDate = getValidDate(dateRange.endDate);
      endDate.setUTCHours(23, 59, 59, 999);
      return { startDate, endDate };
    }
  }
}

// Get date granularity
export function getDateGranularity(
  granularity: "auto" | "hour" | "day" | "week" | "month" | "year",
  dateRange: DateRange,
): "hour" | "day" | "week" | "month" | "year" {
  // Calculate number of days between start and end date
  const msPerDay = 1000 * 60 * 60 * 24;
  const diffTime = dateRange.endDate.getTime() - dateRange.startDate.getTime();
  const days = diffTime / msPerDay;

  // If explicit granularity is valid for the date range, return it
  if (granularity === "hour" && days <= 8) return "hour";
  if (granularity === "day" && days <= 94) return "day";
  if (granularity === "week" && days <= 365) return "week";
  if (granularity === "month") return "month";
  if (granularity === "year") return "year";

  // Fall back to auto granularity
  if (days < 3) return "hour";
  if (days < 63) return "day";
  return "month";
}

/** `config.dimensions` with each date dimension's granularity resolved for
 * the config's date range, so `auto` and what it resolves to count as the
 * same run. The cache key, dashboard staleness and fetch keys all use it. */
export function resolveDateDimensions<
  D extends {
    dimensionType: string;
    dateGranularity?: (typeof dateGranularity)[number];
  },
>(config: {
  dateRange: ExplorationConfig["dateRange"];
  dimensions: readonly D[];
}): D[] {
  const dateRange = calculateProductAnalyticsDateRange(config.dateRange);
  return config.dimensions.map((dimension) =>
    dimension.dimensionType === "date" && dimension.dateGranularity
      ? {
          ...dimension,
          dateGranularity: getDateGranularity(
            dimension.dateGranularity,
            dateRange,
          ),
        }
      : dimension,
  );
}

/** Date granularities valid for a resolved date range (for filtering dropdown
 * options and for `sanitizeDimensions`). A granularity is valid if
 * `getDateGranularity` returns it unchanged (or, for "auto", always valid). */
export function getValidDateGranularities(
  dateRange: DateRange,
): (typeof dateGranularity)[number][] {
  return dateGranularity.filter(
    (g) => g === "auto" || getDateGranularity(g, dateRange) === g,
  );
}

// Generate row filter SQL
export function generateRowFilterSQL(
  rowFilters: RowFilter[],
  factTable: MinimalFactTable,
  helpers: SqlDialect,
): string[] {
  if (!rowFilters.length) {
    return [];
  }

  return rowFilters
    .map((filter) => {
      const sql = getRowFilterSQL({
        rowFilter: filter,
        factTable,
        escapeStringLiteral: helpers.escapeStringLiteral,
        stringMatch: helpers.stringMatch,
        jsonExtract: helpers.jsonExtract,
        evalBoolean: helpers.evalBoolean,
        castToTimestamp: helpers.castToTimestamp,
        identifierQuote: helpers.identifierQuote,
      });
      return sql;
    })
    .filter((sql): sql is string => sql !== null);
}

/**
 * Scan-level WHERE for several row-filter groups (series, funnel steps)
 * reading the same fact table: the minimal OR of the groups. "" means no
 * pushdown (some group is unfiltered, so every row is needed).
 */
export function generatePushdownFilterSQL(
  rowFilterGroups: RowFilter[][],
  factTable: MinimalFactTable,
  helpers: SqlDialect,
): string {
  return buildMinimalOrCondition(
    rowFilterGroups.map((filters) =>
      generateRowFilterSQL(filters, factTable, helpers),
    ),
  );
}

// Dimension values are compared against string literals — the 'other' fallback
// and pinned values — so a non-string column has to be cast to match. String
// columns are left alone so existing SQL, and the predicate pushdown a bare
// column still allows, are unchanged.
function castDimensionValueToString(
  columnExpr: string,
  column: string,
  factTable: MinimalFactTable,
  helpers: SqlDialect,
): string {
  const [head, ...rest] = column.split(".");
  const col = factTable.columns.find((c) => c.column === head);
  const datatype =
    rest.length > 0 && col?.datatype === "json"
      ? col.jsonFields?.[rest.join(".")]?.datatype
      : col?.datatype;
  // An unresolved column keeps today's behaviour rather than guessing.
  return datatype && datatype !== "string"
    ? helpers.castToString(columnExpr)
    : columnExpr;
}

// Build `column IN (...)` clauses for every static (pinned-values) dimension,
// so callers can drop rows outside the pinned list before aggregation.
function getStaticDimensionFilters(
  dimensions: ProductAnalyticsDimension[],
  factTable: MinimalFactTable,
  helpers: SqlDialect,
): string[] {
  const staticDimensions = dimensions.filter(
    (d): d is ProductAnalyticsStaticDimension =>
      d.dimensionType === "static" && d.values.length > 0,
  );

  return staticDimensions.map((d) => {
    const columnExpr = getColumnExpression(
      d.column,
      factTable,
      helpers.jsonExtract,
    );
    const valueList = d.values
      .map((v) => `'${helpers.escapeStringLiteral(v)}'`)
      .join(", ");
    return `${castDimensionValueToString(
      columnExpr,
      d.column,
      factTable,
      helpers,
    )} IN (${valueList})`;
  });
}

function getCappingSettings(
  metric: MinimalMetric,
): MetricCappingSettings | null {
  if (metric.metricType === "proportion") return null;

  const cs = metric.cappingSettings;
  if (!cs) return null;

  if (getCappingTailState(cs).anyCap) {
    return cs;
  }

  return null;
}

// Generate dimension expression
export function generateDimensionExpression(
  dimension: ProductAnalyticsDimension,
  dimensionIndex: number,
  factTableGroup: FactTableGroup,
  helpers: SqlDialect,
  dateRange: DateRange,
): string {
  const factTable = factTableGroup.factTable;
  switch (dimension.dimensionType) {
    case "date": {
      const timestampColumn = getTimestampColumnExpression(factTable, helpers);
      if (!timestampColumn) {
        throw new Error("Date dimensions require a timestamp column");
      }
      const granularity = getDateGranularity(
        dimension.dateGranularity,
        dateRange,
      );
      return `${helpers.dateTrunc(timestampColumn, granularity)}`;
    }
    case "dynamic": {
      const topCTE = `_dimension${dimensionIndex}_top`;
      const columnExpr = castDimensionValueToString(
        getColumnExpression(
          dimension.column || "",
          factTable,
          helpers.jsonExtract,
          "",
          helpers.identifierQuote,
        ),
        dimension.column || "",
        factTable,
        helpers,
      );
      return `CASE 
        WHEN ${columnExpr} IN (SELECT value FROM ${topCTE}) THEN ${columnExpr}
        ELSE 'other'
      END`;
    }
    case "static": {
      // Rows outside the pinned value list are dropped entirely (filtered in
      // generateFactTableCTE / buildFunnelSql), so this is just the raw
      // column — no CASE/'other' fallback needed.
      return getColumnExpression(
        dimension.column,
        factTable,
        helpers.jsonExtract,
        "",
        helpers.identifierQuote,
      );
    }
    case "slice": {
      const cases = dimension.slices.map(
        (slice) =>
          `WHEN (${generateRowFilterSQL(slice.filters, factTable, helpers).join(" AND ")}) THEN '${helpers.escapeStringLiteral(slice.name)}'`,
      );
      return `CASE
        ${cases.join("\n  ")}
        ELSE 'other'
      END`;
    }
    case "experimentVariation":
      return POPULATION_MEMBER_COLUMNS.variation;
  }
}

// Helper to create minimal FactMetricInterface for simple values
function createSimpleMetric(
  valueType: "count" | "sum" | "unit_count",
  valueColumn: string | null,
  rowFilters: RowFilter[],
  name: string,
): MinimalMetric {
  // Determine metric type and column based on valueType
  let metricType: "mean" | "proportion" = "mean";
  let column: string = valueColumn || "$$count";
  const aggregation: "sum" | "max" | "count distinct" = "sum";

  if (valueType === "unit_count") {
    metricType = "proportion";
    column = "$$distinctUsers";
  } else if (valueType === "count") {
    column = "$$count";
  } else if (valueColumn) {
    column = valueColumn;
  }

  const numerator: ColumnRef = {
    factTableId: "factTable",
    column,
    aggregation,
    rowFilters,
  };

  return {
    id: `simple_${name}_${Date.now()}`,
    name,
    metricType,
    numerator,
    denominator: null,
    cappingSettings: {
      type: "",
      value: 0,
      ignoreZeros: false,
    },
    windowSettings: {
      type: "",
      delayUnit: "days",
      delayValue: 0,
      windowUnit: "days",
      windowValue: 0,
    },
    quantileSettings: null,
  };
}

function getEventValueExpr(
  columnRef: ColumnRef,
  factTable: MinimalFactTable,
  helpers: SqlDialect,
  alias: string,
  cap: MetricCappingSettings | null,
): string {
  let rawValue: string;
  if (columnRef.column === "$$distinctUsers") {
    if (
      columnRef.aggregateFilter &&
      columnRef.aggregateFilterColumn &&
      columnRef.aggregateFilterColumn !== "$$count"
    ) {
      // Same expansion as an ordinary value column below, so a virtual column
      // inlines its expression instead of emitting a name the warehouse cannot
      // resolve. A plain column returns its own name, as before.
      rawValue = getColumnExpression(
        columnRef.aggregateFilterColumn,
        factTable,
        helpers.jsonExtract,
        "",
        helpers.identifierQuote,
      );
    } else {
      rawValue = "1";
    }
  } else if (columnRef.column === "$$count") {
    rawValue = "1";
  } else if (columnRef.column === "$$distinctDates") {
    const timestampColumn = getTimestampColumnExpression(factTable, helpers);
    if (!timestampColumn) {
      throw new Error("Distinct date values require a timestamp column");
    }
    rawValue = helpers.dateTrunc(timestampColumn, "day");
  } else {
    // Expand virtual (computed) columns into their SQL expression, and resolve
    // JSON columns. A plain column just returns its own name here.
    rawValue = getColumnExpression(
      columnRef.column,
      factTable,
      helpers.jsonExtract,
      "",
      helpers.identifierQuote,
    );
  }

  if (cap) {
    if (cap.type === "percentile") {
      rawValue = `LEAST(${rawValue}, COALESCE(${alias}_cap, ${rawValue}))`;
    } else if (cap.type === "absolute") {
      rawValue = `LEAST(${rawValue}, ${cap.value})`;
    }
  }

  const filters = generateRowFilterSQL(
    columnRef.rowFilters || [],
    factTable,
    helpers,
  );
  if (!filters.length) {
    return rawValue;
  }

  return `CASE WHEN (${filters.join(" AND ")}) THEN ${rawValue} ELSE NULL END`;
}

function getUnitAggregationExpr(
  columnRef: ColumnRef,
  alias: string,
  helpers: SqlDialect,
): string {
  if (columnRef.column === "$$distinctDates") {
    return `COUNT(DISTINCT ${alias})`;
  }
  if (columnRef.column === "$$distinctUsers") {
    if (columnRef.aggregateFilter && columnRef.aggregateFilterColumn) {
      const filters = getAggregateFilters({
        columnRef: columnRef,
        column: `SUM(${alias})`,
        ignoreInvalid: true,
      });
      if (filters.length > 0) {
        return `CASE WHEN (${filters.join(" AND ")}) THEN 1 ELSE NULL END`;
      }
    }
    return `MAX(${alias})`;
  }
  if (columnRef.column === "$$count") {
    return `SUM(${alias})`;
  }

  const aggregation = columnRef.aggregation;
  switch (aggregation) {
    case "sum":
      return `SUM(${alias})`;
    case "max":
      return `MAX(${alias})`;
    case "count distinct":
      return `COUNT(DISTINCT ${alias})`;
    case "hll merge":
      return helpers.hllCardinality(helpers.hllReaggregate(alias));
    case "kll merge":
      return helpers.quantileSketchMergePartial(alias);
    case undefined:
      return `SUM(${alias})`;
  }

  return assertNever(aggregation);
}

function getRollupAggregationExpr(
  metric: MinimalMetric,
  columnRef: ColumnRef,
  alias: string,
  helpers: SqlDialect,
  fromUnitAggregation: boolean,
): string {
  if (columnRef.aggregation === "hll merge") {
    return fromUnitAggregation
      ? `SUM(${alias})`
      : helpers.hllCardinality(helpers.hllReaggregate(alias));
  }

  // Quantiles
  if (metric.metricType === "quantile" && metric.quantileSettings) {
    if (columnRef.aggregation === "kll merge") {
      return helpers.quantileSketchExtractPoint(
        helpers.quantileSketchMergePartial(alias),
        metric.quantileSettings.quantile,
      );
    }
    return helpers.percentileApprox(alias, metric.quantileSettings.quantile);
  } else {
    return `SUM(${alias})`;
  }
}

function getRollupCountExpr(metric: MinimalMetric, alias: string): string {
  // Skip count for ratio metrics
  if (metric.metricType === "ratio") return "";
  return `COUNT(${alias})`;
}

// Generate a series' SQL expressions from its metric
function getSeriesData(
  series: Series,
  factTableGroup: FactTableGroup,
  helpers: SqlDialect,
): SeriesData {
  const { factTable } = factTableGroup;
  const { metric, unit, role } = series;
  const columnRef =
    role === "denominator" ? metric.denominator : metric.numerator;

  if (!columnRef) {
    throw new Error(`Column ref not found for metric ${metric.id}`);
  }

  const alias = getSeriesAlias(series);

  const skipUnitAggregation =
    metric.metricType === "quantile" &&
    metric.quantileSettings?.type === "event";

  const requiresUnitAggregation =
    columnRef.aggregation === "max" ||
    columnRef.aggregation === "count distinct" ||
    metric.metricType === "dailyParticipation" ||
    metric.metricType === "proportion" ||
    columnRef.column === "$$distinctUsers" ||
    columnRef.column === "$$distinctDates";

  let selectedUnit = skipUnitAggregation ? null : unit || null;

  // Make sure selected unit is in the fact table user id types
  // Some metrics (like sum), we can fall back to event level aggregation instead
  if (selectedUnit && !factTable.userIdTypes.includes(selectedUnit)) {
    if (!requiresUnitAggregation) {
      selectedUnit = null;
    } else {
      throw new Error(
        `Selected unit ${selectedUnit} is not in the fact table user id types`,
      );
    }
  }

  // Always expose a denominator (unit count) for unit-aggregated non-ratio,
  // non-quantile metrics so the frontend can render either the raw numerator
  // (totals) or numerator/denominator (per-unit averages) based on each
  // value's `showAs` setting.
  //
  // Intentionally symmetric across dataset types: fact_table/data_source
  // datasets (which offer no Show as options, so the denominator is never
  // surfaced) still emit this column. The extra `COUNT(...)` is cheap
  // relative to the rest of the rollup and keeps the SQL shape / result
  // column set identical regardless of dataset type, which simplifies the
  // downstream parser and test fixtures. If this ever becomes a measurable
  // cost, narrow the guard to metric datasets where per-unit is meaningful.
  let rollupCountExpr: string | null = null;
  if (
    selectedUnit &&
    role === "value" &&
    metric.metricType !== "ratio" &&
    metric.metricType !== "quantile"
  ) {
    rollupCountExpr = getRollupCountExpr(metric, alias);
  }

  // Count-like aggregates can turn another series' users into zero contributors.
  // SUM/MAX already preserve NULL for absent activity and need no extra guard.
  // A lone series filters the scan to its own rows, so it needs no guard either.
  const requiresSeriesPresence =
    selectedUnit !== null &&
    factTableGroup.series.length > 1 &&
    (columnRef.aggregation === "count distinct" ||
      columnRef.aggregation === "hll merge" ||
      columnRef.column === "$$distinctDates");
  const presenceExpr = requiresSeriesPresence
    ? getEventValueExpr(
        { ...columnRef, column: "$$count" },
        factTable,
        helpers,
        alias,
        null,
      )
    : null;

  const cappingSettings = getCappingSettings(metric);
  const rawPercentileValueExpr = getEventValueExpr(
    columnRef,
    factTable,
    helpers,
    alias,
    null,
  );

  return {
    role,
    unit: selectedUnit,
    alias,
    percentileCapValueExpr:
      cappingSettings && cappingSettings.type === "percentile"
        ? rawPercentileValueExpr
        : null,
    percentileLowerCapValueExpr: null,
    eventValueExpr: getEventValueExpr(
      columnRef,
      factTable,
      helpers,
      alias,
      cappingSettings,
    ),
    presenceExpr,
    unitAggregationExpr: selectedUnit
      ? getUnitAggregationExpr(columnRef, alias, helpers)
      : null,
    rollupAggregationExpr: getRollupAggregationExpr(
      metric,
      columnRef,
      alias,
      helpers,
      !!selectedUnit,
    ),
    rollupCountExpr,
  };
}

// Create a stub fact table from SQL dataset column types
function createStubFactTable(
  sql: string,
  timestampColumn: string | null,
  columnTypes: Record<
    string,
    "string" | "number" | "date" | "boolean" | "other"
  >,
  datasourceSettings: DataSourceSettings | null,
): MinimalFactTable {
  const columns: ColumnInterface[] = Object.entries(columnTypes).map(
    ([column, datatype]) => ({
      dateCreated: new Date(),
      dateUpdated: new Date(),
      name: column,
      description: "",
      column,
      datatype: datatype as FactTableColumnType,
      numberFormat: "" as NumberFormat,
      deleted: false,
    }),
  );

  // Get available column names
  const columnNames = new Set(Object.keys(columnTypes));

  // Get userIdTypes from datasource settings and intersect with available columns
  let userIdTypes: string[] = []; // Default fallback
  if (datasourceSettings?.userIdTypes) {
    // Extract userIdType strings and filter to only those that exist in columns
    userIdTypes = datasourceSettings.userIdTypes
      .map((ut) => ut.userIdType)
      .filter((userIdType) => columnNames.has(userIdType));

    // If intersection is empty, fall back to default
    if (userIdTypes.length === 0) {
      userIdTypes = [];
    }
  }

  return {
    sql,
    columns,
    userIdTypes,
    timestampColumn: hasTimestampColumn(timestampColumn)
      ? timestampColumn
      : null,
    quoteTimestampColumn: true,
    filters: [],
  };
}

// Generate dynamic dimension CTE
export function generateDynamicDimensionCTE(
  factTableGroup: FactTableGroup,
  dimension: ProductAnalyticsDynamicDimension,
  dimensionIndex: number,
  sourceCTE: CTE,
  helpers: SqlDialect,
): CTE {
  const cteName = `_dimension${dimensionIndex}_top`;

  // Must match generateDimensionExpression's cast, or the IN never hits.
  const columnExpr = castDimensionValueToString(
    getColumnExpression(
      dimension.column || "",
      factTableGroup.factTable,
      helpers.jsonExtract,
      "",
      helpers.identifierQuote,
    ),
    dimension.column || "",
    factTableGroup.factTable,
    helpers,
  );

  return {
    name: cteName,
    sql: `
    SELECT ${columnExpr} as value
    FROM ${sourceCTE.name}
    GROUP BY ${columnExpr}
    ORDER BY COUNT(*) DESC
    LIMIT ${Math.min(dimension.maxValues, 20)}
  `,
  };
}

function generatePercentileCapsCTE(
  factTableGroup: FactTableGroup,
  sourceCTE: CTE,
  helpers: SqlDialect,
): CTE | null {
  const selects: string[] = [];
  factTableGroup.series.forEach((s) => {
    const cappingSettings = getCappingSettings(s.metric);
    if (!cappingSettings) return;

    const seriesData = getSeriesData(s, factTableGroup, helpers);
    const tails = getCappingTailState(cappingSettings);

    if (tails.upperPercentileCapped) {
      selects.push(
        `${helpers.percentileApprox(
          seriesData.percentileCapValueExpr || "NULL",
          cappingSettings.value!,
        )} AS ${seriesData.alias}_cap`,
      );
    }
  });

  if (!selects.length) return null;

  return {
    name: `_factTable${factTableGroup.index}_percentile_caps`,
    sql: `SELECT 
      ${selects.join(",\n  ")}
    FROM ${sourceCTE.name}`,
  };
}

// Generate fact table group CTE
function generateFactTableCTE(
  factTableGroup: FactTableGroup,
  helpers: SqlDialect,
  dateRange: DateRange,
  staticDimensionFilters: string[],
  // Keeps only members' rows, from their first exposure to the phase's end.
  members: {
    unit: string;
    phaseEndDate: Date | null;
    selectVariation: boolean;
  } | null = null,
): CTE {
  const factTable = factTableGroup.factTable;

  const baseSql = factTable.sql;

  // Get a de-duped list of all filters across all series
  const allSeriesFilters: string[][] = [];
  factTableGroup.series.forEach((s) => {
    const columnRef =
      s.role === "denominator" ? s.metric.denominator : s.metric.numerator;

    if (!columnRef) return;

    const filterParts = generateRowFilterSQL(
      columnRef.rowFilters || [],
      factTable,
      helpers,
    );

    allSeriesFilters.push(filterParts);
  });

  const whereClauses: string[] = [];

  const timestampColumn = getTimestampColumnExpression(factTable, helpers);
  if (timestampColumn) {
    whereClauses.push(
      `${timestampColumn} >= ${helpers.toTimestamp(dateRange.startDate)} AND ${timestampColumn} <= ${helpers.toTimestamp(dateRange.endDate)}`,
    );
  }

  const seriesFilter = buildMinimalOrCondition(allSeriesFilters);
  if (seriesFilter) {
    whereClauses.push(seriesFilter);
  }

  whereClauses.push(...staticDimensionFilters);

  let membersJoin = "";
  if (members !== null) {
    const membersUnit = members.unit;
    if (!factTable.userIdTypes.includes(membersUnit)) {
      throw new Error(
        `The population's identifier type ${membersUnit} is not in the fact table user id types`,
      );
    }
    if (!timestampColumn) {
      throw new Error(
        "Experiment exposure populations require a timestamp column",
      );
    }
    const unitColumn = getFactTableIdColumnExpression(
      factTable,
      membersUnit,
      helpers,
    );
    membersJoin = `
    INNER JOIN ${POPULATION_MEMBERS_CTE} p
      ON (p.${POPULATION_MEMBER_COLUMNS.unit} = ${unitColumn})`;
    // Cast as the first exposure is, since BigQuery won't compare a
    // TIMESTAMP with a DATETIME.
    whereClauses.push(
      `${helpers.castUserDateCol(timestampColumn)} >= p.${POPULATION_MEMBER_COLUMNS.enteredAt}`,
    );
    // Later events can come from another phase or a rolled-out variation.
    if (members.phaseEndDate) {
      whereClauses.push(
        `${timestampColumn} <= ${helpers.toTimestamp(members.phaseEndDate)}`,
      );
    }
  }

  return {
    name: `_factTable${factTableGroup.index}`,
    sql: `
    SELECT ${
      membersJoin
        ? members?.selectVariation
          ? `t.*, p.${POPULATION_MEMBER_COLUMNS.variation}`
          : "t.*"
        : "*"
    } FROM (
      -- Raw fact table SQL
      ${baseSql}
    ) t${membersJoin}${
      whereClauses.length
        ? `
    WHERE
      ${whereClauses.join("\n  AND ")}`
        : ""
    }
  `,
  };
}

function generateFactTableRowsCTE(
  factTableGroup: FactTableGroup,
  sourceCTE: CTE,
  percentileCapsCTE: CTE | null,
  dimensions: DimensionData[],
  helpers: SqlDialect,
): CTE {
  const selectCols: string[] = [];

  // Select all dimension columns
  dimensions.forEach((d) => {
    selectCols.push(`${d.valueExpr} AS ${d.alias}`);
  });

  // Select all units
  factTableGroup.units.forEach((unit, i) => {
    const unitColumn = getFactTableIdColumnExpression(
      factTableGroup.factTable,
      unit,
      helpers,
    );
    selectCols.push(`${unitColumn} AS unit${i}`);
  });

  // Select all series event values
  factTableGroup.series.forEach((s) => {
    const seriesData = getSeriesData(s, factTableGroup, helpers);
    selectCols.push(`${seriesData.eventValueExpr} AS ${seriesData.alias}`);
    if (seriesData.presenceExpr !== null) {
      selectCols.push(`${seriesData.presenceExpr} AS ${seriesData.alias}_rows`);
    }
  });

  return {
    name: `_factTable${factTableGroup.index}_rows`,
    sql: `
    SELECT
      ${selectCols.join(",\n  ")}
    FROM ${sourceCTE.name}
    ${percentileCapsCTE ? `CROSS JOIN ${percentileCapsCTE.name}` : ""}
  `,
  };
}

function generateUnitAggregationCTE(
  factTableGroup: FactTableGroup,
  sourceCTE: CTE,
  dimensions: DimensionData[],
  unitIndex: number,
  includedSeries: SeriesData[],
): CTE & { unitColumn: string } {
  const unitColumn = `unit${unitIndex}`;
  const selects: string[] = [];
  const groupBys: string[] = [];

  selects.push(unitColumn);
  groupBys.push(unitColumn);

  // Add dimensions
  dimensions.forEach((d) => {
    selects.push(`${d.alias}`);
    groupBys.push(`${d.alias}`);
  });

  // Add series
  includedSeries.forEach((seriesData) => {
    const expr = seriesData.unitAggregationExpr || "NULL";
    // Preserve actual zeros, but exclude users with no rows matching this series.
    const guardedExpr =
      seriesData.presenceExpr !== null
        ? `CASE WHEN COUNT(${seriesData.alias}_rows) > 0 THEN ${expr} ELSE NULL END`
        : expr;
    selects.push(`${guardedExpr} AS ${seriesData.alias}`);
  });

  return {
    name: `_factTable${factTableGroup.index}_unit${unitIndex}`,
    unitColumn,
    sql: `
    SELECT
      ${selects.join(",\n  ")}
    FROM ${sourceCTE.name}
    GROUP BY ${groupBys.join(", ")}
  `,
  };
}

function generateUnitAggregationRollupCTE(
  factTableGroup: FactTableGroup,
  sourceCTE: CTE,
  dimensions: DimensionData[],
  unitIndex: number,
  includedSeries: SeriesData[],
  allSeriesAliases: string[],
  aliasesWithDenominator: Set<string>,
  dialect: SqlDialect,
): CTE {
  const selects: string[] = [];
  const groupBys: string[] = [];

  // Add dimensions
  dimensions.forEach((d) => {
    selects.push(`${d.alias}`);
    groupBys.push(`${d.alias}`);
  });

  // Add series
  allSeriesAliases.forEach((alias) => {
    const seriesData = includedSeries.find((s) => s.alias === alias);
    const valueAlias = getValueColumn(alias);

    if (seriesData && seriesData.rollupAggregationExpr) {
      selects.push(
        `${dialect.castToFloat(seriesData.rollupAggregationExpr || "NULL")} AS ${valueAlias}`,
      );
      if (aliasesWithDenominator.has(alias)) {
        selects.push(
          `${dialect.castToFloat(seriesData.rollupCountExpr ?? "NULL")} AS ${alias}_denominator`,
        );
      }
    } else {
      selects.push(`${dialect.castToFloat("NULL")} AS ${valueAlias}`);
      if (aliasesWithDenominator.has(alias)) {
        selects.push(`${dialect.castToFloat("NULL")} AS ${alias}_denominator`);
      }
    }
  });

  // With a Population, only its members count toward each series
  const where = includedSeries.some((s) => s.role === "populationCount")
    ? `WHERE ${POPULATION_COUNT_ALIAS} IS NOT NULL`
    : "";

  return {
    name: `_factTable${factTableGroup.index}_unit${unitIndex}_rollup`,
    sql: `
    SELECT
      ${selects.join(",\n  ")}
    FROM ${sourceCTE.name}
    ${where}
    ${groupBys.length ? `GROUP BY ${groupBys.join(", ")}` : ""}
  `,
  };
}

function generateEventRollupCTE(
  factTableGroup: FactTableGroup,
  sourceCTE: CTE,
  dimensions: DimensionData[],
  includedSeries: SeriesData[],
  allSeriesAliases: string[],
  aliasesWithDenominator: Set<string>,
  dialect: SqlDialect,
): CTE {
  const selects: string[] = [];
  const groupBys: string[] = [];

  // Add dimensions
  dimensions.forEach((d) => {
    selects.push(`${d.alias}`);
    groupBys.push(`${d.alias}`);
  });

  // Add series
  allSeriesAliases.forEach((alias) => {
    const seriesData = includedSeries.find((s) => s.alias === alias);
    const valueAlias = getValueColumn(alias);
    if (seriesData && seriesData.rollupAggregationExpr) {
      selects.push(
        `${dialect.castToFloat(seriesData.rollupAggregationExpr || "NULL")} AS ${valueAlias}`,
      );
      if (aliasesWithDenominator.has(alias)) {
        selects.push(
          `${dialect.castToFloat(seriesData.rollupCountExpr ?? "NULL")} AS ${alias}_denominator`,
        );
      }
    } else {
      selects.push(`${dialect.castToFloat("NULL")} AS ${valueAlias}`);
      if (aliasesWithDenominator.has(alias)) {
        selects.push(`${dialect.castToFloat("NULL")} AS ${alias}_denominator`);
      }
    }
  });

  return {
    name: `_factTable${factTableGroup.index}_event_rollup`,
    sql: `
    SELECT
      ${selects.join(",\n  ")}
    FROM ${sourceCTE.name}
    ${groupBys.length ? `GROUP BY ${groupBys.join(", ")}` : ""}
  `,
  };
}

function generateCombinedRollupCTE(rollupCTEs: CTE[]): CTE {
  return {
    name: `_combined_rollup`,
    sql: rollupCTEs.map((r) => `SELECT * FROM ${r.name}`).join("\nUNION ALL\n"),
  };
}

function generateFinalSelect(
  combinedRollupCTE: CTE,
  dimensions: DimensionData[],
  allSeriesData: SeriesData[],
  needsReaggregation: boolean,
): string {
  const selects: string[] = [];
  const groupBys: string[] = [];
  dimensions.forEach((d) => {
    selects.push(`${d.alias}`);
    if (needsReaggregation) {
      groupBys.push(`${d.alias}`);
    }
  });
  allSeriesData.forEach((s) => {
    const valueAlias = getValueColumn(s.alias);
    selects.push(
      needsReaggregation
        ? `MAX(${valueAlias}) AS ${valueAlias}`
        : `${valueAlias} AS ${valueAlias}`,
    );
    if (s.rollupCountExpr) {
      selects.push(
        needsReaggregation
          ? `MAX(${s.alias}_denominator) AS ${s.alias}_denominator`
          : `${s.alias}_denominator AS ${s.alias}_denominator`,
      );
    }
  });
  return `
  SELECT ${selects.join(", ")} 
  FROM ${combinedRollupCTE.name}
  ${groupBys.length ? `GROUP BY ${groupBys.join(", ")}` : ""}`;
}

/* -------------------------------------------------------------------------- */
/* Funnel SQL                                                                 */
/* -------------------------------------------------------------------------- */

interface FunnelFactTableGroup {
  index: number;
  factTable: MinimalFactTable;
  // Step indexes (1-based) sourced from this fact table.
  stepIndexes: number[];
}

/**
 * Group funnel steps by fact table id, preserving the order of fact tables
 * as they first appear in the steps array.
 */
function groupFunnelStepsByFactTable(
  steps: FunnelStep[],
  factTableMap: FactTableMap,
): FunnelFactTableGroup[] {
  const groups: Map<string, FunnelFactTableGroup> = new Map();
  steps.forEach((step, idx) => {
    if (!step.factTableId) {
      throw new Error(
        `Funnel step ${idx + 1} ("${step.name}") is missing a fact table`,
      );
    }
    const existing = groups.get(step.factTableId);
    if (existing) {
      existing.stepIndexes.push(idx + 1);
      return;
    }
    const factTable = factTableMap.get(step.factTableId);
    if (!factTable) {
      throw new Error(`Fact table ${step.factTableId} not found`);
    }
    groups.set(step.factTableId, {
      index: groups.size,
      factTable: toMinimalFactTable(factTable),
      stepIndexes: [idx + 1],
    });
  });
  return Array.from(groups.values());
}

/**
 * Build SQL for a funnel exploration.
 *
 * The query is structured as:
 *   1. One CTE per fact table referenced by any step. Each row emits
 *      `stepN_ts` columns that are NULL except for the steps the row
 *      qualifies for. Date-range filter is applied here.
 *   2. `__funnel_events` UNIONs the fact-table CTEs into a common shape
 *      (NULLs for non-applicable step columns / dimension column).
 *   3. `__funnel_user_aggregates`: a SINGLE per-user GROUP BY that pulls
 *      step 1's earliest timestamp + first-touch dimension AND materializes
 *      a sorted timestamp array per follow-on step. This is the only place
 *      the full per-event log is scanned for step resolution.
 *   4. Chained `__funnel_resolved_step{N}` CTEs resolve each follow-on
 *      step's timestamp via the dialect's `arrayMinInRange` lookup against
 *      that step's pre-sorted array — one row per user, no joins back to
 *      the raw events. The conversion-window and concurrency-window bounds
 *      live in the array filter predicate.
 *   5. The final SELECT aggregates per dimension: per-step counts +
 *      sum/sum-of-squares of time-from-previous-step (ms).
 */
/**
 * Datasource types whose funnel SQL has been execution-verified and are
 * enabled for the standalone funnel explorer at launch. D-PA2 decision: launch
 * on a validated subset first, then expand as each remaining dialect's funnel
 * SQL is execution-tested (see B1a in the deploy-readiness workplan).
 *
 * Keyed on datasource `type` (not `SqlDialect.formatDialect`): formatDialect is
 * the sql-formatter id and is shared across engines (both Athena and Presto are
 * `"trino"`), so it can't express a per-engine subset. `growthbook_clickhouse`
 * (managed warehouse) and `clickhouse` both use the ClickHouse dialect.
 */
export const FUNNEL_SUPPORTED_DATASOURCE_TYPES: readonly DataSourceType[] = [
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

export function isFunnelSupportedDatasourceType(type: DataSourceType): boolean {
  return FUNNEL_SUPPORTED_DATASOURCE_TYPES.includes(type);
}

export function buildFunnelSql(
  config: ExplorationConfig,
  factTableMap: FactTableMap,
  dialect: SqlDialect,
): { sql: string; stepCount: number } {
  if (config.dataset.type !== "funnel") {
    throw new Error("buildFunnelSql called with a non-funnel dataset");
  }
  const dataset: FunnelDataset = config.dataset;
  const steps = dataset.steps;
  if (steps.length < 2) {
    throw new Error("Funnels require at least 2 steps");
  }
  if (!dataset.unit) {
    throw new Error("Funnel unit is required");
  }
  const unit = dataset.unit;
  const concurrencyWindowSeconds = dataset.concurrencyWindowSeconds ?? 0;
  const dateRange = calculateProductAnalyticsDateRange(config.dateRange);
  const ftGroups = groupFunnelStepsByFactTable(steps, factTableMap);

  const resolvedTsColumn = (stepIndex: number) =>
    `step${stepIndex + 1}_resolved_ts`;

  // Validate that the unit exists on every step's fact table.
  for (const group of ftGroups) {
    if (!group.factTable.userIdTypes.includes(unit)) {
      throw new Error(
        `Funnel unit "${unit}" is not a userIdType on fact table for step(s) ${group.stepIndexes.join(", ")}`,
      );
    }
  }

  // Funnels are capped at 1 dimension (Phase 1) and the dimension must
  // resolve against the initial step's fact table.
  const dimension = config.dimensions[0] ?? null;
  const initialFactTable = factTableMap.get(steps[0].factTableId);
  if (!initialFactTable) {
    throw new Error(`Fact table ${steps[0].factTableId} not found`);
  }
  const initialFactTableGroup: FactTableGroup = {
    index: 0,
    factTable: toMinimalFactTable(initialFactTable),
    series: [],
    units: [],
  };
  const dimensionExpr = dimension
    ? generateDimensionExpression(
        dimension,
        0,
        initialFactTableGroup,
        dialect,
        dateRange,
      )
    : null;
  const ctes: CTE[] = [];

  const requireTimestampColumn = (ft: MinimalFactTable): string => {
    const timestampColumn = getTimestampColumnExpression(ft, dialect);
    if (!timestampColumn) {
      throw new Error("Funnel steps require a timestamp column");
    }
    return timestampColumn;
  };

  // 1a. Per-fact-table "raw" CTE — wraps the fact table SQL with the date
  // filter and preserves all raw columns so the optional top-N dimension
  // CTE can read the un-classified column.
  ftGroups.forEach((group) => {
    const ft = group.factTable;
    const timestampColumn = requireTimestampColumn(ft);
    const dateFilter = `${timestampColumn} >= ${dialect.toTimestamp(dateRange.startDate)} AND ${timestampColumn} <= ${dialect.toTimestamp(dateRange.endDate)}`;
    // Rows no step on this table can match are dropped at the scan, the same
    // way multi-series fact table explorations push their filters down.
    const stepsFilter = generatePushdownFilterSQL(
      group.stepIndexes.map((stepN) => steps[stepN - 1].rowFilters),
      ft,
      dialect,
    );
    ctes.push({
      name: `__funnel_ft${group.index}_raw`,
      sql: `
        SELECT * FROM (
          -- Raw fact table SQL
          ${ft.sql}
        ) t
        WHERE ${dateFilter}${stepsFilter ? `\n          AND ${stepsFilter}` : ""}
      `,
    });
  });

  // 1b. Optional dynamic-dimension top-N CTE. Built before the events CTE
  // so the inlined dimensionExpr (which references _dimension0_top) is
  // resolvable.
  if (dimension?.dimensionType === "dynamic") {
    // Rank on step-1 rows only; later steps on the same table skew the top N.
    const initialRawCte = ctes[0];
    const step1Filters = generateRowFilterSQL(
      steps[0].rowFilters,
      ftGroups[0].factTable,
      dialect,
    );
    const topNSourceCte: CTE = step1Filters.length
      ? {
          name: "__funnel_step1_rows",
          sql: `
        SELECT * FROM ${initialRawCte.name}
        WHERE ${step1Filters.join(" AND ")}
      `,
        }
      : initialRawCte;
    if (topNSourceCte !== initialRawCte) ctes.push(topNSourceCte);
    ctes.push(
      generateDynamicDimensionCTE(
        initialFactTableGroup,
        dimension as ProductAnalyticsDynamicDimension,
        0,
        topNSourceCte,
        dialect,
      ),
    );
  }

  // 1c. Per-fact-table events CTE — projects user_id, ts, the dimension
  // (only on the initial fact table; later fact tables emit NULL), and one
  // `stepN_ts` column per funnel step (NULL when this fact table doesn't
  // source that step).
  ftGroups.forEach((group) => {
    const ft = group.factTable;
    const timestampColumn = requireTimestampColumn(ft);
    const unitColumn = getFactTableIdColumnExpression(ft, unit, dialect);
    const selectCols: string[] = [
      `${unitColumn} AS user_id`,
      `${timestampColumn} AS ts`,
      // Funnel dimensions are first-touch from the funnel's start, so only
      // the initial fact table contributes a real dimension value. Cast to a
      // string on every fact table (including the typed-NULL placeholder) so
      // the multi-fact-table UNION column types line up — a bare `NULL` is
      // inferred as INT64 on BigQuery / text on Postgres and clashes with the
      // real (string) dimension value. Dimension values are consumed as string
      // labels downstream (transformFunnelRowsToResult → parseStringValue).
      group.stepIndexes.includes(1) && dimensionExpr
        ? `${dialect.castToString(dimensionExpr)} AS dimension_1`
        : `${dialect.castToString("NULL")} AS dimension_1`,
    ];
    steps.forEach((step, idx) => {
      const stepN = idx + 1;
      const colName = `step${stepN}_ts`;
      if (group.stepIndexes.includes(stepN)) {
        const filters = generateRowFilterSQL(step.rowFilters, ft, dialect);
        const filterClause = filters.length
          ? `(${filters.join(" AND ")})`
          : "TRUE";
        selectCols.push(
          `CASE WHEN ${filterClause} THEN ${timestampColumn} END AS ${colName}`,
        );
      } else {
        // Wrap NULL in a typed cast so the multi-fact-table UNION matches
        // up. Postgres infers a bare `NULL` as `text`, which then conflicts
        // with the real timestamp values emitted by other fact tables.
        selectCols.push(`${dialect.castToTimestamp("NULL")} AS ${colName}`);
      }
    });
    ctes.push({
      name: `__funnel_ft${group.index}_events`,
      sql: `
        SELECT
          ${selectCols.join(",\n          ")}
        FROM __funnel_ft${group.index}_raw
      `,
    });
  });

  // 2. Unified events CTE (UNION across fact tables). When only one fact
  // table is involved we point at its events CTE directly for a simpler plan.
  const eventsCTE: CTE =
    ftGroups.length === 1
      ? { name: "__funnel_ft0_events", sql: "" }
      : {
          name: "__funnel_events",
          sql: ftGroups
            .map((g) => `SELECT * FROM __funnel_ft${g.index}_events`)
            .join("\nUNION ALL\n"),
        };
  if (ftGroups.length > 1) ctes.push(eventsCTE);

  // 3. Per-user aggregate CTE. One GROUP BY user_id pass over the unified
  // events table captures everything we need to resolve the funnel:
  //   - step 1's earliest qualifying timestamp (MIN of step1_ts)
  //   - the first-touch dimension (argMin valueCol=dimension_1 by tsCol=step1_ts)
  //   - one sorted timestamp array per follow-on step (stepN_arr) so the
  //     chained CTEs below can look up the next step in-memory.
  //
  // This replaces the old approach of doing one LEFT JOIN back to the full
  // event log per step. The event log gets scanned exactly once here.
  const userAggregateCols: string[] = ["user_id"];
  if (dimensionExpr) {
    userAggregateCols.push(
      `${dialect.argMinByTimestamp("dimension_1", "step1_ts")} AS dimension_1`,
    );
  }
  userAggregateCols.push(`MIN(step1_ts) AS step1_resolved_ts`);
  for (let i = 1; i < steps.length; i++) {
    const stepN = i + 1;
    // Order every array by the shared raw event timestamp instead of the
    // step's own column: each stepN_ts is a CASE-gated copy of `ts`, so the
    // resulting order is identical, and using one shared expression keeps
    // Redshift happy (all WITHIN GROUP ORDER BYs in a SELECT must match).
    userAggregateCols.push(
      `${dialect.arrayAggSorted(`step${stepN}_ts`, "ts")} AS step${stepN}_arr`,
    );
  }
  const userAggregatesCte: CTE = {
    name: "__funnel_user_aggregates",
    sql: `
      SELECT
        ${userAggregateCols.join(",\n        ")}
      FROM ${eventsCTE.name}
      GROUP BY user_id
    `,
  };
  ctes.push(userAggregatesCte);

  // First-touch, like the dimension itself — filters on `dimension_1`, not
  // raw per-fact-table events (which may also feed later, unrelated steps).
  const staticDimensionFilter =
    dimension?.dimensionType === "static" && dimension.values.length > 0
      ? `dimension_1 IN (${dimension.values
          .map((v) => `'${dialect.escapeStringLiteral(v)}'`)
          .join(", ")})`
      : null;

  // 3a. Drop users who can't survive the funnel (no step 1, or a pinned
  // dimension mismatch) before the per-step CTEs below, so later steps
  // only process users who could still make it into the result.
  const qualifyingUsersCte: CTE = {
    name: "__funnel_qualifying_users",
    sql: `
      SELECT *
      FROM ${userAggregatesCte.name}
      WHERE step1_resolved_ts IS NOT NULL
      ${staticDimensionFilter ? `AND ${staticDimensionFilter}` : ""}
    `,
  };
  ctes.push(qualifyingUsersCte);

  // 3b. Chained step-N resolution. Each CTE reads the previous one directly
  // (it already carries `stepN_arr` forward) and "consumes" its own array,
  // replacing it with `stepN_resolved_ts` and forwarding the rest.
  let prevCte: CTE = qualifyingUsersCte;
  const carriedCols: string[] = [];
  if (dimensionExpr) carriedCols.push("dimension_1");
  carriedCols.push("step1_resolved_ts");
  for (let i = 1; i < steps.length; i++) {
    const step = steps[i];
    const stepN = i + 1;
    const prevExpr = buildPrevResolvedExpr({
      steps,
      index: i,
      resolvedTsColumn,
      alias: "r",
    });
    const windowSeconds = step.conversionWindow
      ? conversionWindowToSeconds(step.conversionWindow)
      : null;
    const lowerBound =
      concurrencyWindowSeconds > 0
        ? dialect.addIntervalSeconds(prevExpr, "-", concurrencyWindowSeconds)
        : prevExpr;
    const upperBound =
      windowSeconds != null
        ? dialect.addIntervalSeconds(prevExpr, "+", windowSeconds)
        : null;
    const selectCols: string[] = ["r.user_id"];
    for (const c of carriedCols) selectCols.push(`r.${c}`);
    selectCols.push(
      `${dialect.arrayMinInRange(`r.step${stepN}_arr`, lowerBound, upperBound)} AS step${stepN}_resolved_ts`,
    );
    // Forward arrays that subsequent step CTEs still need to consume.
    for (let j = i + 1; j < steps.length; j++) {
      selectCols.push(`r.step${j + 1}_arr`);
    }
    const cte: CTE = {
      name: `__funnel_resolved_step${stepN}`,
      sql: `
        SELECT
          ${selectCols.join(",\n          ")}
        FROM ${prevCte.name} r
      `,
    };
    ctes.push(cte);
    carriedCols.push(`step${stepN}_resolved_ts`);
    prevCte = cte;
  }

  // 4. Final aggregation: counts + time-from-previous stats per step.
  const finalSelects: string[] = [];
  const finalGroupBys: string[] = [];
  if (dimensionExpr) {
    finalSelects.push("dimension_1");
    finalGroupBys.push("dimension_1");
  }
  steps.forEach((_step, i) => {
    const stepN = i + 1;
    finalSelects.push(
      `${dialect.castToFloat(`COUNT(step${stepN}_resolved_ts)`)} AS step${stepN}_count`,
    );
    if (i > 0) {
      const prevExpr = buildPrevResolvedExpr({
        steps,
        index: i,
        resolvedTsColumn,
      });
      // Express the diff in hours so the sum-of-squares stays well below
      // MAX_SAFE_INTEGER at scale. Millisecond-precision squares overflow
      // JS numbers with only a few thousand users.
      const diffExpr = `(${dialect.castToFloat(dialect.dateDiffMs(prevExpr, `step${stepN}_resolved_ts`))} / 3600000)`;
      finalSelects.push(
        `SUM(CASE WHEN step${stepN}_resolved_ts IS NOT NULL THEN ${diffExpr} END) AS step${stepN}_tfp_sum_hrs`,
      );
      finalSelects.push(
        `SUM(CASE WHEN step${stepN}_resolved_ts IS NOT NULL THEN ${diffExpr} * ${diffExpr} END) AS step${stepN}_tfp_sum_sq_hrs`,
      );
    }
  });

  // step1_resolved_ts IS NOT NULL and the static dimension filter (if any)
  // are already applied in __funnel_qualifying_users, above.
  const finalSelect = `
    SELECT
      ${finalSelects.join(",\n      ")}
    FROM ${prevCte.name}
    ${finalGroupBys.length ? `GROUP BY ${finalGroupBys.join(", ")}` : ""}
  `;

  const sql = format(
    `
    WITH
      ${ctes.map((c) => `${c.name} AS (\n${c.sql}\n)`).join(",\n      ")}
    ${finalSelect}
    `,
    dialect.formatDialect,
  );

  return { sql, stepCount: steps.length };
}

/**
 * Parse warehouse rows produced by `buildFunnelSql` into the funnel result
 * shape. Each input row carries `dimension_1` (if a dimension was set) plus
 * `step{N}_count`, `step{N}_tfp_sum_hrs`, `step{N}_tfp_sum_sq_hrs` columns.
 */
export function transformFunnelRowsToResult(
  config: ExplorationConfig,
  rows: Record<string, unknown>[],
): ProductAnalyticsResult {
  if (config.dataset.type !== "funnel") {
    throw new Error(
      "transformFunnelRowsToResult called with non-funnel config",
    );
  }
  const steps = config.dataset.steps;
  const hasDimension = config.dimensions.length > 0;
  const result: ProductAnalyticsResult = { rows: [] };

  for (const row of rows) {
    const resultRow: ProductAnalyticsResultRow = {
      dimensions: hasDimension ? [parseStringValue(row["dimension_1"])] : [],
      steps: steps.map((_step, i) => {
        const stepN = i + 1;
        return {
          count: parseNumberValue(row[`step${stepN}_count`]) ?? 0,
          timeFromPrevSumHrs:
            i === 0 ? null : parseNumberValue(row[`step${stepN}_tfp_sum_hrs`]),
          timeFromPrevSumSquaresHrs:
            i === 0
              ? null
              : parseNumberValue(row[`step${stepN}_tfp_sum_sq_hrs`]),
        };
      }),
    };
    result.rows.push(resultRow);
  }

  return result;
}

/* -------------------------------------------------------------------------- */

export function generateProductAnalyticsSQL(
  config: ExplorationConfig,
  factTableMap: FactTableMap,
  metricMap: Map<string, FactMetricInterface>,
  dialect: SqlDialect,
  datasource: MinimalDatasourceInterface,
  // Null when the config has no population.
  population: PopulationQueryInput | null = null,
): {
  sql: string;
  orderedMetricIds: string[];
} {
  if (!config.dataset) {
    throw new Error("Dataset is required");
  }

  if (
    config.dataset.type !== "metric" &&
    config.dimensions.some((d) => d.dimensionType === "experimentVariation")
  ) {
    throw new Error(VARIATION_DIMENSION_NEEDS_EXPERIMENT_POPULATION);
  }

  // Funnels have a structurally different query (chained per-step CTEs
  // instead of per-fact-table rollups), so dispatch early.
  if (config.dataset.type === "funnel") {
    const { sql } = buildFunnelSql(config, factTableMap, dialect);
    return { sql, orderedMetricIds: [] };
  }
  if (config.dataset.type === "journey") {
    const { sql } = buildJourneySql(config, factTableMap, dialect);
    return { sql, orderedMetricIds: [] };
  }
  if (config.chartType === "rawTable") {
    return {
      sql: generateProductAnalyticsRawTableSQL(config, dialect),
      orderedMetricIds: [],
    };
  }

  const dateRange = calculateProductAnalyticsDateRange(config.dateRange);

  const experimentPreview = getExperimentPreviewPopulation(config, population);
  if (experimentPreview) {
    return {
      sql: generateNewMembersSQL(config, experimentPreview, dialect),
      orderedMetricIds: ["population_0"],
    };
  }

  const variationDimensionIndex = config.dimensions.findIndex(
    (d) => d.dimensionType === "experimentVariation",
  );
  if (
    variationDimensionIndex !== -1 &&
    population?.membership !== "sinceQualified"
  ) {
    throw new Error(VARIATION_DIMENSION_NEEDS_EXPERIMENT_POPULATION);
  }

  const factTableGroups = getFactTableGroups({
    config,
    factTableMap,
    metricMap,
    datasource,
    population,
    dialect,
  });

  // Get all series aliases
  const allSeriesData: SeriesData[] = [];
  const orderedMetricIds: string[] = [];
  factTableGroups.forEach((f) => {
    f.series.forEach((s) => {
      const data = getSeriesData(s, f, dialect);
      allSeriesData.push(data);
      // For ratio metrics, we only need to add the numerator since it's the same metric id
      if (s.role === "value") {
        orderedMetricIds[s.index] = s.metric.id;
      }
    });
  });

  const allSeriesAliases: string[] = allSeriesData.map((s) => s.alias);
  const aliasesWithDenominator: Set<string> = new Set(
    allSeriesData.filter((s) => s.rollupCountExpr).map((s) => s.alias),
  );

  // Only `.alias` is used from this for the final SELECT (below); each
  // group computes its own `.valueExpr` in `groupDimensions` instead.
  const allDimensions: DimensionData[] = [];
  config.dimensions.forEach((d, i) => {
    allDimensions.push({
      alias: `dimension${i}`,
      valueExpr: generateDimensionExpression(
        d,
        i,
        factTableGroups[0],
        dialect,
        dateRange,
      ),
    });
  });

  const ctes: CTE[] = [];

  const sinceQualifiedPopulation =
    population?.membership === "sinceQualified" ? population : null;
  if (sinceQualifiedPopulation) {
    const variationDimension = config.dimensions[variationDimensionIndex];
    const shownVariationIds =
      variationDimension?.dimensionType === "experimentVariation"
        ? (variationDimension.variationIds ?? null)
        : null;
    const shownVariationKeys =
      shownVariationIds === null
        ? null
        : sinceQualifiedPopulation.variations
            .filter((v) => shownVariationIds.includes(v.id))
            .map((v) => v.key);
    if (shownVariationKeys !== null && shownVariationKeys.length === 0) {
      throw new Error(VARIATION_DIMENSION_HAS_NO_VARIATIONS);
    }
    ctes.push(
      {
        name: POPULATION_EXPOSURES_CTE,
        sql: sinceQualifiedPopulation.exposuresSql,
      },
      {
        name: POPULATION_MEMBERS_CTE,
        sql:
          shownVariationKeys === null
            ? sinceQualifiedPopulation.membersSql
            : `SELECT m.* FROM (${sinceQualifiedPopulation.membersSql}) m
               WHERE m.${POPULATION_MEMBER_COLUMNS.variation} IN (${shownVariationKeys
                 .map((key) => `'${dialect.escapeStringLiteral(key)}'`)
                 .join(", ")})`,
      },
    );
  }

  const ctesToRollup: CTE[] = [];
  const cumulativeSeries: CumulativeSeries[] = [];

  factTableGroups.forEach((factTableGroup, i) => {
    // Recomputed against this group's own fact table — a ratio metric's
    // denominator can resolve a column differently, or not at all. A column
    // this group can't resolve throws: filtering or bucketing only some
    // groups' rows by it would split a ratio's numerator from its
    // denominator and silently produce wrong ratios. getAvailableDimensionColumns
    // keeps these out of the picker, so this only catches stale configs and
    // API callers.
    const groupDimensions: DimensionData[] = config.dimensions.map((d, di) => {
      if (
        (d.dimensionType === "dynamic" || d.dimensionType === "static") &&
        d.column !== null &&
        !factTableHasResolvableColumn(factTableGroup.factTable, d.column)
      ) {
        throw new Error(
          `Can't break down by "${d.column}": not every fact table in this exploration has that column`,
        );
      }
      return {
        alias: `dimension${di}`,
        valueExpr: generateDimensionExpression(
          d,
          di,
          factTableGroup,
          dialect,
          dateRange,
        ),
      };
    });
    const staticDimensionFilters = getStaticDimensionFilters(
      config.dimensions,
      factTableGroup.factTable,
      dialect,
    );

    // Add the raw fact table CTE
    const factTableCTE = generateFactTableCTE(
      factTableGroup,
      dialect,
      dateRange,
      staticDimensionFilters,
      sinceQualifiedPopulation
        ? {
            unit: sinceQualifiedPopulation.unit,
            phaseEndDate:
              hasPopulationSourceType(
                sinceQualifiedPopulation,
                "experimentExposure",
              ) && sinceQualifiedPopulation.phase.endDate
                ? new Date(sinceQualifiedPopulation.phase.endDate)
                : null,
            selectVariation: variationDimensionIndex !== -1,
          }
        : null,
    );
    ctes.push(factTableCTE);

    // If this is the first fact table and there are dynamic dimensions, add CTEs
    if (i === 0) {
      config.dimensions.forEach((dimension, dimensionIndex) => {
        if (dimension.dimensionType === "dynamic") {
          const dynamicDimensionCTE = generateDynamicDimensionCTE(
            factTableGroup,
            dimension,
            dimensionIndex,
            factTableCTE,
            dialect,
          );
          ctes.push(dynamicDimensionCTE);
        }
      });
    }

    // If there are percentile caps, add the percentile caps CTE
    const percentileCapsCTE = generatePercentileCapsCTE(
      factTableGroup,
      factTableCTE,
      dialect,
    );
    if (percentileCapsCTE) ctes.push(percentileCapsCTE);

    // Add the fact table rows CTE
    const factTableRowsCTE = generateFactTableRowsCTE(
      factTableGroup,
      factTableCTE,
      percentileCapsCTE,
      groupDimensions,
      dialect,
    );
    ctes.push(factTableRowsCTE);

    // Split series into unit/event groups
    const unitSeries: Record<string, SeriesData[]> = {};
    const eventSeries: SeriesData[] = [];
    const memberCountedAliases = new Set<string>();
    factTableGroup.series.forEach((s) => {
      const seriesData = getSeriesData(s, factTableGroup, dialect);
      const cumulativeKind = sinceQualifiedPopulation
        ? getCumulativeKind(s)
        : null;
      if (cumulativeKind === "sum") {
        cumulativeSeries.push({ kind: "sum", alias: seriesData.alias });
      } else if (cumulativeKind === "members" && seriesData.unit) {
        memberCountedAliases.add(seriesData.alias);
      }
      if (seriesData.unit) {
        if (!unitSeries[seriesData.unit]) {
          unitSeries[seriesData.unit] = [];
        }
        unitSeries[seriesData.unit].push(seriesData);
      } else {
        eventSeries.push(seriesData);
      }
    });

    // Add the unit aggregation CTEs
    Object.entries(unitSeries).forEach(([unit, seriesData]) => {
      const unitIndex = factTableGroup.units.indexOf(unit);
      if (unitIndex === -1) {
        throw new Error(`Unit ${unit} not found in fact table group`);
      }
      const unitAggregationCTE = generateUnitAggregationCTE(
        factTableGroup,
        factTableRowsCTE,
        groupDimensions,
        unitIndex,
        seriesData,
      );
      ctes.push(unitAggregationCTE);
      seriesData.forEach((sd) => {
        if (!memberCountedAliases.has(sd.alias)) return;
        cumulativeSeries.push({
          kind: "members",
          alias: sd.alias,
          unitCTE: unitAggregationCTE.name,
          unitColumn: unitAggregationCTE.unitColumn,
        });
      });

      // Unit rollup
      const unitRollupCTE = generateUnitAggregationRollupCTE(
        factTableGroup,
        unitAggregationCTE,
        groupDimensions,
        unitIndex,
        seriesData,
        allSeriesAliases,
        aliasesWithDenominator,
        dialect,
      );
      ctes.push(unitRollupCTE);
      ctesToRollup.push(unitRollupCTE);
    });

    // Event rollup
    if (eventSeries.length) {
      const eventRollupCTE = generateEventRollupCTE(
        factTableGroup,
        factTableRowsCTE,
        groupDimensions,
        eventSeries,
        allSeriesAliases,
        aliasesWithDenominator,
        dialect,
      );
      ctes.push(eventRollupCTE);
      ctesToRollup.push(eventRollupCTE);
    }
  });

  // Combine all rollup CTEs if there are multiple
  let finalSelectSource: CTE;
  let needsReaggregation = true;
  if (ctesToRollup.length > 1) {
    finalSelectSource = generateCombinedRollupCTE(ctesToRollup);
    ctes.push(finalSelectSource);
  } else {
    finalSelectSource = ctesToRollup[0];
    needsReaggregation = false;
  }

  let finalSelect = generateFinalSelect(
    finalSelectSource,
    allDimensions,
    allSeriesData,
    needsReaggregation,
  );
  if (sinceQualifiedPopulation) {
    const resultCTE: CTE = { name: "_result", sql: finalSelect };
    ctes.push(resultCTE);
    const populationColumns = generateSinceQualifiedPopulationColumns(
      config,
      resultCTE,
      dialect,
      dateRange,
      cumulativeSeries,
    );
    ctes.push(...populationColumns.ctes);
    finalSelect = populationColumns.finalSelect;
  }

  // Final select
  const sql = format(
    `
  WITH 
    ${ctes.map((c) => `${c.name} AS (\n${c.sql}\n)`).join(",\n  ")}
  ${finalSelect}
  `,
    dialect.formatDialect,
  );

  return {
    sql,
    orderedMetricIds,
  };
}

// A `sinceQualified` population preview: each member counts once, in the date
// bucket of its first qualifying event.
function generateNewMembersSQL(
  config: ExplorationConfig,
  population: SinceQualifiedPopulationQueryInput,
  dialect: SqlDialect,
): string {
  const dateDimensionIndex = config.dimensions.findIndex(
    (d) => d.dimensionType === "date",
  );
  // Daily across the whole phase, which can outrun getDateGranularity's limit.
  const bucket =
    dateDimensionIndex === -1
      ? null
      : dialect.dateTrunc(POPULATION_MEMBER_COLUMNS.enteredAt, "day");
  return format(
    `
  WITH
    ${POPULATION_EXPOSURES_CTE} AS (
${population.exposuresSql}
),
    ${POPULATION_MEMBERS_CTE} AS (
${population.membersSql}
)
  SELECT
    ${bucket ? `${bucket} AS dimension${dateDimensionIndex},` : ""}
    COUNT(*) AS ${getSeriesAliases(0).numerator}
  FROM ${POPULATION_MEMBERS_CTE}
  ${bucket ? `GROUP BY ${bucket}` : ""}
  `,
    dialect.formatDialect,
  );
}

// The member count is those first exposed by the end of the row's date bucket,
// so it doesn't shift as an experiment enrolls. Running totals cover the same
// span: a single bucket's value over a growing count would fall regardless.
function generateSinceQualifiedPopulationColumns(
  config: ExplorationConfig,
  resultCTE: CTE,
  dialect: SqlDialect,
  dateRange: DateRange,
  cumulativeSeries: CumulativeSeries[],
): { ctes: CTE[]; finalSelect: string } {
  const countColumn = getValueColumn(POPULATION_COUNT_ALIAS);
  const enteredAt = POPULATION_MEMBER_COLUMNS.enteredAt;
  const dateDimensionIndex = config.dimensions.findIndex(
    (d) => d.dimensionType === "date",
  );
  const dateDimension = config.dimensions[dateDimensionIndex];
  // Each variation's members are counted apart, so a share of the population
  // is a share of that variation.
  const variationDimensionIndex = config.dimensions.findIndex(
    (d) => d.dimensionType === "experimentVariation",
  );
  const variationAlias =
    variationDimensionIndex === -1
      ? null
      : `dimension${variationDimensionIndex}`;
  const memberVariation = POPULATION_MEMBER_COLUMNS.variation;

  if (!dateDimension || dateDimension.dimensionType !== "date") {
    const countCTE: CTE = {
      name: "_population_count",
      sql: `
    SELECT ${variationAlias ? `${memberVariation} AS variation, ` : ""}COUNT(*) AS members
    FROM ${POPULATION_MEMBERS_CTE}
    WHERE ${enteredAt} <= ${dialect.toTimestamp(dateRange.endDate)}
    ${variationAlias ? `GROUP BY ${memberVariation}` : ""}
  `,
    };
    return {
      ctes: [countCTE],
      finalSelect: `
  SELECT r.*, ${dialect.castToFloat(variationAlias ? "COALESCE(c.members, 0)" : "c.members")} AS ${countColumn}
  FROM ${resultCTE.name} r
  ${
    variationAlias
      ? `LEFT JOIN ${countCTE.name} c ON (c.variation = r.${variationAlias})`
      : `CROSS JOIN ${countCTE.name} c`
  }`,
    };
  }

  const bucketAlias = `dimension${dateDimensionIndex}`;
  const bucketExpr = dialect.dateTrunc(
    enteredAt,
    getDateGranularity(dateDimension.dateGranularity, dateRange),
  );

  // One union with a column per total, so the result is read once however many
  // totals there are: some warehouses run a CTE again for each reference to it.
  const memberCount = "members";
  const totals: { increment: string; column: string }[] = [
    { increment: memberCount, column: countColumn },
    ...cumulativeSeries.map((series) => ({
      increment: `${series.alias}_increment`,
      column: `${series.alias}_population_numerator`,
    })),
  ];
  const sumSeries = new Map(
    cumulativeSeries
      .filter((series) => series.kind === "sum")
      .map((series) => [`${series.alias}_increment`, series]),
  );
  // Buckets are cast because the result's and the members' can differ in type:
  // on BigQuery one is a TIMESTAMP and the other a DATETIME.
  const branch = (
    bucket: string,
    variation: string | null,
    increments: Record<string, string>,
    from: string,
  ) => `
      SELECT ${dialect.castUserDateCol(bucket)} AS bucket, ${
        variation ? `${variation} AS variation, ` : ""
      }${totals
        .map(
          ({ increment }) => `${increments[increment] ?? "0"} AS ${increment}`,
        )
        .join(", ")}
      ${from}`;

  const branches = [
    // Every bucket of the result, so one with nothing new still carries the
    // totals forward.
    branch(
      bucketAlias,
      variationAlias,
      Object.fromEntries(
        [...sumSeries].map(([increment, series]) => [
          increment,
          `COALESCE(${getValueColumn(series.alias)}, 0)`,
        ]),
      ),
      `FROM ${resultCTE.name}`,
    ),
    // Includes buckets before the result's first, whose members still count.
    branch(
      bucketExpr,
      variationAlias && memberVariation,
      { [memberCount]: "COUNT(*)" },
      `FROM ${POPULATION_MEMBERS_CTE}
      WHERE ${enteredAt} <= ${dialect.toTimestamp(dateRange.endDate)}
      GROUP BY ${bucketExpr}${variationAlias ? `, ${memberVariation}` : ""}`,
    ),
    ...cumulativeSeries
      .filter((series) => series.kind === "members")
      .map((series) =>
        branch(
          "f.bucket",
          variationAlias && "f.variation",
          { [`${series.alias}_increment`]: "COUNT(*)" },
          `FROM (
        SELECT ${series.unitColumn}, ${
          variationAlias ? `${variationAlias} AS variation, ` : ""
        }MIN(${bucketAlias}) AS bucket
        FROM ${series.unitCTE}
        WHERE ${series.alias} IS NOT NULL
        GROUP BY ${series.unitColumn}${variationAlias ? `, ${variationAlias}` : ""}
      ) f
      GROUP BY f.bucket${variationAlias ? ", f.variation" : ""}`,
        ),
      ),
  ];

  const incrementsCTE: CTE = {
    name: "_population_increments",
    sql: `
    SELECT bucket, ${variationAlias ? "variation, " : ""}${totals
      .map(({ increment }) => `SUM(${increment}) AS ${increment}`)
      .join(", ")}
    FROM (${branches.join("\n      UNION ALL")}
    ) i
    GROUP BY bucket${variationAlias ? ", variation" : ""}
  `,
  };
  const totalsCTE: CTE = {
    name: "_population_totals",
    sql: `
    SELECT bucket, ${variationAlias ? "variation, " : ""}${totals
      .map(
        ({ increment }) =>
          `SUM(${increment}) OVER (${
            variationAlias ? "PARTITION BY variation " : ""
          }ORDER BY bucket ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS ${increment}`,
      )
      .join(", ")}
    FROM ${incrementsCTE.name}
  `,
  };

  return {
    ctes: [incrementsCTE, totalsCTE],
    finalSelect: `
  SELECT r.*, ${totals
    .map(
      ({ increment, column }) =>
        `${dialect.castToFloat(`COALESCE(c.${increment}, 0)`)} AS ${column}`,
    )
    .join(", ")}
  FROM ${resultCTE.name} r
  LEFT JOIN ${totalsCTE.name} c ON (c.bucket = ${dialect.castUserDateCol(`r.${bucketAlias}`)}${
    variationAlias ? ` AND c.variation = r.${variationAlias}` : ""
  })`,
  };
}

/**
 * SQL listing a Population's members: one row per unit id, in a `unit_id`
 * column. Aggregates one population-count series over the population's fact
 * table with empty dimensions, so the aggregate filter covers the whole date
 * range rather than each date bucket. Units with a NULL id are omitted, since
 * they can't be targeted. Fact table template variables must already be
 * compiled into `factTableMap`. Returns at most `limit` rows.
 */
export function generateFactTableMembersSQL(
  population: FactTableStepForUnit,
  factTableMap: FactTableMap,
  dialect: SqlDialect,
  dateRange: DateRange,
  limit: number,
): string {
  const factTable = factTableMap.get(population.source.factTableId);
  if (!factTable) {
    throw new Error(`Fact table ${population.source.factTableId} not found`);
  }
  const series = createPopulationCountSeries(population);
  const group: FactTableGroup = {
    index: 0,
    factTable: toMinimalFactTable(factTable),
    series: [series],
    units: [population.unit],
  };
  const seriesData = getSeriesData(series, group, dialect);
  const factTableCTE = generateFactTableCTE(group, dialect, dateRange, []);
  const rowsCTE = generateFactTableRowsCTE(
    group,
    factTableCTE,
    null,
    [],
    dialect,
  );
  const unitCTE = generateUnitAggregationCTE(group, rowsCTE, [], 0, [
    seriesData,
  ]);

  const membersCTE = {
    name: "_members",
    // As text, so drivers that return integers as JS numbers can't round ids
    // above 2^53.
    sql: `SELECT ${dialect.castToString(unitCTE.unitColumn)} AS unit_id
  FROM ${unitCTE.name}
  WHERE ${seriesData.alias} IS NOT NULL AND ${unitCTE.unitColumn} IS NOT NULL`,
  };

  return format(
    `
  WITH
    ${[factTableCTE, rowsCTE, unitCTE, membersCTE].map((c) => `${c.name} AS (\n${c.sql}\n)`).join(",\n  ")}
  ${dialect.selectStarLimit(membersCTE.name, limit)}
  `,
    dialect.formatDialect,
  );
}

export function generateSinceQualifiedMembersSQL(
  population: SinceQualifiedPopulationQueryInput,
  dialect: SqlDialect,
  dateRange: DateRange,
  limit: number,
): string {
  const enteredAt = POPULATION_MEMBER_COLUMNS.enteredAt;
  const membersCTE = {
    name: "_members",
    // As text, so drivers that return integers as JS numbers can't round ids
    // above 2^53.
    sql: `SELECT ${dialect.castToString(POPULATION_MEMBER_COLUMNS.unit)} AS unit_id
  FROM ${POPULATION_MEMBERS_CTE}
  WHERE ${enteredAt} >= ${dialect.toTimestamp(dateRange.startDate)}
    AND ${enteredAt} <= ${dialect.toTimestamp(dateRange.endDate)}`,
  };
  const ctes = [
    { name: POPULATION_EXPOSURES_CTE, sql: population.exposuresSql },
    { name: POPULATION_MEMBERS_CTE, sql: population.membersSql },
    membersCTE,
  ];
  return format(
    `
  WITH
    ${ctes.map((c) => `${c.name} AS (\n${c.sql}\n)`).join(",\n  ")}
  ${dialect.selectStarLimit(membersCTE.name, limit)}
  `,
    dialect.formatDialect,
  );
}

function generateProductAnalyticsRawTableSQL(
  config: ExplorationConfig,
  dialect: SqlDialect,
): string {
  if (config.dataset.type !== "sql") {
    throw new Error("Raw tables require a SQL dataset");
  }

  const dateRange = calculateProductAnalyticsDateRange(config.dateRange);
  const timestampColumn = hasTimestampColumn(config.dataset.timestampColumn)
    ? quoteColumnIdentifier(config.dataset.timestampColumn, dialect)
    : null;
  const whereClause = timestampColumn
    ? `WHERE ${timestampColumn} >= ${dialect.toTimestamp(dateRange.startDate)} AND ${timestampColumn} <= ${dialect.toTimestamp(dateRange.endDate)}`
    : "";

  return format(
    dialect.selectStarLimit(
      `(\n${stripTrailingSemicolon(config.dataset.sql, getSqlStringRules(dialect))}\n) t`,
      SQL_ROW_LIMIT + 1,
      whereClause,
    ),
    dialect.formatDialect,
  );
}

function parseStringValue(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number") return value.toString();
  if (value instanceof Date) return value.toISOString();
  return null;
}
function parseNumberValue(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = parseFloat(value);
    return isNaN(parsed) ? null : parsed;
  }
  return null;
}

// The Population's member count for a row, or null when the request has no
// Population.
function getPopulationCount(
  config: ExplorationConfig,
  row: Record<string, unknown>,
): number | null {
  if (config.dataset.type !== "metric" || !config.dataset.population) {
    return null;
  }
  return parseNumberValue(row[getValueColumn(POPULATION_COUNT_ALIAS)]) ?? 0;
}

export function transformProductAnalyticsRowsToResult(
  config: ExplorationConfig,
  rows: Record<string, unknown>[],
  orderedMetricIds: string[],
): ProductAnalyticsResult {
  // Funnels emit `step{N}_*` columns instead of series columns and carry
  // results in `row.steps` instead of `row.values`. Delegate to the
  // funnel-specific parser.
  if (config.dataset.type === "funnel") {
    return transformFunnelRowsToResult(config, rows);
  }
  if (config.dataset.type === "journey") {
    return transformJourneyRowsToResult(config, rows);
  }

  // Raw rows should look like this:
  // { dimension0: "value0", m0: 1, m0_denominator: 1 }

  const result: ProductAnalyticsResult = {
    rows: [],
  };

  for (const row of rows) {
    const populationCount = getPopulationCount(config, row);
    const resultRow: ProductAnalyticsResultRow = {
      dimensions: [],
      values: [],
      ...(populationCount === null ? {} : { populationCount }),
    };
    result.rows.push(resultRow);

    config.dimensions.forEach((d, i) => {
      const alias = `dimension${i}`;
      resultRow.dimensions.push(parseStringValue(row[alias]));
    });
    orderedMetricIds.forEach((metricId, index) => {
      const aliases = getSeriesAliases(index);
      resultRow.values?.push({
        metricId,
        numerator: parseNumberValue(row[aliases.numerator]),
        denominator: parseNumberValue(row[aliases.denominator]),
        ...(aliases.populationNumerator in row
          ? {
              populationNumerator: parseNumberValue(
                row[aliases.populationNumerator],
              ),
            }
          : {}),
      });
    });
  }

  return result;
}
