import { omit, pick } from "lodash";
import { z } from "zod";
import { MAX_FUNNEL_STEPS } from "shared/funnels";
import { MAX_POPULATION_STEPS } from "shared/populations";
import { apiBaseSchema } from "./base-model";
import { queryPointerValidator } from "./queries";
import {
  rowFilterValidator,
  funnelStepValidator,
  factMetricValidator,
} from "./fact-table";
import {
  experimentExposurePopulationStepValidator,
  populationStepValidator,
  type ExperimentExposurePopulationStep,
  type PopulationStep,
} from "./population";

import { componentSchema, namedSchema } from "./openapi-helpers";

const baseValueValidator = z.object({
  name: z.string(),
  rowFilters: z.array(rowFilterValidator),
});

// Metrics
// Product Analytics can't explore compound metrics, so drafts never carry them.
export const draftExplorationMetricValidator = factMetricValidator.omit({
  id: true,
  organization: true,
  dateCreated: true,
  dateUpdated: true,
  compoundSettings: true,
});

const explorationPopulationUnit = z
  .string()
  .describe(
    "Identifier type that defines population membership. Every metric's unit must match it, and the population must support it.",
  );
export const savedExplorationPopulationValidator = z.strictObject({
  populationId: z.string().describe("ID of the saved Population"),
  unit: explorationPopulationUnit,
});
// Defined on the exploration itself rather than saved as a Population.
export const adHocExplorationPopulationValidator = z.strictObject({
  steps: z
    .array(experimentExposurePopulationStepValidator)
    .min(1)
    .max(MAX_POPULATION_STEPS)
    .describe(
      "An ad-hoc population definition. Currently limited to one experiment exposure step.",
    ),
  unit: explorationPopulationUnit,
});
export const explorationPopulationValidator = componentSchema(
  "ExplorationPopulation",
  z.union([
    savedExplorationPopulationValidator,
    adHocExplorationPopulationValidator,
  ]),
);
export type ExplorationPopulation = z.infer<
  typeof explorationPopulationValidator
>;
export type SavedExplorationPopulation = z.infer<
  typeof savedExplorationPopulationValidator
>;
export type AdHocExplorationPopulation = z.infer<
  typeof adHocExplorationPopulationValidator
>;
export function isSavedExplorationPopulation(
  population: ExplorationPopulation,
): population is SavedExplorationPopulation {
  return "populationId" in population;
}

// A population step counted by the exploration's identifier type. Built on the
// server at run time; never stored on a config.
export type ResolvedFactTablePopulation = PopulationStep & {
  unit: string;
};
export type ResolvedExperimentExposurePopulation =
  ExperimentExposurePopulationStep & {
    unit: string;
    /** The experiment assignment query, compiled for the phase's dates. */
    exposuresSql: string;
    /**
     * One row per member, read from the exposures. Its columns are
     * `POPULATION_MEMBER_COLUMNS`.
     */
    membersSql: string;
    /** Everything `membersSql` was built from, for the results cache key. */
    cacheKey: object;
    /** The phase members were exposed in. Events after it ends aren't counted. */
    phase: ExplorationPopulationPhase;
    /** The variations members can be in, in the experiment's order. */
    variations: { id: string; key: string; name: string }[];
  };
export type ResolvedExplorationPopulation =
  | ResolvedFactTablePopulation
  | ResolvedExperimentExposurePopulation;
export function isFactTablePopulation(
  population: ResolvedExplorationPopulation | null,
): population is ResolvedFactTablePopulation {
  return population !== null && population.source.type === "factTable";
}
export function isExperimentExposurePopulation(
  population: ResolvedExplorationPopulation | null,
): population is ResolvedExperimentExposurePopulation {
  return population !== null && population.source.type === "experimentExposure";
}

export const showAsValidator = z.enum([
  "total",
  "per_unit",
  "percent_of_population",
  "per_population_member",
]);
export type ShowAs = z.infer<typeof showAsValidator>;

