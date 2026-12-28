import { BigQueryTimestamp } from "@google-cloud/bigquery";
import { ExperimentMetricInterface } from "shared/experiments";
import type { z } from "zod";
import type {
  autoMetricToCreateValidator,
  InterleavingAnalysis,
  InterleavingVariationRole,
  PopulationQueryInput,
} from "shared/validators";
import { MetricAnalysisSettings } from "shared/types/metric-analysis";
import { DimensionInterface } from "shared/types/dimension";
import { AttributionModel } from "shared/types/experiment";
import {
  ExperimentSnapshotSettings,
  MetricForSnapshot,
  SnapshotBanditSettings,
  SnapshotSettingsVariation,
} from "shared/types/experiment-snapshot";
import { MetricInterface, MetricType } from "shared/types/metric";
import { QueryStatistics } from "shared/types/query";
import type {
  ExposureQuery,
  ExposureQueryColumnMapping,
} from "shared/types/datasource";
import {
  FactTableMap,
  ColumnInterface,
  FactMetricInterface,
  FactTableColumnType,
  FactTableInterface,
  MetricQuantileSettings,
  RowFilter,
} from "shared/types/fact-table";
import type { PopulationDataQuerySettings } from "shared/types/query";
import { SegmentInterface } from "shared/types/segment";
import { PhaseSQLVar, TemplateVariables } from "shared/types/sql";

export interface PipelineIntegration {
  getExperimentUnitsTableQueryFromCte(
    tableFullName: string,
    cte: string,
  ): string;
  getSampleUnitsCTE(): string;
  getPipelineValidationInsertQuery(params: { tableFullName: string }): string;
  getDropUnitsTableQuery(params: { fullTablePath: string }): string;
}

// Optional metadata persisted alongside externalId and passed to cancelQuery
// (e.g. BigQuery job location).
export type ExternalIdCallback = (
  id: string,
  metadata?: Record<string, string>,
) => Promise<void>;

export type DataType =
  | "string"
  | "integer"
  | "float"
  | "boolean"
  | "date"
  | "timestamp"
  // Fact-table event-timestamp type (what `castUserDateCol` produces): DATETIME
  // on BigQuery, TIMESTAMP elsewhere. Distinct from `timestamp` (used for
  // units/refresh columns, genuinely TIMESTAMP) — funnel step caches store
  // event timestamps and must match the resolver's DATETIME arithmetic on BQ.
  | "datetime"
  | "hll"
  | "quantileSketch"
  | "arrayTimestamp";

export type MetricAggregationType = "pre" | "post" | "noWindow";

export type FactMetricAggregationType =
  | "sum"
  | "count"
  | "countDistinctHLL"
  | "max"
  | "eventQuantile"
  | "unitQuantileIgnoreZeros"
  | "unitQuantile"
  | "binomial"
  | "binomialAggregateFilter"
  | "userCountAggregateFilter";

export type FactMetricAggregationMetadata = {
  // Every metric can be partially aggregated (e.g. per user-date) to `intermediateDataType`
  // to be stored in the experimenter's warehouse where it can later be re-aggregated
  // to produce the final metric value.
  intermediateDataType: DataType;

  // Takes the processed column from the fact table (e.g. 1 for binomial, or `column`
  // for a selected column) and produces a partially aggregated value that can be
  // stored at the user-date level as intermediateDataType.
  partialAggregationFunction: (column: string) => string;

  // Takes the partially aggregated value and re-aggregates it to the user level
  // for producing the final metric value. This should produce a value of type
  // `finalDataType`, but is returned directly to the back-end, not stored in
  // the experimenter's warehouse.
  reAggregationFunction: (column: string, quantileColumn?: string) => string;

  // Data type of the final value produced by the fullAggregationFunction and reAggregationFunction
  finalDataType: DataType;

  // Takes the processed column from the fact table and produces the final metric value
  // directly and is only used for CUPED metrics in the incremental refresh pipeline.
  fullAggregationFunction: (column: string, quantileColumn?: string) => string;
};

// "exposure" builds a window before the first exposure date for the user
// "phaseStart" builds a window before the phase start date for all users
export type CovariateWindowType = "firstExposure" | "phaseStart";

export type CovariatePhaseStartSettings = {
  covariateStartDate: Date;
  covariateEndDate: Date;
};

export type CovariateFirstExposureSettings = {
  hours: number;
  minDelay: number;
  alias: string;
};

/**
 * Transformation function applied to aggregated metric values at the user level.
 * For most metrics, this is an identity function that returns the column unchanged.
 * For dailyParticipation metrics, this divides by the participation window to
 * produce a participation rate.
 */
export type AggregatedValueTransformation = ({
  column,
  initialTimestampColumn,
  analysisEndDate,
}: {
  column: string;
  initialTimestampColumn: string;
  analysisEndDate: Date;
}) => string;

