import { z } from "zod";
import { DistributiveOmit } from "shared/util";
import {
  metricAnalysisSettingsStringDatesValidator,
  metricAnalysisSettingsValidator,
} from "../../validators/metric-analysis";
import {
  metricExplorationConfigValidator,
  factTableExplorationConfigValidator,
  dataSourceExplorationConfigValidator,
  sqlExplorationConfigValidator,
  funnelExplorationConfigValidator,
  explorationDateRangeValidator,
  comparisonModeValidator,
  dateGranularity,
  ExplorationDateRange,
  ExplorationConfig,
  datasetHasValues,
  isBigNumberTiles,
} from "../../validators/product-analytics";
import { calculateProductAnalyticsDateRange } from "../product-analytics/sql";
import { hasTimestampColumn } from "../product-analytics/utils";
import { differenceTypes, pinSources } from "../dashboards/utils";

// Hard cap on the canonical column count. Used as the zod ceiling on `w`/`x`
// and as the default the back-end clamps to. Height is intentionally
// uncapped - users can grow a block as tall as they need.
export const DASHBOARD_GRID_COLS = 24;
export const DASHBOARD_GRID_ROW_HEIGHT_DEFAULT = 40;
export const DASHBOARD_GRID_MARGIN = 12;

// The title and padding around a block's content.
export const BLOCK_CHROME_PX = 60;

// Per-block layout only stores user-driven coordinates. Per-type sizing
// constraints (initial w/h, drag/resize min) live in
// DEFAULT_BLOCK_SIZE_BY_TYPE below so we have one source of truth and existing
// dashboards pick up tweaks automatically. `.strict()` is intentionally
// omitted so legacy docs with stale minW/maxW/etc. quietly strip on parse.
export const blockLayoutInterface = z.object({
  x: z
    .number()
    .int()
    .min(0)
    .max(DASHBOARD_GRID_COLS - 1),
  y: z.number().int().min(0),
  w: z.number().int().min(1).max(DASHBOARD_GRID_COLS),
  h: z.number().int().min(1),
  static: z.boolean().optional(),
});

export type BlockLayout = z.infer<typeof blockLayoutInterface>;

// Default size and drag/resize minimums per block type. The maximum width is
// always DASHBOARD_GRID_COLS, so we don't repeat it here. Height has no upper
// bound. `minW` values are tuned against the canonical 24-column grid -
// e.g. 12 = half-width, 8 = one-third, 4 = one-sixth.
export type BlockSizeBounds = {
  w: number;
  h: number;
  minW: number;
  minH: number;
};

export const DEFAULT_BLOCK_SIZE_BY_TYPE: Record<
  DashboardBlockType,
  BlockSizeBounds
> = {
  markdown: { w: DASHBOARD_GRID_COLS, h: 3, minW: 8, minH: 2 },
  "experiment-metadata": { w: DASHBOARD_GRID_COLS, h: 8, minW: 12, minH: 4 },
  "experiment-traffic": { w: DASHBOARD_GRID_COLS, h: 8, minW: 12, minH: 4 },
  "experiment-metric": { w: DASHBOARD_GRID_COLS, h: 8, minW: 12, minH: 4 },
  "metric-experiments": { w: DASHBOARD_GRID_COLS, h: 8, minW: 12, minH: 4 },
  "experiments-scaled-impact": {
    w: DASHBOARD_GRID_COLS,
    h: 8,
    minW: 12,
    minH: 4,
  },
  "experiments-win-rate": { w: DASHBOARD_GRID_COLS, h: 8, minW: 8, minH: 4 },
  "experiments-status": { w: DASHBOARD_GRID_COLS, h: 8, minW: 8, minH: 4 },
  "experiment-dimension": { w: DASHBOARD_GRID_COLS, h: 8, minW: 12, minH: 4 },
  "experiment-time-series": { w: DASHBOARD_GRID_COLS, h: 8, minW: 12, minH: 4 },
  "metric-explorer": { w: DASHBOARD_GRID_COLS, h: 8, minW: 8, minH: 4 },
  // Tables and charts sized to the block: room for a few rows under their
  // controls.
  "sql-explorer": { w: DASHBOARD_GRID_COLS, h: 8, minW: 8, minH: 6 },
  "metric-exploration": { w: DASHBOARD_GRID_COLS, h: 8, minW: 8, minH: 6 },
  "fact-table-exploration": { w: DASHBOARD_GRID_COLS, h: 8, minW: 8, minH: 6 },
  "data-source-exploration": { w: DASHBOARD_GRID_COLS, h: 8, minW: 8, minH: 6 },
  "sql-exploration": { w: DASHBOARD_GRID_COLS, h: 8, minW: 8, minH: 6 },
  "funnel-exploration": { w: DASHBOARD_GRID_COLS, h: 8, minW: 8, minH: 6 },
};