const metricValueValidator = baseValueValidator.extend({
  type: z.literal("metric"),
  metricId: z.string(),
  unit: z.string().nullable(),
  denominatorUnit: z.string().nullable(),
  // Render-only, so it is excluded from query cache keys.
  showAs: showAsValidator
    .optional()
    .describe(
      "How a metric renders: `total` sums the numerator, `per_unit` divides it by the unit count (mean metrics without a population only), `percent_of_population` divides it by the population's member count as a percentage (proportion metrics with a population only), and `per_population_member` divides it by the population's member count (mean metrics with a population only). On a mean metric, `per_unit` and `per_population_member` are read as each other when a population is or isn't set. Ignored for other metric types. Omit to use the default (`percent_of_population` for proportion metrics and `per_population_member` for mean metrics with a population, otherwise `per_unit` for mean metrics with `max` and `count distinct` aggregations, otherwise `total`).",
    ),
});
// Internal only (metric editor live preview): an unsaved metric definition to
// run in place of a saved one. Kept out of the public validators so the REST
// API, OpenAPI spec, and AI agent never accept or document user-authored drafts.
const internalMetricValueValidator = metricValueValidator.extend({
  // Stripped, not strict: a stale page may still send a retired field.
  draftMetric: draftExplorationMetricValidator.strip().optional(),
});
export type MetricValue = z.infer<typeof internalMetricValueValidator>;

export type DatasetType =
  | "metric"
  | "fact_table"
  | "data_source"
  | "funnel"
  | "journey"
  | "population"
  | "sql";

const metricDatasetValidator = z
  .object({
    type: z.literal("metric"),
    values: z.array(metricValueValidator),
    population: explorationPopulationValidator
      .optional()
      .describe(
        "**Beta** — this field is new and may change in backwards-incompatible ways. A saved Population, or an ad-hoc population definition, applied to every metric in the request. Only proportion and mean metrics are supported, the metrics of a saved Population that reads a Fact Table must be on that Fact Table, and mean metrics can't use percentile capping; the request is rejected if any metric is incompatible.",
      ),
  })
  .strict();
const internalMetricDatasetValidator = metricDatasetValidator.extend({
  values: z.array(internalMetricValueValidator),
});

// Fact Tables
const valueType = ["unit_count", "count", "sum"] as const;

const factTableValueValidator = baseValueValidator.extend({
  type: z.literal("fact_table"),
  valueType: z.enum(valueType),
  valueColumn: z.string().nullable(),
  unit: z.string().nullable(),
});
export type FactTableValue = z.infer<typeof factTableValueValidator>;

const factTableDatasetValidator = z
  .object({
    type: z.literal("fact_table"),
    factTableId: z.string().nullable(),
    values: z.array(factTableValueValidator),
  })
  .strict();

// Database
const dataSourceValueValidator = baseValueValidator.extend({
  type: z.literal("data_source"),
  valueType: z.enum(valueType),
  valueColumn: z.string().nullable(),
  unit: z.string().nullable(),
});
export type DataSourceValue = z.infer<typeof dataSourceValueValidator>;

const dataSourceDatasetValidator = z
  .object({
    type: z.literal("data_source"),
    table: z.string(),
    path: z.string(),
    timestampColumn: z.string(),
    columnTypes: z.record(
      z.string(),
      z.enum(["string", "number", "date", "boolean", "other"]),
    ),
    values: z.array(dataSourceValueValidator),
  })
  .strict();

// SQL
const sqlValueValidator = baseValueValidator.extend({
  type: z.literal("sql"),
  valueType: z.enum(valueType),
  valueColumn: z.string().nullable(),
  unit: z.string().nullable(),
});
export type SqlValue = z.infer<typeof sqlValueValidator>;

const columnType = ["string", "number", "date", "boolean", "other"] as const;

const sqlDatasetColumnTypeValidator = z.record(z.string(), z.enum(columnType));

const sqlDatasetValidator = z
  .object({
    type: z.literal("sql"),
    sql: z.string(),
    timestampColumn: z.preprocess(
      (value) => (value === "" ? null : value),
      z.string().nullable(),
    ),
    columnTypes: sqlDatasetColumnTypeValidator,
    values: z.array(sqlValueValidator),
    hiddenColumns: z.array(z.string()).optional(),
  })
  .strict();
// Funnels
/** Y-axis scaling for the funnel bar chart.
 *  - `count`: raw user counts per step.
 *  - `percent`: each series is normalized so step 1 is 100%, surfacing
 *    cross-dimension conversion rates directly.
 *  Optional for backward compatibility; read sites default to "percent". */