export type FactMetricData = {
  alias: string;
  id: string;
  metric: FactMetricInterface;
  metricIndex: number;
  ratioMetric: boolean;
  isClusterRatioConversion: boolean;
  funnelMetric: boolean;
  quantileMetric: "" | MetricQuantileSettings["type"];
  metricQuantileSettings: MetricQuantileSettings;
  regressionAdjusted: boolean;
  regressionAdjustmentHours: number;
  overrideConversionWindows: boolean;
  /** Upper-tail percentile capping enabled. */
  isUpperPercentileCapped: boolean;
  /** Lower-tail percentile capping enabled. */
  isLowerPercentileCapped: boolean;
  computeUncappedMetric: boolean;
  numeratorSourceIndex: number;
  denominatorSourceIndex: number;
  funnelStepSourceIndices: number[];
  compoundComponentSourceIndices: number[];
  compoundComponentRefs: string[];
  capCoalesceMetric: string;
  capCoalesceDenominator: string;
  capCoalesceCovariate: string;
  capCoalesceDenominatorCovariate: string;
  numeratorAggFns: FactMetricAggregationMetadata;
  denominatorAggFns: FactMetricAggregationMetadata;
  covariateNumeratorAggFns: FactMetricAggregationMetadata;
  covariateDenominatorAggFns: FactMetricAggregationMetadata;
  uncappedCoalesceMetric: string;
  uncappedCoalesceDenominator: string;
  uncappedCoalesceCovariate: string;
  uncappedCoalesceDenominatorCovariate: string;
  minMetricDelay: number;
  raMetricFirstExposureSettings: CovariateFirstExposureSettings;
  raMetricPhaseStartSettings: CovariatePhaseStartSettings;
  metricStart: Date;
  metricEnd: Date | null;
  maxHoursToConvert: number;
  // Transformation applied to aggregated values at the user level
  aggregatedValueTransformation: AggregatedValueTransformation;
};

// Identity and per-source temporal scoping for one fact-table cache. Metric-
// level lists (metricData / percentileData / eventQuantileData /
// regressionAdjustedMetrics) live at the result level — each entry there
// already self-identifies its source(s) via `numeratorSourceIndex` /
// `denominatorSourceIndex` (and `sourceIndex` on percentileData), so per-
// source duplication of those arrays would be redundant.
export type FactMetricSource = {
  factTable: FactTableInterface;
  index: number;
  minCovariateStartDate: Date;
  maxCovariateEndDate: Date;
  metricStart: Date;
  metricEnd: Date;
  maxHoursToConvert: number;
  bindingLastMaxTimestamp: boolean;
  // Exact watermark literal body when `bindingLastMaxTimestamp` and the
  // caller had one; null otherwise.
  lastMaxTimestampRaw: string | null;
};

export type FactMetricQuantileData = {
  alias: string;
  valueCol: string;
  outputCol: string;
  metricQuantileSettings: MetricQuantileSettings;
  // True when the metric's numerator uses 'kll merge' (pre-aggregated
  // KLL sketch column). In that case n_events must be aggregated by
  // SUM-ing the paired '<sketch>_n_events' column rather than COUNT-ing
  // sketch rows.
  isKllMerge: boolean;
};

/** One quantile column for `SqlDialect.percentileCapSelectClause` (fact metric experiment SQL). */
export type FactMetricPercentileData = {
  valueCol: string;
  outputCol: string;
  sourceIndex: number;
  percentile: number;
  ignoreZeros: boolean;
};

export type BanditMetricData = Pick<
  FactMetricData,
  | "alias"
  | "id"
  | "ratioMetric"
  | "regressionAdjusted"
  | "isUpperPercentileCapped"
  | "isLowerPercentileCapped"
  | "capCoalesceMetric"
  | "capCoalesceDenominator"
  | "capCoalesceCovariate"
  | "numeratorSourceIndex"
  | "denominatorSourceIndex"
>;

export type VariationPeriodWeight = {
  variationId: string;
  date: Date;
  weight: number;
};

export interface ExperimentMetricStats {
  metric_type: MetricType;
  count: number;
  main_sum: number;
  main_sum_squares: number;
}

export type VariationMetricResult = ExperimentMetricStats & {
  metric: string;
};

export type ExperimentResults = {
  dimensions: {
    dimension: string;
    variations: {
      variation: number;
      users: number;
      metrics: {
        [key: string]: ExperimentMetricStats;
      };
    }[];
  }[];
  unknownVariations: string[];
  multipleExposures?: number;
};

export type ExperimentQueryResponses = {
  dimension: string;
  variation: string;
  users: number;
  metrics: VariationMetricResult[];
}[];

export type UserDimension = {
  type: "user";
  dimension: DimensionInterface;
};
export type ExperimentDimension = {
  type: "experiment";
  id: string;
  specifiedSlices?: string[];
};