// The most Big Numbers tiles in one row; a narrow container fits fewer.
export const BIG_NUMBER_TILES_MAX_COLUMNS = 4;

// One row of Big Numbers tiles: padding, label, value and delta line.
const BIG_NUMBER_TILE_ROW_PX = 110;

// minH 3 (144px) is the smallest that still shows one row of values.
const BIG_NUMBER_TILES_MIN_H = 3;

/**
 * Grid rows a full-width Big Numbers tiles block needs to show every row of
 * tiles. One row (up to 4 tiles) is h 4: the 60px header plus a ~110px row.
 */
export function getBigNumberTilesHeight(tileCount: number): number {
  const tileRows = Math.max(
    1,
    Math.ceil(tileCount / BIG_NUMBER_TILES_MAX_COLUMNS),
  );
  const neededPx = BLOCK_CHROME_PX + tileRows * BIG_NUMBER_TILE_ROW_PX;
  return Math.ceil(
    (neededPx + DASHBOARD_GRID_MARGIN) /
      (DASHBOARD_GRID_ROW_HEIGHT_DEFAULT + DASHBOARD_GRID_MARGIN),
  );
}

export type BlockSizeConfig = Pick<
  Partial<ExplorationConfig>,
  "chartType" | "chartSettings" | "dataset"
>;

/** How many Big Numbers tiles a config shows: one per dataset value. */
export function getBigNumberTileCount(config?: BlockSizeConfig): number {
  return datasetHasValues(config?.dataset) ? config.dataset.values.length : 0;
}

/** The size bounds for a block, including its chart type's and style's. */
export function getBlockSizeBoundsForBlock(block: {
  type: DashboardBlockType | string;
  config?: BlockSizeConfig;
}): BlockSizeBounds {
  const { type, config } = block;
  const bounds =
    DEFAULT_BLOCK_SIZE_BY_TYPE[type as DashboardBlockType] ??
    DEFAULT_BLOCK_SIZE_BY_TYPE.markdown;
  if (!isBigNumberTiles(config)) return bounds;
  return {
    ...bounds,
    h: getBigNumberTilesHeight(getBigNumberTileCount(config)),
    minH: BIG_NUMBER_TILES_MIN_H,
  };
}

const baseBlockInterface = z
  .object({
    organization: z.string(),
    id: z.string(),
    uid: z.string(), // Enables sharing/linking to single blocks in future
    type: z.string(),
    title: z.string(),
    description: z.string(),
    snapshotId: z.string().optional(),
    layout: blockLayoutInterface.optional(),
  })
  .strict();

const markdownBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("markdown"),
    content: z.string(),
  })
  .strict();

export type MarkdownBlockInterface = z.infer<typeof markdownBlockInterface>;

// Begin deprecated block types
const legacyExperimentDescriptionBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiment-description"),
    experimentId: z.string(),
  })
  .strict();
const legacyExperimentHypothesisBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiment-hypothesis"),
    experimentId: z.string(),
  })
  .strict();
const legacyExperimentVariationImageBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiment-variation-image"),
    experimentId: z.string(),
    variationIds: z.array(z.string()),
  })
  .strict();
const legacyExperimentTrafficTableBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiment-traffic-table"),
    experimentId: z.string(),
  })
  .strict();

const legacyExperimentTrafficGraphBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiment-traffic-graph"),
    experimentId: z.string(),
  })
  .strict();

// End deprecated block types

const experimentMetadataBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiment-metadata"),
    experimentId: z.string(),
    showDescription: z.boolean(),
    showHypothesis: z.boolean(),
    showVariationImages: z.boolean(),
    variationIds: z.array(z.string()).optional(),
  })
  .strict();
export type ExperimentMetadataBlockInterface = z.infer<
  typeof experimentMetadataBlockInterface
>;

const experimentTrafficBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiment-traffic"),
    experimentId: z.string(),
    showTable: z.boolean(),
    showTimeseries: z.boolean(),
  })
  .strict();