export const funnelYAxisScaleValidator = z.enum(["count", "percent"]);
export type FunnelYAxisScale = z.infer<typeof funnelYAxisScaleValidator>;

const funnelDatasetValidator = z
  .object({
    type: z.literal("funnel"),
    // The user identifier type to count. Must exist on every step's fact
    // table. Nullable so a default-state config can exist before the user
    // has picked anything.
    unit: z.string().nullable(),
    steps: z.array(funnelStepValidator).max(MAX_FUNNEL_STEPS),
    // Seconds of out-of-order tolerance applied between adjacent steps.
    // Defaults to 0 (strict chronological ordering).
    concurrencyWindowSeconds: z.number().int().min(0).optional(),
    yAxisScale: funnelYAxisScaleValidator.optional(),
  })
  .strict();
export type FunnelDataset = z.infer<typeof funnelDatasetValidator>;

export const journeyDirectionValidator = z.enum(["forward", "backward"]);
export type JourneyDirection = z.infer<typeof journeyDirectionValidator>;

/** One committed step of the drilled path. */
export const journeyPathStepValidator = z
  .object({ value: z.string() })
  .strict();
export type JourneyPathStep = z.infer<typeof journeyPathStepValidator>;

/** Column height scaling for the journey Sankey.
 *  - `relative`: each step fills the chart height; bars are shares of that step.
 *  - `absolute`: one scale for the whole journey, so later steps shrink as users exit. */
export const journeyHeightScaleValidator = z.enum(["relative", "absolute"]);
export type JourneyHeightScale = z.infer<typeof journeyHeightScaleValidator>;

export const MAX_JOURNEY_STEP_COLUMNS = 3;
export const MAX_JOURNEY_STEP_GROUPS = 25;
export const MAX_JOURNEY_PATH_LENGTH = 15;
/** Frontier levels fetched per query. One is drawn; the rest are lookahead
 *  that lets a drill-down redraw from the cached result with no round trip. */
export const MAX_JOURNEY_LOOKAHEAD_DEPTH = 4;
export const MIN_JOURNEY_OPTIONS_PER_STEP = 2;
export const MAX_JOURNEY_OPTIONS_PER_STEP = 50;
export const DEFAULT_JOURNEY_OPTIONS_PER_STEP = 5;

/** First match wins. The pattern is also the emitted label (`/article/*`), so
 *  anchor / path / exclusions compare by exact string equality with no second field. */
export const journeyStepGroupValidator = z
  .object({
    column: z.string(),
    pattern: z.string(),
  })
  .strict();
export type JourneyStepGroup = z.infer<typeof journeyStepGroupValidator>;

const journeyDatasetValidator = z
  .object({
    type: z.literal("journey"),
    factTableId: z.string().nullable(),
    unit: z.string().nullable(),
    stepColumns: z.array(z.string()).max(MAX_JOURNEY_STEP_COLUMNS),
    stepGroups: z
      .array(journeyStepGroupValidator)
      .max(MAX_JOURNEY_STEP_GROUPS)
      .optional(),
    anchorStepValues: z.array(z.string()).nullable(),
    direction: journeyDirectionValidator,
    rowFilters: z.array(rowFilterValidator),
    path: z.array(journeyPathStepValidator).max(MAX_JOURNEY_PATH_LENGTH),
    // Frontier levels to fetch. The chart draws one; the rest are lookahead.
    lookaheadDepth: z.number().int().min(1).max(MAX_JOURNEY_LOOKAHEAD_DEPTH),
    // Per frontier level from the anchor; missing entries default to
    // DEFAULT_JOURNEY_OPTIONS_PER_STEP. A bare number is accepted so older
    // URL-encoded configs still parse.
    optionsPerStep: z.preprocess(
      (v) => (typeof v === "number" ? [v] : v),
      z.array(
        z
          .number()
          .int()
          .min(MIN_JOURNEY_OPTIONS_PER_STEP)
          .max(MAX_JOURNEY_OPTIONS_PER_STEP),
      ),
    ),
    // Optional for backward compatibility; read sites default to "relative".
    heightScale: journeyHeightScaleValidator.optional(),
  })
  .strict();
export type JourneyDataset = z.infer<typeof journeyDatasetValidator>;