export type ExperimentDimensionWithSpecifiedSlices = Omit<
  ExperimentDimension,
  "specifiedSlices"
> & {
  specifiedSlices: string[];
};
export type DateDimension = {
  type: "date";
};
export type ActivationDimension = {
  type: "activation";
};
export type DateCutoffDimension = {
  type: "datecutoff";
  cutoff: Date;
};
export type ComboConstituent = UserDimension | ExperimentDimension;
export type ComboDimension = {
  type: "combo";
  // Length 2 enforced at parse/validation for now
  dimensions: ComboConstituent[];
};
export type Dimension =
  | UserDimension
  | ExperimentDimension
  | DateDimension
  | ActivationDimension
  | DateCutoffDimension
  | ComboDimension;

export type ProcessedDimensions = {
  unitDimensions: UserDimension[];
  experimentDimensions: ExperimentDimension[];
  activationDimension: ActivationDimension | null;
  dateDimension: DateDimension | null;
  dateCutoffDimension: DateCutoffDimension | null;
  comboDimension: ComboDimension | null;
};

export interface DropTableQueryParams {
  fullTablePath: string;
}

export type TestQueryParams = {
  query: string;
  templateVariables?: TemplateVariables;
  testDays?: number;
  timestampColumn?: string;
  limit?: number;
  // When set, the preview filters out rows where this column is NULL, so the
  // sample shows meaningful values for the expression being tested.
  notNullColumn?: string;
};

export type ColumnTopValuesParams = {
  factTable: Pick<
    FactTableInterface,
    "sql" | "eventName" | "timestampColumn" | "columns"
  >;
  columns: ColumnInterface[];
  limit?: number;
  lookbackDays: number;
  maxValueLength?: number;
  searchTerm?: string;
};

/** Rows are returned most-frequent-first per column. */
export type ColumnTopValuesResponseRow = {
  column: string;
  value: string;
  // Missing when the warehouse can only rank values
  count?: number;
};

export interface ExperimentUnitsQuerySettings {
  experimentId: string;
  exposureQuery: ResolvedExposureQuery;
  isClusterExperiment?: boolean;
  clusterSubUnitIdentifier?: string;
  startDate: Date;
  endDate: Date;
  endDateIsCutoff?: boolean;
  skipPartialData: boolean;
  attributionModel: AttributionModel;
  queryFilter: string;
  phase?: PhaseSQLVar;
  customFields?: Record<string, unknown>;
  variations: SnapshotSettingsVariation[];
  banditSettings?: SnapshotBanditSettings;
  metricSettings: MetricForSnapshot[];
}

interface ExperimentBaseQueryParams {
  settings: ExperimentSnapshotSettings;
  unitsSettings: ExperimentUnitsQuerySettings;
  activationMetric: ExperimentMetricInterface | null;
  factTableMap: FactTableMap;
  dimensions: Dimension[];
  segment: SegmentInterface | null;
  unitsTableFullName?: string;
}

export interface ExperimentUnitsQueryParams {
  unitsSettings: ExperimentUnitsQuerySettings;
  activationMetric: ExperimentMetricInterface | null;
  factTableMap: FactTableMap;
  dimensions: Dimension[];
  segment: SegmentInterface | null;
  unitsTableFullName?: string;
  includeIdJoins: boolean;
}

export interface ContextualBanditSrmQueryParams {
  settings: ExperimentUnitsQuerySettings;
  /**
   * Exposure query's `variation` column value, and its index.
   */
  variationKeys: Record<string, string>;
}

export interface CreateExperimentIncrementalUnitsQueryParams {
  settings: ExperimentSnapshotSettings;
  exposureQuery: ResolvedExposureQuery;
  activationMetric: ExperimentMetricInterface | null;
  dimensions: Dimension[];
  factTableMap: FactTableMap;
  unitsTableFullName: string;
}

export interface UpdateExperimentIncrementalUnitsQueryParams
  extends CreateExperimentIncrementalUnitsQueryParams {
  segment: SegmentInterface | null;
  incrementalRefreshStartTime: Date;
  lastMaxTimestamp: Date | null;
  // Exact watermark (see rawWatermark), when the warehouse gave us one.
  lastMaxTimestampRaw?: string | null;
  unitsTempTableFullName: string;
}

export interface DropOldIncrementalUnitsQueryParams {
  unitsTableFullName: string;
}

export interface AlterNewIncrementalUnitsQueryParams {
  unitsTableName: string;
  unitsTableFullName: string;
  unitsTempTableFullName: string;
}

export interface MaxTimestampIncrementalUnitsQueryParams {
  unitsTableFullName: string;
  lastMaxTimestamp: Date | null;
}

export interface MaxTimestampMetricSourceQueryParams {
  metricSourceTableFullName: string;
  lastMaxTimestamp: Date | null;
}