export type ExperimentTrafficBlockInterface = z.infer<
  typeof experimentTrafficBlockInterface
>;

const experimentMetricBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiment-metric"),
    experimentId: z.string(),
    metricIds: z.array(z.string()),
    variationIds: z.array(z.string()),
    baselineRow: z.number(),
    differenceType: z.enum(differenceTypes),
    columnsFilter: z.array(
      z.enum([
        "Metric & Variation Names",
        "Baseline Average",
        "Variation Averages",
        "Chance to Win",
        "CI Graph",
        "Lift",
      ]),
    ),
    snapshotId: z.string(),
    sliceTagsFilter: z.array(z.string()),
    metricTagFilter: z.array(z.string()),
    sortBy: z
      .enum(["metrics", "metricTags", "significance", "change"])
      .nullable(),
    sortDirection: z.enum(["asc", "desc"]).nullable(),
  })
  .strict();

export type ExperimentMetricBlockInterface = z.infer<
  typeof experimentMetricBlockInterface
>;
const legacyExperimentMetricBlockInterface = experimentMetricBlockInterface
  .omit({ sliceTagsFilter: true })
  .extend({
    metricSelector: z
      .enum([
        "experiment-goal",
        "experiment-secondary",
        "experiment-guardrail",
        "custom",
      ] as [string, ...string[]])
      .optional(),
    pinSource: z.enum(pinSources).optional(),
    pinnedMetricSlices: z.array(z.string()).optional(),
    sliceTagsFilter: z.array(z.string()).nullable().optional(),
  });

// Per-block opt-in for each dashboard-wide global filter. `true` follows the
// dashboard, `false` is an explicit opt-out, `undefined` is undecided and gets
// auto-enrolled the first time that filter is enabled.
const explorationGlobalControlSettingsValidator = z
  .object({ dateRange: z.boolean().optional() })
  .strict();

// Which block type actually honors which flag lives in
// EXPERIMENT_BLOCK_FILTER_SUPPORT.
const experimentGlobalControlSettingsValidator =
  explorationGlobalControlSettingsValidator
    .extend({
      projects: z.boolean().optional(),
      experimentSearchString: z.boolean().optional(),
    })
    .strict();

const metricExperimentsBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("metric-experiments"),
    metricId: z.string(),
    // Project ids to scope to; empty array means all projects.
    projects: z.array(z.string()),
    experimentSearchString: z.string(), // raw ExperimentSearchFilters query for now
    differenceType: z.enum(differenceTypes),
    bandits: z.boolean(),
    // Optional Metric-Explorer-style date windows (Today / Past 7·30·90 /
    // Custom Lookback / Custom Date Range). `startDateRange` filters on the
    // experiment's phase start date (so in-flight experiments can be included);
    // `endDateRange` filters on the phase end date. Legacy top-level
    // startDate/endDate strings are migrated to `endDateRange` in migrateBlock.
    startDateRange: explorationDateRangeValidator.optional(),
    endDateRange: explorationDateRangeValidator.optional(),
    // Ordered column config for the results table. Omitted = default order,
    // all columns visible. The "Experiment" column is always shown first and
    // is not included/managed here.
    columns: z
      .array(z.object({ id: z.string(), visible: z.boolean() }))
      .optional(),
    // Per-block opt-in for dashboard-wide global filters. Experiments with Lift
    // does not support the dashboard Date Range filter (it has its own separate
    // start/end phase-date windows), so `dateRange` is intentionally unused here.
    globalControlSettings: experimentGlobalControlSettingsValidator.optional(),
  })
  .strict();

export type MetricExperimentsBlockInterface = z.infer<
  typeof metricExperimentsBlockInterface
>;

// Shared fields for the "Completed Experiments" block family (Scaled Impact,
// Win Percentage, Experiment Status). Date range + project scoping mirror the
// Executive Report controls. Stored per-block, but always read through
// resolveCompletedExperimentsFilters so the dashboard global filter bar can
// override them per the block's globalControlSettings opt-in (see
// resolveBlockComparison for the same pattern).