// Populations: one single-step population definition per value.
const populationValueValidator = populationStepValidator.extend({
  name: z.string(),
  type: z.literal("population"),
  unit: z.string().nullable(),
});
export type PopulationValue = z.infer<typeof populationValueValidator>;

// Internal only until the Explorer supports populations.
const populationDatasetValidator = z
  .object({
    type: z.literal("population"),
    values: z.array(populationValueValidator),
  })
  .strict();
export type PopulationDataset = z.infer<typeof populationDatasetValidator>;

/**
 * The literal values a discriminated union accepts, as an error message.
 * Zod reports an unrecognized discriminator as "Invalid input" and names no
 * alternative, which leaves an API caller — or an agent — guessing at a closed
 * set. Derived from the options so it cannot drift when a branch is added.
 */
function mustBeOneOf(
  options: readonly { shape: Record<string, unknown> }[],
  key: string,
): string {
  const values = options.map((option) => {
    const field = option.shape[key];
    return field && typeof field === "object" && "value" in field
      ? `"${String((field as { value: unknown }).value)}"`
      : "";
  });
  return `must be one of ${values.filter(Boolean).join(", ")}`;
}

export const explorationDatasetValidator = z.discriminatedUnion("type", [
  metricDatasetValidator,
  factTableDatasetValidator,
  dataSourceDatasetValidator,
  sqlDatasetValidator,
  funnelDatasetValidator,
  journeyDatasetValidator,
]);

const _valueValidator = z.discriminatedUnion("type", [
  internalMetricValueValidator,
  factTableValueValidator,
  dataSourceValueValidator,
  sqlValueValidator,
  populationValueValidator,
]);
export type ProductAnalyticsValue = z.infer<typeof _valueValidator>;

export const dateGranularity = [
  "auto",
  "hour",
  "day",
  "week",
  "month",
  "year",
] as const;

export const dateDimensionValidator = z.object({
  dimensionType: z.literal("date"),
  column: z.string().nullable(),
  dateGranularity: z.enum(dateGranularity),
});

export const dynamicDimensionValidator = z.object({
  dimensionType: z.literal("dynamic"),
  column: z.string().nullable(),
  maxValues: z.number(),
});

export const staticDimensionValidator = z.object({
  dimensionType: z.literal("static"),
  column: z.string(),
  // Unbounded so this can parse older saved/URL-encoded explorations too;
  // the editor enforces the 20-value cap.
  values: z.array(z.string()),
});

export const sliceDimensionValidator = z.object({
  dimensionType: z.literal("slice"),
  slices: z.array(
    z.object({
      name: z.string(),
      filters: z.array(rowFilterValidator),
    }),
  ),
});

export const experimentVariationDimensionValidator = z.object({
  dimensionType: z.literal("experimentVariation"),
  variationIds: z
    .array(z.string())
    .min(1)
    .optional()
    .describe("The variations to show. Every variation when omitted."),
});

const dimensionOptions = [
  dateDimensionValidator,
  dynamicDimensionValidator,
  staticDimensionValidator,
  sliceDimensionValidator,
  experimentVariationDimensionValidator,
] as const;
export const dimensionValidator = z.discriminatedUnion(
  "dimensionType",
  dimensionOptions,
  { error: mustBeOneOf(dimensionOptions, "dimensionType") },
);

export const chartTypes = [
  "line",
  "area",
  "timeseries-table",
  "table",
  "bar",
  "stackedBar",
  "horizontalBar",
  "stackedHorizontalBar",
  "bigNumber",
  "rawTable",
] as const;

export const dateRangePredefined = [
  "today",
  "yesterday",
  "last7Days",
  "last30Days",
  "last90Days",
  "last12Months",
  "lastCalendarYear",
  "customLookback",
  "customDateRange",
] as const;

export const lookbackUnit = ["hour", "day", "week", "month"] as const;

// Order drives the option order in the comparison-mode pickers.
export const comparisonMode = [
  "previousPeriod",
  "previousPeriodMatchDayOfWeek",
  "previousYear",
  "previousYearMatchDayOfWeek",
  "custom",
] as const;

export const comparisonModeValidator = z.enum(comparisonMode);
export type ComparisonMode = z.infer<typeof comparisonModeValidator>;