export interface CreateMetricSourceTableQueryParams {
  settings: ExperimentSnapshotSettings;
  exposureQuery: ResolvedExposureQuery;
  // The fact table this cache is rooted in. Schema generation uses this to
  // decide, for each metric, which of its sides (numerator, denominator) the
  // cache materializes — a cross-FT ratio metric's numerator-only cache lives
  // in its numerator FT, its denominator-only cache lives in its denominator
  // FT, and same-FT metrics carry both sides in their one cache.
  factTableId: string;
  metrics: FactMetricInterface[];
  factTableMap: FactTableMap;
  metricSourceTableFullName: string;
}

export interface InsertMetricSourceDataQueryParams {
  settings: ExperimentSnapshotSettings;
  exposureQuery: ResolvedExposureQuery;
  activationMetric: ExperimentMetricInterface | null;
  factTableMap: FactTableMap;
  // The fact table whose rows feed this cache. For cross-FT ratio metrics
  // this disambiguates whether to pull numerator-side or denominator-side
  // columns; for everything else it's just the metric's source FT.
  factTableId: string;
  metricSourceTableFullName: string;
  unitsSourceTableFullName: string;
  metrics: FactMetricInterface[];
  lastMaxTimestamp: Date | null;
  lastMaxTimestampRaw?: string | null;
  // Latest timestamp the fact table scan may load: the refresh's start time
  // for an ended phase, the analysis end date for a running one. A row past it
  // can't become the cache watermark.
  incrementalRefreshStartTime: Date;
}

export interface DropMetricSourceCovariateTableQueryParams {
  metricSourceCovariateTableFullName: string;
}

export interface CreateMetricSourceCovariateTableQueryParams {
  settings: ExperimentSnapshotSettings;
  exposureQuery: ResolvedExposureQuery;
  // The fact table this covariate cache is rooted in. Like the metric source
  // schema, only the side(s) this FT actually hosts get materialized — a
  // cross-FT ratio metric's numerator-only covariate cache lives in its
  // numerator FT, its denominator-only covariate cache lives in its
  // denominator FT.
  factTableId: string;
  metrics: FactMetricInterface[];
  metricSourceCovariateTableFullName: string;
}

export interface InsertMetricSourceCovariateDataQueryParams {
  settings: ExperimentSnapshotSettings;
  exposureQuery: ResolvedExposureQuery;
  activationMetric: ExperimentMetricInterface | null;
  factTableMap: FactTableMap;
  // The fact table whose rows feed this covariate cache. Disambiguates which
  // side of a cross-FT ratio metric this insert is materializing.
  factTableId: string;
  metricSourceCovariateTableFullName: string;
  unitsSourceTableFullName: string;
  metrics: FactMetricInterface[];
  lastCovariateSuccessfulMaxTimestamp: Date | null;
  lastCovariateSuccessfulMaxTimestampRaw?: string | null;
  // When true, snap the raw scan to daily grain so this fallback covers the same
  // days the pre-aggregated table would.
  alignLegacyScanToDailyGrain: boolean;
}

// Reads daily partials from an aggregated fact table and re-aggregates them per
// unit into the experiment covariate cache, in place of scanning raw events.
export interface InsertMetricSourceCovariateFromAggregatedFactTableQueryParams {
  settings: ExperimentSnapshotSettings;
  exposureQuery: ResolvedExposureQuery;
  activationMetric: ExperimentMetricInterface | null;
  factTableMap: FactTableMap;
  factTableId: string;
  metricSourceCovariateTableFullName: string;
  unitsSourceTableFullName: string;
  metrics: FactMetricInterface[];
  lastCovariateSuccessfulMaxTimestamp: Date | null;
  lastCovariateSuccessfulMaxTimestampRaw?: string | null;
  // Warehouse table the daily partials are read from (registry.tableFullName).
  aggregatedTableFullName: string;
  // Native id type the aggregated table is keyed on (= exposure userIdType).
  idType: string;
}

// ---- Shared daily aggregated fact tables (materialization only) ----
//
// Daily per-id aggregates of a single fact table, one warehouse table per
// (organization, datasource, factTable, idType), appended insert-only at the
// native `<idType>` + `event_date` grain.

export interface CreateAggregatedFactTableQueryParams {
  factTableId: string;
  idType: string;
  metrics: FactMetricInterface[];
  tableFullName: string;
  // Drop partitions older than this many days (BigQuery only).
  retentionWindowDays?: number;
}

export interface InsertAggregatedFactTableDataQueryParams {
  factTable: FactTableInterface;
  idType: string;
  metrics: FactMetricInterface[];
  tableFullName: string;
  // Lower bound on event timestamp: incremental uses the watermark with
  // exclusiveStart=true; restate uses the chunk start with exclusiveStart=false.
  windowStartDate: Date;
  // Exact watermark (see rawWatermark) for exclusiveStart, when the
  // warehouse gave us one.
  windowStartDateRaw?: string | null;
  exclusiveStart: boolean;
  // Exclusive upper bound on event timestamp: the next chunk's start, or the
  // run's own start time for the last (or only) chunk. Never later than the
  // run's clock: the scan's MAX(timestamp) becomes the watermark, and a row
  // stamped in the future (e.g. a client event time from a device clock set
  // ahead) would otherwise stall every later incremental run, which reads
  // only rows after the watermark, until the wall clock caught up. Rows
  // stamped later are appended, once, by the first run whose clock passes them.
  windowEndDate: Date;
}

