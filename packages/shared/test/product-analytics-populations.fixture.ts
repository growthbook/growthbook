import { DatabaseSync } from "node:sqlite";
import { omit } from "lodash";
import {
  generateProductAnalyticsSQL,
  transformProductAnalyticsRowsToResult,
  parseMetricExplorationPopulation,
} from "shared/enterprise";
import { createLikeStringMatchFn } from "shared/sql";
import {
  ExplorationDateRange,
  MetricExplorationConfig,
  ProductAnalyticsDimension,
  PerBucketPopulationQueryInput,
} from "shared/validators";
import {
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import { SqlDialect } from "shared/types/sql";

/*
 * One small event log drives every result in the population tests, so each expected number can
 * be checked by hand. It mirrors the manual-testing table pa_pop_test.events.
 *
 *   Alice  9/1 two mobile purchases ($6 + $6)        9/2 mobile login ($0)
 *   Bob    9/1 mobile login ($0)                     9/2 mobile login, mobile purchase ($5)
 *   Carol  9/1 desktop login ($0)
 *   Dylan  9/1 six desktop purchases ($1..$6)
 *   (none) 9/1 mobile purchase ($99) with a NULL user_id, which counts as one
 *          unit, with or without a population
 *   Erin                                             9/2 mobile purchase ($20)
 *   Gina                                             9/2 mobile login ($15)
 *   Frank                                                                    9/3 mobile login ($0)
 */
const EVENTS: [string | null, string, number, string, string][] = [
  ["Bob", "2026-09-01 09:00:00", 0, "mobile", "Login"],
  ["Carol", "2026-09-01 09:30:00", 0, "desktop", "Login"],
  ["Alice", "2026-09-01 10:00:00", 6, "mobile", "Purchase"],
  ["Alice", "2026-09-01 11:00:00", 6, "mobile", "Purchase"],
  ["Dylan", "2026-09-01 12:00:00", 1, "desktop", "Purchase"],
  ["Dylan", "2026-09-01 12:10:00", 2, "desktop", "Purchase"],
  ["Dylan", "2026-09-01 12:20:00", 3, "desktop", "Purchase"],
  ["Dylan", "2026-09-01 12:30:00", 4, "desktop", "Purchase"],
  ["Dylan", "2026-09-01 12:40:00", 5, "desktop", "Purchase"],
  ["Dylan", "2026-09-01 12:50:00", 6, "desktop", "Purchase"],
  [null, "2026-09-01 13:00:00", 99, "mobile", "Purchase"],
  ["Bob", "2026-09-02 09:00:00", 0, "mobile", "Login"],
  ["Bob", "2026-09-02 09:05:00", 5, "mobile", "Purchase"],
  ["Alice", "2026-09-02 10:00:00", 0, "mobile", "Login"],
  ["Erin", "2026-09-02 15:00:00", 20, "mobile", "Purchase"],
  ["Gina", "2026-09-02 16:00:00", 15, "mobile", "Login"],
  ["Frank", "2026-09-03 08:00:00", 0, "mobile", "Login"],
];

export const table = {
  id: "events",
  datasource: "ds",
  sql: "SELECT * FROM events",
  userIdTypes: ["user_id"],
  filters: [],
  columns: [
    { column: "revenue", datatype: "number" },
    { column: "device_type", datatype: "string" },
    { column: "event_name", datatype: "string" },
    { column: "timestamp", datatype: "date" },
    { column: "user_id", datatype: "string" },
  ],
} as FactTableInterface;

const eventIs = (name: string) => [
  { column: "event_name", operator: "=" as const, values: [name] },
];
const proportion = (
  id: string,
  name: string,
  rowFilters = eventIs("Purchase"),
  extra: Partial<FactMetricInterface["numerator"]> = {},
) =>
  ({
    id,
    datasource: "ds",
    name,
    metricType: "proportion",
    numerator: {
      factTableId: "events",
      column: "$$distinctUsers",
      rowFilters,
      ...extra,
    },
    denominator: null,
    cappingSettings: { type: "", value: 0 },
    quantileSettings: null,
  }) as FactMetricInterface;
const mean = (
  id: string,
  name: string,
  column: string,
  aggregation: "sum" | "count distinct",
) =>
  ({
    ...proportion(id, name),
    metricType: "mean",
    numerator: {
      factTableId: "events",
      column,
      aggregation,
      rowFilters: eventIs("Purchase"),
    },
  }) as FactMetricInterface;

export const purchasers = proportion("purchasers", "Purchasers");
export const loggedIn = proportion("logged_in", "Logged in", eventIs("Login"));
export const repeatPurchasers = proportion(
  "repeat_purchasers",
  "Repeat purchasers",
  eventIs("Purchase"),
  { aggregateFilter: ">=2", aggregateFilterColumn: "$$count" },
);
export const revenue = mean("revenue", "Revenue", "revenue", "sum");
export const purchaseDevices = mean(
  "purchase_devices",
  "Purchase devices",
  "device_type",
  "count distinct",
);
export const revenuePerPurchase = {
  ...revenue,
  id: "revenue_per_purchase",
  name: "Revenue per purchase",
  metricType: "ratio",
  denominator: {
    factTableId: "events",
    column: "$$count",
    aggregation: "sum",
    rowFilters: eventIs("Purchase"),
  },
} as FactMetricInterface;
export const ALL_METRICS = [
  purchasers,
  loggedIn,
  repeatPurchasers,
  revenue,
  purchaseDevices,
  revenuePerPurchase,
];

export const mobileUsers = (
  extra: Partial<PerBucketPopulationQueryInput> = {},
): PerBucketPopulationQueryInput => ({
  source: { type: "factTable", factTableId: "events" },
  rowFilters: [{ column: "device_type", operator: "=", values: ["mobile"] }],
  membership: "perBucket",
  unit: "user_id",
  ...extra,
});
export const mobileRevenueOver10 = mobileUsers({
  aggregateFilter: ">10",
  aggregateFilterColumn: "revenue",
});

export const DAILY: ProductAnalyticsDimension[] = [
  { dimensionType: "date", column: null, dateGranularity: "day" },
];
const SEPT_1_TO_3: ExplorationDateRange = {
  predefined: "customDateRange",
  startDate: "2026-09-01",
  endDate: "2026-09-03",
};

// Configs only reference a saved Population by id. Each test's resolved
// definition is kept here, as the server would load it.
const resolvedPopulations = new WeakMap<
  MetricExplorationConfig,
  PerBucketPopulationQueryInput
>();
export const POPULATION_ID = "pop_mobile";

export function explore({
  metrics,
  population,
  overall = false,
  dimensions = overall ? [] : DAILY,
  dateRange = SEPT_1_TO_3,
  unit = "user_id",
}: {
  metrics: FactMetricInterface[];
  population?: PerBucketPopulationQueryInput;
  overall?: boolean;
  dimensions?: ProductAnalyticsDimension[];
  dateRange?: ExplorationDateRange;
  unit?: string | null;
}): MetricExplorationConfig {
  const config: MetricExplorationConfig = {
    type: "metric",
    datasource: "ds",
    chartType: overall ? "bigNumber" : "line",
    showAs: "total",
    dateRange,
    dimensions,
    dataset: {
      type: "metric",
      values: metrics.map((m) => ({
        type: "metric",
        metricId: m.id,
        name: m.name,
        unit,
        denominatorUnit: m.metricType === "ratio" ? unit : null,
        rowFilters: [],
      })),
      ...(population
        ? { population: { populationId: POPULATION_ID, unit: population.unit } }
        : {}),
    },
  };
  if (population) resolvedPopulations.set(config, population);
  return config;
}

// The saved Population a resolved definition came from.
export function savedPopulationFor(population: PerBucketPopulationQueryInput) {
  return {
    id: POPULATION_ID,
    datasource: "ds",
    userIdTypes: [population.unit],
    steps: [omit(population, ["unit", "membership"])],
  };
}

export const dialect: SqlDialect = {
  escapeStringLiteral: (v) => v.replace(/'/g, "''"),
  stringMatch: createLikeStringMatchFn({
    escapeStringLiteral: (v) => v,
    emitEscapeClause: false,
  }),
  jsonExtract: (col) => col,
  evalBoolean: (col, value) => `${col} = ${value ? 1 : 0}`,
  dateTrunc: (col, granularity) =>
    granularity === "month" ? `strftime('%Y-%m-01', ${col})` : `date(${col})`,
  castUserDateCol: (col) => col,
  concatStrings: (parts) => parts.join(" || "),
  percentileApprox: () => {
    throw new Error("Not supported");
  },
  hllReaggregate: () => {
    throw new Error("Not supported");
  },
  hllCardinality: () => {
    throw new Error("Not supported");
  },
  quantileSketchMergePartial: () => {
    throw new Error("Not supported");
  },
  quantileSketchExtractPoint: () => {
    throw new Error("Not supported");
  },
  toTimestamp: (d) => `'${d.toISOString().slice(0, 19).replace("T", " ")}'`,
  formatDialect: "sqlite",
  castToFloat: (col) => `CAST(${col} AS REAL)`,
  castToString: (col) => `CAST(${col} AS TEXT)`,
  selectStarLimit: (from, limit, additionalClauses = "") =>
    `SELECT * FROM ${from} ${additionalClauses} LIMIT ${limit}`,
};

export function violations(
  config: MetricExplorationConfig,
  metrics: FactMetricInterface[] = ALL_METRICS,
) {
  const { population, values } = config.dataset;
  const resolved = resolvedPopulations.get(config);
  if (!population || !resolved) throw new Error("Expected a population");
  const parsed = parseMetricExplorationPopulation({
    population,
    savedPopulation: savedPopulationFor(resolved),
    values,
    dimensions: config.dimensions,
    datasource: { id: config.datasource, settings: {} },
    metricMap: new Map(metrics.map((m) => [m.id, m])),
    factTableMap: new Map([[table.id, table]]),
  });
  return parsed.ok ? "" : parsed.violations.join(" ");
}

export function generate(
  config: MetricExplorationConfig,
  sqlDialect: SqlDialect = dialect,
) {
  return generateProductAnalyticsSQL(
    config,
    new Map([[table.id, table]]),
    new Map(ALL_METRICS.map((m) => [m.id, m])),
    sqlDialect,
    {},
    resolvedPopulations.get(config) ?? null,
  );
}

// Per bucket: each metric's [numerator, denominator], plus the population count
// when the request has a population.
export type Results = Record<
  string,
  { populationCount?: number; values: (number | null)[][] }
>;

export function openEventsDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE events(user_id TEXT, timestamp TEXT, revenue REAL, device_type TEXT, event_name TEXT)",
  );
  const insert = db.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?)");
  EVENTS.forEach((event) => insert.run(...event));
  return db;
}

export function run(config: MetricExplorationConfig): Results {
  const db = openEventsDb();
  try {
    const { sql, orderedMetricIds } = generate(config);
    const { rows } = transformProductAnalyticsRowsToResult(
      config,
      db.prepare(sql).all(),
      orderedMetricIds,
    );
    return Object.fromEntries(
      rows.map((row) => [
        row.dimensions[0] ?? "overall",
        {
          ...("populationCount" in row
            ? { populationCount: row.populationCount }
            : {}),
          values: (row.values ?? []).map((v) => [v.numerator, v.denominator]),
        },
      ]),
    );
  } finally {
    db.close();
  }
}