export const explorationDateRangeValidator = z.object({
  predefined: z.enum(dateRangePredefined),
  lookbackValue: z.number().nullish(),
  lookbackUnit: z.enum(lookbackUnit).nullish(),
  startDate: z.string().nullish(),
  endDate: z.string().nullish(),
});
export type ExplorationDateRange = z.infer<
  typeof explorationDateRangeValidator
>;

export const bigNumberStyleValidator = z.enum(["cards", "tiles"]);

const chartSettingsValidator = z.object({
  categoryAxisLabel: z.string().optional(),
  valueAxisLabel: z.string().optional(),
  // Line charts only. Absent means anchored (the value axis starts at 0).
  anchorYAxisToZero: z
    .boolean()
    .optional()
    .describe(
      "Line charts only: whether the y-axis starts at 0. Defaults to true.",
    ),
  separateValueCharts: z
    .boolean()
    .optional()
    .describe(
      "Charts with axes and more than one value only: draw one chart per value, each with its own y-axis.",
    ),
  // Big Numbers only. Absent means "cards".
  bigNumberStyle: bigNumberStyleValidator
    .optional()
    .describe(
      "Big Numbers only: `cards` (default) shows separate cards; `tiles` shows joined tiles, up to 4 per row, each with its change from the comparison period.",
    ),
});
export type ProductAnalyticsChartSettings = z.infer<
  typeof chartSettingsValidator
>;

// Strict: a key on the wrong level (e.g. block-level `globalControlSettings`) must not vanish.
export const baseExplorationConfigValidator = z.strictObject({
  datasource: z.string().describe("ID of the datasource to query"),
  dimensions: z.array(dimensionValidator),
  chartType: z.enum(chartTypes),
  dateRange: explorationDateRangeValidator,
  // Superseded by the per-value `showAs` on metric values. Still accepted so
  // configs saved before that change parse; read sites treat it as the
  // fallback for values without their own.
  showAs: showAsValidator
    .optional()
    .describe("Deprecated: use `showAs` on each metric value.")
    .meta({ deprecated: true }),
  // Render-only chart display options. Optional so existing saved explorations,
  // dashboard blocks, URLs, and API clients continue to parse unchanged.
  chartSettings: chartSettingsValidator.optional(),
});

export const metricExplorationConfigValidator =
  baseExplorationConfigValidator.extend({
    type: z.literal("metric"),
    dataset: metricDatasetValidator,
  });

const internalMetricExplorationConfigValidator =
  metricExplorationConfigValidator.extend({
    dataset: internalMetricDatasetValidator,
  });

export const factTableExplorationConfigValidator =
  baseExplorationConfigValidator.extend({
    type: z.literal("fact_table"),
    dataset: factTableDatasetValidator,
  });

export const dataSourceExplorationConfigValidator =
  baseExplorationConfigValidator.extend({
    type: z.literal("data_source"),
    dataset: dataSourceDatasetValidator,
  });

export const sqlExplorationConfigValidator =
  baseExplorationConfigValidator.extend({
    type: z.literal("sql"),
    dataset: sqlDatasetValidator,
  });
export const funnelExplorationConfigValidator =
  baseExplorationConfigValidator.extend({
    type: z.literal("funnel"),
    dataset: funnelDatasetValidator,
  });

export const journeyExplorationConfigValidator =
  baseExplorationConfigValidator.extend({
    type: z.literal("journey"),
    dataset: journeyDatasetValidator,
  });

export const populationExplorationConfigValidator =
  baseExplorationConfigValidator.extend({
    type: z.literal("population"),
    dataset: populationDatasetValidator,
  });

const configOptions = [
  metricExplorationConfigValidator,
  factTableExplorationConfigValidator,
  dataSourceExplorationConfigValidator,
  sqlExplorationConfigValidator,
  funnelExplorationConfigValidator,
  journeyExplorationConfigValidator,
] as const;

// Population previews are stored like any other run but never exposed by the
// REST API, so they're accepted here and not in `configOptions`.
const storedConfigOptions = [
  ...configOptions,
  populationExplorationConfigValidator,
] as const;

// For SQL datasets, we need to know the column types
// This is the shape of the response from the warehouse / API
export const sqlDatasetColumnResponseRowValidator = z.object({
  column: z.string(),
  type: z.enum(columnType),
});
export const sqlDatasetColumnResponseValidator = z.object({
  columns: z.array(sqlDatasetColumnResponseRowValidator),
});