export interface AggregatedFactTableMaxTimestampQueryParams {
  tableFullName: string;
  scanStartDate: Date;
}

export interface DropAggregatedFactTableQueryParams {
  tableFullName: string;
}

export interface IncrementalRefreshStatisticsQueryParams {
  settings: ExperimentSnapshotSettings;
  exposureQuery: ResolvedExposureQuery;
  activationMetric: ExperimentMetricInterface | null;
  dimensionsForPrecomputation: ExperimentDimensionWithSpecifiedSlices[];
  dimensionsForAnalysis: Dimension[];
  factTableMap: FactTableMap;
  metricSources: {
    factTableId: string;
    tableFullName: string;
    covariateTableFullName?: string;
  }[];
  unitsSourceTableFullName: string;
  metrics: FactMetricInterface[];
  lastMaxTimestamp: Date | null;
  // skipPartialData cutoff is relative to this (defaults to now). Important for Incremental Exploratory
  // which passes the last overall snapshot's dateCreated.
  asOf?: Date;
}

type UnitsSource = "exposureQuery" | "exposureTable" | "otherQuery";

/**
 * An assignment query's SQL with the identifier resolved for this analysis.
 * Deliberately not shaped like `ExposureQuery`, so an unresolved query can't
 * be passed where a resolved one is expected.
 */
export type ResolvedExposureQuery = {
  query: string;
  identifierType: string;
  columnMapping?: ExposureQueryColumnMapping;
};

export interface ExperimentMetricQueryParams extends ExperimentBaseQueryParams {
  metric: MetricInterface;
  denominatorMetrics: MetricInterface[];
  unitsSource: UnitsSource;
  unitsSql?: string;
}

export interface ExperimentFactMetricsQueryParams
  extends ExperimentBaseQueryParams {
  metrics: FactMetricInterface[];
  unitsSource: UnitsSource;
  unitsSql?: string;
}

export interface PopulationBaseQueryParams {
  populationSettings: PopulationDataQuerySettings;
  factTableMap: FactTableMap;
  segment: SegmentInterface | null;
}
export interface PopulationMetricQueryParams
  extends ExperimentMetricQueryParams,
    PopulationBaseQueryParams {}
export interface PopulationFactMetricsQueryParams
  extends ExperimentFactMetricsQueryParams,
    PopulationBaseQueryParams {}

export interface ExperimentAggregateUnitsQueryParams
  extends Omit<ExperimentBaseQueryParams, "dimensions"> {
  dimensions: ExperimentDimensionWithSpecifiedSlices[];
  useUnitsTable: boolean;
  clusterGrain?: boolean;
}

export type DimensionSlicesQueryParams = {
  exposureQuery: ResolvedExposureQuery;
  dimensions: ExperimentDimension[];
  lookbackDays: number;
};

export type UserExperimentExposuresQueryParams = {
  userIdType: string;
  unitId: string;
  lookbackDays: number;
};

export type FeatureEvalDiagnosticsQueryParams = {
  feature: string;
  /** Only evaluations in these environments; empty means all. */
  environments?: string[];
};

export type PastExperimentParams = {
  from: Date;
  forceRefresh?: boolean;
};

export type PastExperimentQueryParams = {
  exposureQuery: ExposureQuery;
  identifierTypes: string[];
  from: Date;
};

export type MetricValueParams = {
  from: Date;
  to: Date;
  metric: MetricInterface;
  name: string;
  factTableMap: FactTableMap;
  segment?: SegmentInterface;
  includeByDate?: boolean;
};

export type MetricAnalysisParams = {
  settings: MetricAnalysisSettings;
  metric: FactMetricInterface;
  factTableMap: FactTableMap;
  segment: SegmentInterface | null;
  populationExposureQuery?: ResolvedExposureQuery;
};

export type ProductAnalyticsExplorationParams = {
  factTableMap: FactTableMap;
  factMetricMap: Map<string, FactMetricInterface>;
  /** Null when the config has no population. */
  population: PopulationQueryInput | null;
};

export type DimensionColumnData = {
  // the column or expression coming from the units table
  value: string;
  // the final alias for analysis in the rest of the SQL query
  alias: string;
};

export type MetricValueResultDate = {
  date: string;
  count: number;
  mean: number;
  stddev: number;
};

export type MetricValueResult = {
  count: number;
  stddev: number;
  mean: number;
  dates?: MetricValueResultDate[];
};