// Period comparison for a dashboard block. `enabled` turns the comparison on;
// `mode` names how the previous period is derived and `previousTimeFrame` holds
// the frozen window that only `mode: "custom"` uses — every other mode
// re-derives (and rolls) on each refresh. `mode` is optional so comparisons
// saved before named modes existed still resolve: a persisted window meant
// "custom", its absence meant "previousPeriod" (see resolveComparisonMode).
// Kept as a structured object so a dashboard-wide compare toggle resolves to
// the same shape (see resolveBlockComparison).
export const blockComparisonValidator = z.object({
  enabled: z.boolean(),
  mode: comparisonModeValidator.optional(),
  previousTimeFrame: explorationDateRangeValidator.optional(),
});
export type BlockComparison = z.infer<typeof blockComparisonValidator>;

const completedExperimentsBlockCommon = {
  // Metric-Explorer-style date range (Today / Past 7·30·90 / Custom Lookback /
  // Custom Date Range). Legacy string presets are migrated to this shape in
  // migrateBlock.
  dateRange: explorationDateRangeValidator,
  // Project ids to scope to; empty array means all projects.
  projects: z.array(z.string()),
  // Raw ExperimentSearchFilters query (e.g. "status:stopped tag:checkout"),
  // shared with the Metric Experiments block. Optional so pre-existing blocks
  // read as "no filter"; applied client-side on top of the date/project scope.
  experimentSearchString: z.string().optional(),
  // Compare-to-previous-period. Optional so pre-existing blocks read as "no
  // comparison". The previous window is derived from the current one on each
  // refresh (span-shift), so we don't persist `previousTimeFrame` here.
  comparison: blockComparisonValidator.optional(),
  // Per-block opt-in for dashboard-wide global filters (date range, projects,
  // experiment search).
  globalControlSettings: experimentGlobalControlSettingsValidator.optional(),
};

const experimentsScaledImpactBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiments-scaled-impact"),
    ...completedExperimentsBlockCommon,
    metricId: z.string(),
  })
  .strict();

export type ExperimentsScaledImpactBlockInterface = z.infer<
  typeof experimentsScaledImpactBlockInterface
>;

const experimentsWinRateBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiments-win-rate"),
    ...completedExperimentsBlockCommon,
    showProjectBreakdown: z.boolean(),
  })
  .strict();

export type ExperimentsWinRateBlockInterface = z.infer<
  typeof experimentsWinRateBlockInterface
>;

const experimentsStatusBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiments-status"),
    ...completedExperimentsBlockCommon,
    // Time bucketing for the velocity bars. Optional so pre-existing blocks
    // read as "auto"; resolved against the date range via getDateGranularity.
    dateGranularity: z.enum(dateGranularity).optional(),
  })
  .strict();

export type ExperimentsStatusBlockInterface = z.infer<
  typeof experimentsStatusBlockInterface
>;

export type CompletedExperimentsBlockFilters = {
  dateRange: ExplorationDateRange;
  projects: string[];
  // Raw ExperimentSearchFilters query applied client-side on top of the
  // date/project scope. Undefined/empty means no additional filtering.
  experimentSearchString?: string;
};

/**
 * Effective filters for a "Completed Experiments" block. Callers pass the block
 * that getEffectiveExperimentBlock already overlaid the dashboard-wide filters
 * onto, so the values here are final. The date range is resolved with the same
 * helper Metric Explorer uses.
 */
export function resolveCompletedExperimentsFilters(
  block: CompletedExperimentsBlockFilters,
): { startDate: Date; endDate: Date; projects: string[] } {
  const { startDate, endDate } = calculateProductAnalyticsDateRange(
    block.dateRange,
  );
  return { startDate, endDate, projects: block.projects };
}

const experimentDimensionBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiment-dimension"),
    experimentId: z.string(),
    dimensionId: z.string(),
    dimensionValues: z.array(z.string()),
    metricIds: z.array(z.string()),
    variationIds: z.array(z.string()),
    baselineRow: z.number(),
    differenceType: z.enum(differenceTypes),
    columnsFilter: z.array(
      z.enum([
        "Metric & Variation Names",
        "Baseline Average",
        "Variation Averages",
        "Chance to Win",
        "CI Graph",
        "Lift",
      ]),
    ),
    snapshotId: z.string(),
    metricTagFilter: z.array(z.string()),
    sortBy: z
      .enum(["metrics", "metricTags", "significance", "change"])
      .nullable(),
    sortDirection: z.enum(["asc", "desc"]).nullable(),
  })
  .strict();

export type ExperimentDimensionBlockInterface = z.infer<
  typeof experimentDimensionBlockInterface
>;
const legacyExperimentDimensionBlockInterface =
  experimentDimensionBlockInterface.extend({
    metricSelector: z
      .enum([
        "experiment-goal",
        "experiment-secondary",
        "experiment-guardrail",
        "custom",
      ] as [string, ...string[]])
      .optional(),
  });

const experimentTimeSeriesBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("experiment-time-series"),
    experimentId: z.string(),
    metricId: z.string().optional(), // Deprecated
    metricIds: z.array(z.string()),
    variationIds: z.array(z.string()),
    differenceType: z.enum(differenceTypes),
    snapshotId: z.string(),
    sliceTagsFilter: z.array(z.string()),
    metricTagFilter: z.array(z.string()),
    sortBy: z
      .enum(["metrics", "metricTags", "significance", "change"])
      .nullable(),
    sortDirection: z.enum(["asc", "desc"]).nullable(),
  })
  .strict();

export type ExperimentTimeSeriesBlockInterface = z.infer<
  typeof experimentTimeSeriesBlockInterface
>;
const legacyExperimentTimeSeriesBlockInterface =
  experimentTimeSeriesBlockInterface.omit({ sliceTagsFilter: true }).extend({
    metricSelector: z
      .enum([
        "experiment-goal",
        "experiment-secondary",
        "experiment-guardrail",
        "custom",
      ] as [string, ...string[]])
      .optional(),
    pinSource: z.enum(pinSources).optional(),
    pinnedMetricSlices: z.array(z.string()).optional(),
    sliceTagsFilter: z.array(z.string()).nullable().optional(),
  });

const sqlExplorerBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("sql-explorer"),
    savedQueryId: z.string(),
    dataVizConfigIndex: z.number().optional(), // Deprecated with the release of product analytics dashboards as we now allow users to show multiple visualizations
    blockConfig: z.array(z.string()),
  })
  .strict();

const legacySqlExplorerBlockInterface = sqlExplorerBlockInterface
  .omit({ blockConfig: true })
  .extend({
    blockConfig: z.array(z.string()).optional(),
  });

export type SqlExplorerBlockInterface = z.infer<
  typeof sqlExplorerBlockInterface
>;

const metricExplorerBlockInterface = baseBlockInterface
  .extend({
    type: z.literal("metric-explorer"),
    factMetricId: z.string(),
    analysisSettings: z.union([
      metricAnalysisSettingsValidator,
      metricAnalysisSettingsStringDatesValidator,
    ]),
    visualizationType: z.enum(["histogram", "bigNumber", "timeseries"]),
    valueType: z.enum(["avg", "sum"]),
    metricAnalysisId: z.string(),
    // Compare-to-previous-period. The metric-explorer uses a rolling lookback,
    // so we intentionally don't reserve a `comparison.previousTimeFrame` — the
    // previous window is derived from the current one on each refresh. The id of
    // that derived analysis is tracked here so it can be fetched and rendered.
    comparison: blockComparisonValidator.optional(),
    comparisonMetricAnalysisId: z.preprocess(
      (value) => (value === null ? undefined : value),
      z.string().optional(),
    ),
  })
  .strict();

const apiMetricExplorerBlockInterface = metricExplorerBlockInterface
  .omit({ analysisSettings: true })
  .safeExtend({ analysisSettings: metricAnalysisSettingsStringDatesValidator });

export type MetricExplorerBlockInterface = z.infer<
  typeof metricExplorerBlockInterface
>;

// Fields shared by every product-analytics exploration block. `comparison` and
// `comparisonExplorerAnalysisId` are optional so pre-existing blocks read as
// "no comparison".
const explorationBlockCommon = {
  explorerAnalysisId: z.string(),
  comparison: blockComparisonValidator.optional(),
  comparisonExplorerAnalysisId: z.preprocess(
    (value) => (value === null ? undefined : value),
    z.string().optional(),
  ),
  globalControlSettings: explorationGlobalControlSettingsValidator.optional(),
};

const metricExplorationBlockInterface = baseBlockInterface.extend({
  type: z.literal("metric-exploration"),
  ...explorationBlockCommon,
  config: metricExplorationConfigValidator,
});

const factTableExplorationBlockInterface = baseBlockInterface.extend({
  type: z.literal("fact-table-exploration"),
  ...explorationBlockCommon,
  config: factTableExplorationConfigValidator,
});

const dataSourceExplorationBlockInterface = baseBlockInterface.extend({
  type: z.literal("data-source-exploration"),
  ...explorationBlockCommon,
  config: dataSourceExplorationConfigValidator,
});