// One per-step entry on a funnel result row. The dataset.type determines
// whether a row carries `values` (metric/fact_table/data_source) or `steps`
// (funnel); they're never both populated.
export const productAnalyticsFunnelStepResultValidator = z.object({
  count: z.number(),
  // Sum and sum-of-squares over time-from-previous-step (in hours),
  // restricted to users who completed both this step and its predecessor.
  // null when the step is the first or when no users converted.
  timeFromPrevSumHrs: z.number().nullable(),
  timeFromPrevSumSquaresHrs: z.number().nullable(),
});

export const productAnalyticsJourneyRowValidator = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("path"),
      direction: journeyDirectionValidator,
      levels: z.array(z.string()),
      count: z.number(),
    }),
    // Next-step options at a committed prefix. stepIndex 0 is the first
    // step after the anchor; stepIndex === path.length is not emitted
    // (that frontier comes from path rows).
    z.object({
      kind: z.literal("committed"),
      direction: journeyDirectionValidator,
      stepIndex: z.number(),
      value: z.string(),
      count: z.number(),
    }),
  ],
);
export type ProductAnalyticsJourneyRow = z.infer<
  typeof productAnalyticsJourneyRowValidator
>;

// The shape of the final result data from the warehouse / API
export const productAnalyticsResultRowValidator = z.object({
  dimensions: z.array(z.string().nullable()),
  values: z
    .array(
      z.object({
        metricId: z.string(),
        numerator: z.number().nullable(),
        denominator: z.number().nullable(),
        populationNumerator: z
          .number()
          .nullable()
          .optional()
          .describe(
            "**Beta** — this field is new and may change in backwards-incompatible ways. The value to divide by the row's `populationCount`, when that isn't `numerator`. Present for an experiment exposure population grouped by date, where `populationCount` grows with each date: the value's running total since each member's first exposure, up to this row's date.",
          ),
      }),
    )
    .optional(),
  populationCount: z
    .number()
    .optional()
    .describe(
      "**Beta** — this field is new and may change in backwards-incompatible ways. Number of units in the dataset's population for this row. Only present when the request has a population; each value's numerator and denominator keep their usual meaning, limited to population members.",
    ),
  steps: z.array(productAnalyticsFunnelStepResultValidator).optional(),
  journey: productAnalyticsJourneyRowValidator.optional(),
});
export const explorationPopulationPhaseValidator = z.object({
  index: z.number().int(),
  name: z.string(),
  startDate: z.string().meta({ format: "date-time" }),
  endDate: z
    .string()
    .meta({ format: "date-time" })
    .nullable()
    .describe("Null while the phase is still running"),
});
export type ExplorationPopulationPhase = z.infer<
  typeof explorationPopulationPhaseValidator
>;

export const productAnalyticsResultValidator = z.object({
  rows: z.array(productAnalyticsResultRowValidator),
  rawRows: z.array(z.record(z.string(), z.unknown())).optional(),
  truncated: z.boolean().optional(),
  populationPhase: explorationPopulationPhaseValidator
    .optional()
    .describe(
      "**Beta** — this field is new and may change in backwards-incompatible ways. The experiment phase the population's members were exposed in. Only present for an experiment exposure population. Events after the phase's end date aren't counted.",
    ),
});

export const productAnalyticsExplorationValidator = z.object({
  id: z.string(),
  organization: z.string(),
  dateCreated: z.date(),
  dateUpdated: z.date(),
  datasource: z.string(),
  configHash: z.string(),
  valueHashes: z.array(z.string()),
  config: z.discriminatedUnion("type", storedConfigOptions, {
    error: mustBeOneOf(storedConfigOptions, "type"),
  }),
  result: productAnalyticsResultValidator,
  dateStart: z.string(),
  dateEnd: z.string(),
  runStarted: z.date().nullable(),
  status: z.enum(["running", "success", "error"]),
  error: z.string().nullable().optional(),
  queries: z.array(queryPointerValidator),
  // The experiment whose exposures the population resolved to when this ran.
  // A saved Population can be edited or deleted afterwards.
  populationExperimentId: z.string().optional(),
});