export type PastExperimentResult = {
  /** Unset on results stored before imports ran one query per assignment query. */
  exposureQueryId?: string;
  identifierTypes?: string[];
  from?: Date;
  mergeResults: boolean;
  experiments: {
    exposureQueryId: string;
    /** Unset on results stored before every identifier was counted. */
    identifierType?: string;
    experiment_id: string;
    experiment_name?: string;
    variation_id: string;
    variation_name?: string;
    start_date: Date;
    end_date: Date;
    users: number;
    latest_data: Date;
    start_of_range: boolean;
  }[];
};

// NOTE: response rows must all be lower case to work across SQL integrations
export type TrackedEventResponseRow = {
  event: string;
  display_name: string;
  has_user_id: boolean;
  count: number;
  last_tracked_at: Date | BigQueryTimestamp;
};

export interface TrackedEventData {
  eventName: string;
  displayName: string;
  hasUserId: boolean;
  count: number;
  lastTrackedAt: Date;
}

export type AutoMetricToCreate = z.infer<typeof autoMetricToCreateValidator>;

export interface AutoMetricTrackedEvent extends TrackedEventData {
  metricsToCreate: AutoMetricToCreate[];
}

export type MetricValueQueryResponseRow = {
  date: string;
  count: number;
  main_sum: number;
  main_sum_squares: number;
};

export type MetricValueQueryResponseRows = MetricValueQueryResponseRow[];

export type MetricAnalysisQueryResponseRow = {
  date: string;
  data_type: string;
  capped: boolean;
  units: number;
  main_sum: number;
  main_sum_squares: number;
  denominator_sum?: number;
  denominator_sum_squares?: number;
  main_denominator_sum_product?: number;
  /** Upper-tail percentile cap threshold applied to the numerator (when applicable). */
  main_cap_value?: number;
  /** Lower-tail percentile cap threshold applied to the numerator (when applicable). */
  main_cap_value_lower?: number;
  denominator_cap_value?: number;
  denominator_cap_value_lower?: number;

  value_min?: number;
  value_max?: number;
  bin_width?: number;
  units_bin_0?: number;
  units_bin_1?: number;
  units_bin_2?: number;
  units_bin_3?: number;
  units_bin_4?: number;
  units_bin_5?: number;
  units_bin_6?: number;
  units_bin_7?: number;
  units_bin_8?: number;
  units_bin_9?: number;
  units_bin_10?: number;
  units_bin_11?: number;
  units_bin_12?: number;
  units_bin_13?: number;
  units_bin_14?: number;
  units_bin_15?: number;
  units_bin_16?: number;
  units_bin_17?: number;
  units_bin_18?: number;
  units_bin_19?: number;
  units_bin_20?: number;
  units_bin_21?: number;
  units_bin_22?: number;
  units_bin_23?: number;
  units_bin_24?: number;
};

export type MetricAnalysisQueryResponseRows = MetricAnalysisQueryResponseRow[];

export type PastExperimentResponseRows = {
  exposure_query: string;
  identifier_type: string;
  experiment_id: string;
  experiment_name?: string;
  variation_id: string;
  variation_name?: string;
  start_date: string;
  end_date: string;
  users: number;
  latest_data: string;
}[];

export type ExperimentMetricQueryResponseRows = {
  variation: string;
  users: number;
  count: number;
  main_cap_value?: number;
  main_cap_value_lower?: number;
  main_sum: number;
  main_sum_squares: number;
  denominator_cap_value?: number;
  denominator_cap_value_lower?: number;
  denominator_sum?: number;
  denominator_sum_squares?: number;
  main_denominator_sum_product?: number;
  covariate_sum?: number;
  covariate_sum_squares?: number;
  main_covariate_sum_product?: number;

  theta?: number; // for bandits only

  quantile?: number;
  quantile_n?: number;
  quantile_lower?: number;
  quantile_upper?: number;
  quantile_nstar?: number;

  // This is used to store dimensions of unknown keys (e.g. dim_exp_country)
  [key: string]: number | string | undefined;
}[];

export type ExperimentFactMetricsQueryResponseRows = {
  variation: string;
  users: number;
  count: number;
  // Cluster experiments also emit a shared `sub_count` (distinct sub-units
  // behind the clusters), covered by the index signature below.
  [key: string]: number | string;
}[];

export type ExperimentAggregateUnitsQueryResponseRows = {
  variation: string;
  dimension_value: string;
  dimension_name: string;
  units: number;
}[];

export type ExperimentClusterHealthQueryResponseRows = {
  // Row discriminator: "reliability" | "assignment" | "mapping" | "exposures".
  kind: string;
  // Only meaningful for reliability rows ("" for summary rows).
  cluster_id: string;
  variation: string;
  // Payload columns; meaning depends on `kind`:
  //  - reliability: metric_a = sub-unit count, metric_b = share (0..1)
  //  - assignment:  metric_a = total clusters, metric_b = mixed clusters
  //  - mapping:     metric_a = total sub-units, metric_b = multi-cluster sub-units
  //  - exposures:   metric_a = total sub-units, metric_b = multi-variation sub-units
  metric_a: number;
  metric_b: number;
}[];