const sqlExplorationBlockInterface = baseBlockInterface.extend({
  type: z.literal("sql-exploration"),
  ...explorationBlockCommon,
  config: sqlExplorationConfigValidator,
});

const funnelExplorationBlockInterface = baseBlockInterface.extend({
  type: z.literal("funnel-exploration"),
  ...explorationBlockCommon,
  config: funnelExplorationConfigValidator,
  linkedFunnelMetricId: z.string().nullable().optional(),
});

/**
 * The effective comparison for an exploration block: the dashboard-wide setting
 * wins over the block's own (saved from the explorer). Null when comparison is
 * off. Every read path must pass `dashboard` — omitting it silently downgrades to
 * block-only comparison.
 */
export function resolveBlockComparison(
  block: {
    comparison?: BlockComparison;
    config?: {
      chartType?: string;
      dataset: {
        type: string;
        timestampColumn?: string | null;
      };
    };
  },
  dashboard?: { comparison?: BlockComparison } | null,
): BlockComparison | null {
  if (block.config?.chartType === "rawTable") {
    return null;
  }
  if (
    block.config?.dataset.type === "sql" &&
    !hasTimestampColumn(block.config.dataset.timestampColumn)
  ) {
    return null;
  }
  // An existing dashboard-wide setting wins both ways — falling through from
  // `{ enabled: false }` left tiles comparing after the user turned it off.
  if (dashboard?.comparison) {
    return dashboard.comparison.enabled ? dashboard.comparison : null;
  }
  if (block.comparison?.enabled) return block.comparison;
  return null;
}

export type MetricExplorationBlockInterface = z.infer<
  typeof metricExplorationBlockInterface
>;
export type FactTableExplorationBlockInterface = z.infer<
  typeof factTableExplorationBlockInterface
>;
export type DataSourceExplorationBlockInterface = z.infer<
  typeof dataSourceExplorationBlockInterface
>;
export type SqlExplorationBlockInterface = z.infer<
  typeof sqlExplorationBlockInterface
>;
export type FunnelExplorationBlockInterface = z.infer<
  typeof funnelExplorationBlockInterface
>;
// Blocks that are the same for both the standard interface and the api interface
const standardAndApiCommonBlocks = [
  markdownBlockInterface,
  experimentMetadataBlockInterface,
  experimentMetricBlockInterface,
  metricExperimentsBlockInterface,
  experimentsScaledImpactBlockInterface,
  experimentsWinRateBlockInterface,
  experimentsStatusBlockInterface,
  experimentDimensionBlockInterface,
  experimentTimeSeriesBlockInterface,
  experimentTrafficBlockInterface,
  sqlExplorerBlockInterface,
  metricExplorationBlockInterface,
  factTableExplorationBlockInterface,
  dataSourceExplorationBlockInterface,
  sqlExplorationBlockInterface,
  funnelExplorationBlockInterface,
];

export const dashboardBlockInterface = z.discriminatedUnion("type", [
  metricExplorerBlockInterface,
  ...standardAndApiCommonBlocks,
]);
export const apiDashboardBlockInterface = z.discriminatedUnion("type", [
  apiMetricExplorerBlockInterface,
  ...standardAndApiCommonBlocks,
]);
export const legacyDashboardBlockInterface = z.discriminatedUnion("type", [
  legacyExperimentDescriptionBlockInterface,
  legacyExperimentHypothesisBlockInterface,
  legacyExperimentVariationImageBlockInterface,
  legacyExperimentMetricBlockInterface,
  legacyExperimentDimensionBlockInterface,
  legacyExperimentTimeSeriesBlockInterface,
  legacyExperimentTrafficGraphBlockInterface,
  legacyExperimentTrafficTableBlockInterface,
  legacySqlExplorerBlockInterface,
]);

export type DashboardBlockInterface = z.infer<typeof dashboardBlockInterface>;
export type ApiDashboardBlockInterface = z.infer<
  typeof apiDashboardBlockInterface
>;
export type DashboardBlockType = DashboardBlockInterface["type"];

export type LegacyDashboardBlockInterface = z.infer<
  typeof legacyDashboardBlockInterface
>;