export const explorationCacheQuerySchema = z.object({
  cache: z
    .enum(["preferred", "required", "never"])
    .describe(
      "Controls cache behavior for this exploration: " +
        "`preferred` (default) returns a cached result if one exists, otherwise runs a new query; " +
        "`never` always runs a new query, ignoring any cached results; " +
        "`required` only returns a cached result, if none exists returns exploration: null with a message",
    )
    .optional(),
});

export type ExplorationCacheQuery = z.infer<typeof explorationCacheQuerySchema>;

export type BaseExplorationConfig = z.infer<
  typeof baseExplorationConfigValidator
>;

export const explorationConfigValidator = z.discriminatedUnion(
  "type",
  configOptions,
  { error: mustBeOneOf(configOptions, "type") },
);

// Internal app endpoints only: also accepts `draftMetric` on metric values.
const internalConfigOptions = [
  internalMetricExplorationConfigValidator,
  factTableExplorationConfigValidator,
  dataSourceExplorationConfigValidator,
  sqlExplorationConfigValidator,
  funnelExplorationConfigValidator,
  journeyExplorationConfigValidator,
  populationExplorationConfigValidator,
] as const;
export const internalExplorationConfigValidator = z.discriminatedUnion(
  "type",
  internalConfigOptions,
  { error: mustBeOneOf(internalConfigOptions, "type") },
);
// Superset of the public shape, so publicly parsed configs are assignable.
export type ExplorationConfig = z.infer<
  typeof internalExplorationConfigValidator
>;

export type MetricExplorationConfig = z.infer<
  typeof internalMetricExplorationConfigValidator
>;
export type FactTableExplorationConfig = z.infer<
  typeof factTableExplorationConfigValidator
>;
export type DataSourceExplorationConfig = z.infer<
  typeof dataSourceExplorationConfigValidator
>;
export type SqlExplorationConfig = z.infer<
  typeof sqlExplorationConfigValidator
>;
export type FunnelExplorationConfig = z.infer<
  typeof funnelExplorationConfigValidator
>;
export type JourneyExplorationConfig = z.infer<
  typeof journeyExplorationConfigValidator
>;
export type PopulationExplorationConfig = z.infer<
  typeof populationExplorationConfigValidator
>;

export type MetricDataset = z.infer<typeof internalMetricDatasetValidator>;
export type FactTableDataset = z.infer<typeof factTableDatasetValidator>;
export type DataSourceDataset = z.infer<typeof dataSourceDatasetValidator>;
export type SqlDataset = z.infer<typeof sqlDatasetValidator>;
// From the internal config so it matches MetricDataset (with `draftMetric`).
export type ExplorationDataset = ExplorationConfig["dataset"];

/** Datasets built from a list of values, as opposed to the ones that describe
 *  their own shape (funnels carry `steps`, journeys carry step columns). Prefer
 *  this over listing dataset types, so a new type is a compile error here
 *  rather than a silent miss at every call site. */
export type ValuesDataset =
  | MetricDataset
  | FactTableDataset
  | DataSourceDataset
  | SqlDataset
  | PopulationDataset;

export function datasetHasValues(
  dataset: ExplorationDataset,
): dataset is ValuesDataset;
export function datasetHasValues(
  dataset: ExplorationDataset | null | undefined,
): dataset is ValuesDataset;
export function datasetHasValues(
  dataset: ExplorationDataset | null | undefined,
): boolean {
  if (!dataset) return false;
  switch (dataset.type) {
    case "funnel":
    case "journey":
      return false;
    case "metric":
    case "fact_table":
    case "data_source":
    case "sql":
    case "population":
      return true;
    default: {
      const exhaustive: never = dataset;
      return exhaustive;
    }
  }
}

export function datasetTypeHasValues(
  type: DatasetType,
): type is ValuesDataset["type"] {
  return type !== "funnel" && type !== "journey";
}

/** Big Numbers drawn as joined tiles. A Tiles style on any other chart type is kept but ignored. */
export function isBigNumberTiles(
  config:
    | Pick<Partial<BaseExplorationConfig>, "chartType" | "chartSettings">
    | undefined,
): boolean {
  return (
    config?.chartType === "bigNumber" &&
    config.chartSettings?.bigNumberStyle === "tiles"
  );
}

/** Value fields that change only how results render, never the query. */
const RENDER_ONLY_VALUE_FIELDS = ["name", "showAs"] as const;