export type DimensionSlicesQueryResponseRows = {
  dimension_value: string;
  dimension_name: string;
  units: number;
  total_units: number;
  // How many values the dimension has, top 20 or not
  total_values?: number;
}[];

export type ContextualBanditSrmQueryResponseRows = {
  /**
   * "summary" carries the overall statistic + degrees_of_freedom (across all
   * bandit periods). "cell" rows carry raw observed/expected per leaf &
   * variation for the most recent bandit period only.
   */
  row_type: "summary" | "cell";
  statistic: number;
  degrees_of_freedom: number;
  bandit_version: string;
  leaf_id: string;
  variation: string;
  observed: number;
  expected: number;
  multiple_exposures: number;
}[];

export type MaxTimestampQueryResponseRow = {
  max_timestamp: string;
  // Same instant via SqlDialect.formatTimestampExact; NULL when unsupported.
  max_timestamp_raw?: string;
};

export type UserExperimentExposuresQueryResponseRows = {
  timestamp: string;
  experiment_id: string;
  variation_id: string;
  [key: string]: string | null;
}[];

export type FeatureEvalDiagnosticsQueryResponseRows = {
  timestamp: string;
  feature_key: string;
  [key: string]: unknown;
}[];

export type QueryResponseColumnData = {
  name: string;
  dataType?: FactTableColumnType;
  fields?: QueryResponseColumnData[];
};

// eslint-disable-next-line
export type QueryResponse<Rows = Record<string, any>[]> = {
  rows: Rows;
  columns?: QueryResponseColumnData[];
  statistics?: QueryStatistics;
};

// Chunks of rows, then the query's statistics if the warehouse reports them.
export type QueryRowStream = AsyncGenerator<
  Record<string, unknown>[],
  QueryStatistics | undefined
>;

export type MetricValueQueryResponse =
  QueryResponse<MetricValueQueryResponseRows>;
export type MetricAnalysisQueryResponse =
  QueryResponse<MetricAnalysisQueryResponseRows>;
export type PastExperimentQueryResponse =
  QueryResponse<PastExperimentResponseRows>;
export type ExperimentMetricQueryResponse =
  QueryResponse<ExperimentMetricQueryResponseRows>;
export type ExperimentFactMetricsQueryResponse =
  QueryResponse<ExperimentFactMetricsQueryResponseRows>;
export type ExperimentUnitsQueryResponse = QueryResponse;
export type ExperimentAggregateUnitsQueryResponse =
  QueryResponse<ExperimentAggregateUnitsQueryResponseRows>;
export type ExperimentClusterHealthQueryResponse =
  QueryResponse<ExperimentClusterHealthQueryResponseRows>;
export type DimensionSlicesQueryResponse =
  QueryResponse<DimensionSlicesQueryResponseRows>;
export type ContextualBanditSrmQueryResponse =
  QueryResponse<ContextualBanditSrmQueryResponseRows>;
export type DropTableQueryResponse = QueryResponse;
export type IncrementalWithNoOutputQueryResponse = QueryResponse;
export type MaxTimestampQueryResponse = QueryResponse<
  MaxTimestampQueryResponseRow[]
>;

export type ColumnTopValuesResponse = QueryResponse<
  ColumnTopValuesResponseRow[]
>;
export type UserExperimentExposuresQueryResponse =
  QueryResponse<UserExperimentExposuresQueryResponseRows> & {
    truncated?: boolean;
  };
export type FeatureEvalDiagnosticsQueryResponse =
  QueryResponse<FeatureEvalDiagnosticsQueryResponseRows> & {
    truncated?: boolean;
  };

export type ExperimentExposuresQueryParams = {
  experimentId: string;
  experimentTrackingKey: string;
  exposureQuery: ResolvedExposureQuery;
  startDate: Date;
  endDate: Date;
  dimensions: string[];
  /** Cluster experiments only. */
  subUnitIdentifierType?: string | null;
  phase?: PhaseSQLVar;
  customFields?: Record<string, unknown>;
  /** Same filter model Product Analytics uses; compiled by getRowFilterSQL. */
  rowFilters?: RowFilter[];
  /**
   * Where the multiple exposures filter counts a unit's variations, so it stays
   * within one phase. Defaults to the requested window.
   */
  multipleExposuresWindow?: { startDate: Date; endDate: Date };
  limit: number;
};

// The query selects every column the exposure query returns, so the shape is
// only known at runtime. shapeExposureRows() in
// back-end/src/services/experiment-exposures.ts splits it into typed fields
// and the `extra` bag behind the expandable row.
export type ExperimentExposuresQueryResponseRows = Record<string, unknown>[];