// Utility type for the discriminated union without the backend-generated fields
const createOmits = {
  id: true,
  uid: true,
  organization: true,
} as const;
export const createDashboardBlockInterface = z.discriminatedUnion("type", [
  markdownBlockInterface.omit(createOmits),
  experimentMetadataBlockInterface.omit(createOmits),
  experimentMetricBlockInterface.omit(createOmits),
  metricExperimentsBlockInterface.omit(createOmits),
  experimentsScaledImpactBlockInterface.omit(createOmits),
  experimentsWinRateBlockInterface.omit(createOmits),
  experimentsStatusBlockInterface.omit(createOmits),
  experimentDimensionBlockInterface.omit(createOmits),
  experimentTimeSeriesBlockInterface.omit(createOmits),
  experimentTrafficBlockInterface.omit(createOmits),
  sqlExplorerBlockInterface.omit(createOmits),
  metricExplorerBlockInterface.omit(createOmits),
  metricExplorationBlockInterface.omit(createOmits),
  factTableExplorationBlockInterface.omit(createOmits),
  dataSourceExplorationBlockInterface.omit(createOmits),
  sqlExplorationBlockInterface.omit(createOmits),
  funnelExplorationBlockInterface.omit(createOmits),
]);
// Optional here: an API caller can send `config` alone and let the write run it.
const apiCreateExplorationOmits = {
  ...createOmits,
  explorerAnalysisId: true,
} as const;

const optionalExplorerAnalysisId = {
  explorerAnalysisId: z
    .string()
    .optional()
    .describe(
      "The exploration run this block renders. Omit it to send `config` alone " +
        "and have the query run when the dashboard is written.",
    ),
};

export const apiCreateDashboardBlockInterface = z.discriminatedUnion("type", [
  markdownBlockInterface.omit(createOmits),
  experimentMetadataBlockInterface.omit(createOmits),
  experimentMetricBlockInterface.omit(createOmits),
  metricExperimentsBlockInterface.omit(createOmits),
  experimentsScaledImpactBlockInterface.omit(createOmits),
  experimentsWinRateBlockInterface.omit(createOmits),
  experimentsStatusBlockInterface.omit(createOmits),
  experimentDimensionBlockInterface.omit(createOmits),
  experimentTimeSeriesBlockInterface.omit(createOmits),
  experimentTrafficBlockInterface.omit(createOmits),
  sqlExplorerBlockInterface.omit(createOmits),
  apiMetricExplorerBlockInterface.omit(createOmits),
  metricExplorationBlockInterface
    .omit(apiCreateExplorationOmits)
    .extend(optionalExplorerAnalysisId),
  factTableExplorationBlockInterface
    .omit(apiCreateExplorationOmits)
    .extend(optionalExplorerAnalysisId),
  dataSourceExplorationBlockInterface
    .omit(apiCreateExplorationOmits)
    .extend(optionalExplorerAnalysisId),
  funnelExplorationBlockInterface
    .omit(apiCreateExplorationOmits)
    .extend(optionalExplorerAnalysisId),
  sqlExplorationBlockInterface
    .omit(apiCreateExplorationOmits)
    .extend(optionalExplorerAnalysisId),
]);
export type CreateDashboardBlockInterface = z.infer<
  typeof createDashboardBlockInterface
>;
export type ApiCreateDashboardBlockInterface = z.infer<
  typeof apiCreateDashboardBlockInterface
>;

/** The same block with its analysis id settled. Distributes; only `config` types change. */
export type DashboardBlockWithAnalysisId<T> = T extends {
  config: unknown;
  explorerAnalysisId?: string;
}
  ? Omit<T, "explorerAnalysisId"> & { explorerAnalysisId: string }
  : T;

// Allow templates to specify a partial of the individual block fields
export const dashboardBlockPartial = z.discriminatedUnion("type", [
  markdownBlockInterface.omit(createOmits).partial().required({ type: true }),
  experimentMetadataBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  experimentMetricBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  metricExperimentsBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  experimentsScaledImpactBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  experimentsWinRateBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  experimentsStatusBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  experimentDimensionBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  experimentTimeSeriesBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  experimentTrafficBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  sqlExplorerBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  metricExplorerBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  metricExplorationBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  factTableExplorationBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  dataSourceExplorationBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  sqlExplorationBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
  funnelExplorationBlockInterface
    .omit(createOmits)
    .partial()
    .required({ type: true }),
]);

export type DashboardBlockData<T extends DashboardBlockInterface> =
  DistributiveOmit<T, "id" | "uid" | "organization">;

export type DashboardBlockInterfaceOrData<T extends DashboardBlockInterface> =
  | T
  | DashboardBlockData<T>;