/** Values that differ only in render-only fields run the same query. */
export function omitRenderOnlyFields(value: ProductAnalyticsValue) {
  return omit(value, RENDER_ONLY_VALUE_FIELDS);
}

/**
 * A cached value with the requested value's render-only fields. Copied even
 * when absent: no `showAs` means the default.
 */
export function withRequestedRenderFields<T extends ProductAnalyticsValue>(
  cached: T,
  requested: ProductAnalyticsValue,
): T {
  // lodash's omit/pick types lose T; only render-only fields change.
  return {
    ...omit(cached, RENDER_ONLY_VALUE_FIELDS),
    ...pick(requested, RENDER_ONLY_VALUE_FIELDS),
  } as T;
}
export type ProductAnalyticsFunnelStepResult = z.infer<
  typeof productAnalyticsFunnelStepResultValidator
>;

export type ProductAnalyticsDimension = z.infer<typeof dimensionValidator>;
export type ProductAnalyticsDynamicDimension = z.infer<
  typeof dynamicDimensionValidator
>;
export type ProductAnalyticsStaticDimension = z.infer<
  typeof staticDimensionValidator
>;
export type ProductAnalyticsResult = z.infer<
  typeof productAnalyticsResultValidator
>;
export type ProductAnalyticsResultRow = z.infer<
  typeof productAnalyticsResultRowValidator
>;
export type ProductAnalyticsExploration = z.infer<
  typeof productAnalyticsExplorationValidator
>;

export const productAnalyticsRunRequestBodyValidator = z
  .object({
    config: internalExplorationConfigValidator,
    previousTimeFrame: explorationDateRangeValidator.optional(),
    // The client sends the already-resolved window, so this is only used to pick
    // how the two periods' rows are paired.
    comparisonMode: comparisonModeValidator.optional(),
  })
  .strict();

export type ProductAnalyticsRunRequestBody = z.infer<
  typeof productAnalyticsRunRequestBodyValidator
>;

const bigNumberComparisonTrendComputedValidator = z
  .object({
    currentValue: z.number(),
    previousValue: z.number(),
    /** Signed fractional change, e.g. -0.12 for −12%. */
    pctChangeFraction: z.number(),
    /** Same change as a percentage, rounded to 2 decimals. */
    pctChangePercent: z.number(),
  })
  .nullable();

export const productAnalyticsRunComparisonPayloadValidator = z.object({
  exploration: productAnalyticsExplorationValidator.nullable(),
  previousPeriod: z.object({
    startDate: z.string(),
    endDate: z.string(),
  }),
  bigNumberTrends: z.array(bigNumberComparisonTrendComputedValidator),
  tableTrendsByRow: z.array(z.record(z.string(), z.number().nullable())),
});

export type ProductAnalyticsRunComparisonPayload = z.infer<
  typeof productAnalyticsRunComparisonPayloadValidator
>;

export const apiExplorationBaseValidator = apiBaseSchema.safeExtend({
  datasource: z.string(),
  status: z.enum(["running", "success", "error"]),
  dateStart: z.string(),
  dateEnd: z.string(),
  error: z.string().nullable().optional(),
  result: productAnalyticsResultValidator,
});

export const apiMetricExplorationValidator =
  apiExplorationBaseValidator.safeExtend({
    config: metricExplorationConfigValidator,
  });

export const apiFactTableExplorationValidator =
  apiExplorationBaseValidator.safeExtend({
    config: factTableExplorationConfigValidator,
  });

export const apiDataSourceExplorationValidator =
  apiExplorationBaseValidator.safeExtend({
    config: dataSourceExplorationConfigValidator,
  });

export const apiSqlExplorationValidator =
  apiExplorationBaseValidator.safeExtend({
    config: sqlExplorationConfigValidator,
  });

export const apiFunnelExplorationValidator =
  apiExplorationBaseValidator.safeExtend({
    config: funnelExplorationConfigValidator,
  });

export const apiJourneyExplorationValidator =
  apiExplorationBaseValidator.safeExtend({
    config: journeyExplorationConfigValidator,
  });

export const apiAnalyticsExplorationValidator = namedSchema(
  "AnalyticsExploration",
  apiExplorationBaseValidator.safeExtend({
    config: explorationConfigValidator,
  }),
);

export type ApiAnalyticsExploration = z.infer<
  typeof apiAnalyticsExplorationValidator
>;