export type ExperimentExposuresQueryResponse =
  QueryResponse<ExperimentExposuresQueryResponseRows>;

export interface TestQueryRow {
  [key: string]: unknown;
}

export interface TestQueryResult {
  results: TestQueryRow[];
  columns?: QueryResponseColumnData[];
  duration: number;
}

export interface RawInformationSchema {
  table_name: string;
  table_catalog: string;
  table_schema: string;
  column_count: string;
}

export interface Column {
  columnName: string;
  path?: string;
  dataType: string;
  isPartition?: boolean;
}

export interface Table {
  tableName: string;
  id: string;
  numOfColumns: number;
  dateCreated: Date;
  dateUpdated: Date;
}

export interface Schema {
  schemaName: string;
  tables: Table[];
  dateCreated: Date;
  dateUpdated: Date;
}

export interface InformationSchema {
  databaseName: string;
  schemas: Schema[];
  dateCreated: Date;
  dateUpdated: Date;
}

export interface InformationSchemaError {
  errorType: "generic" | "not_supported" | "missing_params";
  message: string;
}

export interface InformationSchemaInterface {
  id: string;
  datasourceId: string;
  databases: InformationSchema[];
  organization: string;
  status: "PENDING" | "COMPLETE";
  refreshMS: number;
  error?: InformationSchemaError | null;
  dateCreated: Date;
  dateUpdated: Date;
}

export interface InformationSchemaTablesInterface {
  id: string;
  datasourceId: string;
  organization: string;
  tableName: string;
  tableSchema: string;
  databaseName: string;
  columns: Column[];
  refreshMS: number;
  dateCreated: Date;
  dateUpdated: Date;
  informationSchemaId: string;
}

// Extended types that include path properties
export interface TableWithPath extends Table {
  path: string;
}

export interface SchemaWithPath extends Omit<Schema, "tables"> {
  path: string;
  tables: TableWithPath[];
}

export interface InformationSchemaWithPath
  extends Omit<InformationSchema, "schemas"> {
  path: string;
  schemas: SchemaWithPath[];
}

export interface InformationSchemaInterfaceWithPaths
  extends Omit<InformationSchemaInterface, "databases"> {
  databases: InformationSchemaWithPath[];
}

export interface InsertTrackEventProps {
  event_name: string;
  value?: number;
  properties?: Record<string, unknown>;
  attributes?: Record<string, unknown>;
}

export interface InsertFeatureUsageProps {
  feature: string;
  env: string;
  revision: string;
  value: string;
  source: string;
  ruleId: string;
  variationId: string;
}

/**
 * @deprecated The old usage sparkline, replaced by the Evaluations graph when
 * Feature Diagnostics is on. Remove once Feature Diagnostics is on for every
 * org.
 */
export interface FeatureUsageAggregateRow {
  timestamp: Date;
  environment: string;
  value: string;
  source: string;
  revision: string;
  ruleId: string;
  variationId: string;
  evaluations: number;
}
/**
 * @deprecated The old usage sparkline, replaced by the Evaluations graph when
 * Feature Diagnostics is on. Remove once Feature Diagnostics is on for every
 * org.
 */
export type FeatureUsageLookback = "15minute" | "hour" | "day" | "week";

// One metric and every analysis requested on it. The metric's numerator
// (column, aggregation, row filters) is resolved with the same helpers as
// experiment fact metrics.
export interface InterleavingMetricQueryMetric {
  metric: FactMetricInterface;
  // Position in the snapshot's frozen metric list, which names this metric's
  // output columns. Not the position within this query: metrics are split
  // across one query per fact table and the results merge into one row.
  index: number;
  // "paired" needs ranking_id on the metric's fact table; preference only
  // needs item_id.
  analyses: InterleavingAnalysis[];
}

export interface InterleavingMetricQueryParams {
  // The interleaving exposure query SQL (one row per impression, nested
  // items JSON column)
  interleavingExposureQuerySql: string;
  userIdType: string;
  trackingKey: string;
  // Matched against the exposure items' `variation` values
  variationKeys: Record<InterleavingVariationRole, string>;
  startDate: Date;
  endDate: Date;
  // One query analyzes all metrics whose numerator reads this fact table;
  // output columns are prefixed m{index}_ using each metric's `index`, with
  // every analysis's columns under the same prefix. Paired/preference CTEs
  // are only included when at least one metric requests them.
  factTable: FactTableInterface;
  metrics: InterleavingMetricQueryMetric[];
}

// One row of numeric aggregates; the column set depends on the attribution type
// (paired sufficient statistics vs preference counts)
export type InterleavingMetricQueryResponseRows = Record<string, number>[];
export type InterleavingMetricQueryResponse =
  QueryResponse<InterleavingMetricQueryResponseRows>;
