import { getValidDate } from "shared/dates";
import {
  getExposureQueryExperimentIdColumn,
  getExposureQueryIdentifierColumn,
  getExposureQueryTimestampColumn,
  getExposureQueryVariationIdColumn,
  parseIntWithDefault,
} from "shared/util";
import { format as formatDate, subDays } from "date-fns";
import {
  ExperimentMetricInterface,
  getClusterSubUnit,
  getFactMetricFactTableIds,
  getFactTableTemplateVariables,
  isFactCompoundMetric,
  isFactFunnelMetric,
  isRatioMetric,
  quantileMetricType,
  isTimedDimension,
} from "shared/experiments";
import {
  DEFAULT_TEST_QUERY_DAYS,
  DEFAULT_METRIC_HISTOGRAM_BINS,
} from "shared/constants";
import {
  generateProductAnalyticsSQL,
  generatePopulationMembersSQL,
  calculateProductAnalyticsDateRange,
  PIPELINE_MODE_SUPPORTED_DATA_SOURCE_TYPES,
  type DateRange,
} from "shared/enterprise";
import {
  ensureLimit,
  format,
  isMultiStatementSQL,
  SQL_ROW_LIMIT,
  getSqlStringRules,
} from "shared/sql";
import { TemplateVariables, SqlDialect } from "shared/types/sql";
import { getDataSourceSqlDialect } from "shared/dialects";
import {
  MetricValueParams,
  ExperimentMetricQueryParams,
  PastExperimentQueryParams,
  PastExperimentQueryResponse,
  ExperimentMetricQueryResponse,
  ExperimentMetricQueryResponseRows,
  MetricValueQueryResponse,
  MetricValueQueryResponseRow,
  ExperimentQueryResponses,
  Dimension,
  TestQueryResult,
  InformationSchema,
  RawInformationSchema,
  ExperimentUnitsQueryParams,
  QueryResponse,
  TrackedEventResponseRow,
  ExperimentUnitsQueryResponse,
  ExperimentAggregateUnitsQueryResponse,
  ExperimentClusterHealthQueryResponse,
  ExperimentAggregateUnitsQueryParams,
  ContextualBanditSrmQueryParams,
  ContextualBanditSrmQueryResponse,
  InterleavingMetricQueryParams,
  InterleavingMetricQueryResponse,
  ExperimentDimension,
  ExternalIdCallback,
  DimensionSlicesQueryResponse,
  DimensionSlicesQueryParams,
  ExperimentFactMetricsQueryParams,
  ExperimentFactMetricsQueryResponse,
  MetricAnalysisParams,
  MetricAnalysisQueryResponse,
  MetricAnalysisQueryResponseRow,
  TrackedEventData,
  AutoMetricTrackedEvent,
  AutoMetricToCreate,
  DropTableQueryResponse,
  DropTableQueryParams,
  TestQueryParams,
  ColumnTopValuesParams,
  ColumnTopValuesResponse,
  PopulationMetricQueryParams,
  PopulationFactMetricsQueryParams,
  VariationPeriodWeight,
  DataType,
  IncrementalWithNoOutputQueryResponse,
  CreateExperimentIncrementalUnitsQueryParams,
  UpdateExperimentIncrementalUnitsQueryParams,
  DropOldIncrementalUnitsQueryParams,
  AlterNewIncrementalUnitsQueryParams,
  ExperimentExposuresQueryParams,
  ExperimentExposuresQueryResponse,
  FeatureEvalDiagnosticsQueryParams,
  MaxTimestampIncrementalUnitsQueryParams,
  MaxTimestampMetricSourceQueryParams,
  CreateMetricSourceTableQueryParams,
  InsertMetricSourceDataQueryParams,
  DimensionColumnData,
  DropMetricSourceCovariateTableQueryParams,
  MaxTimestampQueryResponse,
  ExperimentFactMetricsQueryResponseRows,
  IncrementalRefreshStatisticsQueryParams,
  FeatureEvalDiagnosticsQueryResponse,
  UserExperimentExposuresQueryParams,
  UserExperimentExposuresQueryResponse,
  InsertMetricSourceCovariateDataQueryParams,
  InsertMetricSourceCovariateFromAggregatedFactTableQueryParams,
  CreateMetricSourceCovariateTableQueryParams,
  CreateAggregatedFactTableQueryParams,
  InsertAggregatedFactTableDataQueryParams,
  AggregatedFactTableMaxTimestampQueryParams,
  DropAggregatedFactTableQueryParams,
  PipelineIntegration,
  ResolvedExposureQuery,
  FactMetricData,
} from "shared/types/integrations";
import { MetricInterface, MetricType } from "shared/types/metric";
import {
  DataSourceProperties,
  SchemaFormatConfig,
  DataSourceInterface,
  AutoFactTableSchemas,
  SchemaFormat,
} from "shared/types/datasource";
import {
  ExperimentSnapshotSettings,
  SnapshotBanditSettings,
  SnapshotSettingsVariation,
} from "shared/types/experiment-snapshot";
import {
  FactMetricInterface,
  MetricQuantileSettings,
} from "shared/types/fact-table";
import {
  ExplorationConfig,
  ResolvedExplorationPopulation,
} from "shared/validators";
import {
  AdditionalQueryMetadata,
  QueryStatistics,
  QueryType,
  RunQueryMetadata,
} from "shared/types/query";
import { conversionWindowToSeconds } from "shared/funnels";
import {
  getErrorMessage,
  MissingDatasourceParamsError,
} from "back-end/src/util/errors";
import { logger } from "back-end/src/util/logger";
import { getWarehouseErrorCode } from "back-end/src/util/integration";
import { ReqContext } from "back-end/types/request";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import {
  assertReadOnlySqlTemplate,
  compileSqlTemplate,
} from "back-end/src/util/sql";
import { formatInformationSchema } from "back-end/src/util/informationSchemas";
import { FactTableMap } from "back-end/src/models/FactTableModel";
import { ReqContextClass } from "back-end/src/services/context";
import { addCaseWhenTimeFilter } from "back-end/src/integrations/sql/clauses/add-case-when-time-filter";
import { getAutoGeneratedMetricSqlQuery as getAutoGeneratedMetricSqlQueryFromSql } from "back-end/src/integrations/sql/queries/auto-generated-metric-sql-query";
import { getAlterNewIncrementalUnitsQuery } from "back-end/src/integrations/sql/queries/alter-new-incremental-units-query";
import { getBanditVariationPeriodWeights as getBanditVariationPeriodWeightsFromSql } from "back-end/src/integrations/sql/clauses/bandit-variation-period-weights";
import {
  getColumnsTopValuesQuery,
  parseColumnTopValuesRows,
} from "back-end/src/integrations/sql/queries/columns-top-values-query";
import { castToTimestamp } from "back-end/src/integrations/sql/primitives/cast-to-timestamp";
import {
  funnelStepTimestampColumn,
  funnelStepArrayColumn,
  funnelStepResolvedTsColumn,
} from "back-end/src/integrations/sql/fact-metrics/funnel-columns";
import {
  compoundComponentColumn,
  compoundCovariateComponentColumn,
} from "back-end/src/integrations/sql/fact-metrics/compound-columns";
import {
  getFunnelResolutionCTEs,
  type FunnelMetricForResolution,
} from "back-end/src/integrations/sql/ctes/funnel-resolution-cte";
import { getFlattenedUnitMetricsCTE } from "back-end/src/integrations/sql/ctes/flattened-unit-metrics-cte";
import { getDimensionCTE } from "back-end/src/integrations/sql/ctes/dimension-cte";
import { getClusterRollupCTE } from "back-end/src/integrations/sql/ctes/cluster-rollup-cte";
import { getDimensionCol } from "back-end/src/integrations/sql/columns/dimension-col";
import { getDimensionInStatement } from "back-end/src/integrations/sql/fact-metrics/dimension-in-statement";
import { getDimensionSlicesQuery as getDimensionSlicesQueryFromSql } from "back-end/src/integrations/sql/queries/dimension-slices-query";
import {
  broadcastDimensionToGlobalFirstExposure,
  getDimensionValuePerUnit,
} from "back-end/src/integrations/sql/fact-metrics/dimension-value-per-unit";
import { getUnitDimensionChain } from "back-end/src/integrations/sql/fact-metrics/timed-unit-dimension-value";
import { getDropMetricSourceCovariateTableQuery } from "back-end/src/integrations/sql/queries/drop-metric-source-covariate-table-query";
import { getCreateAggregatedFactTableQuery } from "back-end/src/integrations/sql/queries/create-aggregated-fact-table-query";
import { getInsertAggregatedFactTableDataQuery } from "back-end/src/integrations/sql/queries/insert-aggregated-fact-table-data-query";
import { getAggregatedFactTableMaxTimestampQuery } from "back-end/src/integrations/sql/queries/aggregated-fact-table-max-timestamp-query";
import { getDropAggregatedFactTableQuery } from "back-end/src/integrations/sql/queries/drop-aggregated-fact-table-query";
import { getDropOldIncrementalUnitsQuery } from "back-end/src/integrations/sql/queries/drop-old-incremental-units-query";
import { getDropUnitsTableQuery } from "back-end/src/integrations/sql/queries/drop-units-table-query";
import { encodeMetricIdForColumnName } from "back-end/src/integrations/sql/fact-metrics/encode-metric-id-for-column-name";
import { getExperimentAggregateUnitsQuery as getExperimentAggregateUnitsQueryFromSql } from "back-end/src/integrations/sql/queries/experiment-aggregate-units-query";
import { getExperimentClusterHealthQuery as getExperimentClusterHealthQueryFromSql } from "back-end/src/integrations/sql/queries/experiment-cluster-health-query";
import {
  getConsistentClusterJoin,
  getSingleClusterPerUnitCondition,
  MULTIPLE_CLUSTER_SENTINEL,
} from "back-end/src/integrations/sql/clauses/cluster-assignment-filter";
import { getSwitchbackPeriodClauses } from "back-end/src/integrations/sql/clauses/switchback-period";
import { getContextualBanditSrmQuery as getContextualBanditSrmQueryFromSql } from "back-end/src/integrations/sql/queries/contextual-bandit-srm-query";
import { getInterleavingMetricQuery as getInterleavingMetricQueryFromSql } from "back-end/src/integrations/sql/queries/interleaving-metric-query";
import { getExperimentEndDate } from "back-end/src/integrations/sql/dates/experiment-end-date";
import { getExperimentFactMetricStatisticsCTE } from "back-end/src/integrations/sql/ctes/experiment-fact-metric-statistics-cte";
import { getSwitchbackStatisticsFactMetricCTE } from "back-end/src/integrations/sql/ctes/switchback-statistics-fact-metric-cte";
import { getExperimentFactMetricsQuery as getExperimentFactMetricsQueryFromSql } from "back-end/src/integrations/sql/queries/experiment-fact-metrics-query";
import { getSnapshotMetricQuery as buildSnapshotMetricQuerySql } from "back-end/src/integrations/sql/queries/snapshot-metric-query";
import { getExperimentResultsQuery } from "back-end/src/integrations/sql/queries/experiment-results-query";
import { getExperimentUnitsQuery as buildExperimentUnitsQuerySql } from "back-end/src/integrations/sql/queries/experiment-units-query";
import { getFactMetricCTE } from "back-end/src/integrations/sql/ctes/fact-metric-cte";
import { getExperimentExposuresQuery as getExperimentExposuresQueryFromSql } from "back-end/src/integrations/sql/queries/experiment-exposures-query";
import { getFeatureEvalDiagnosticsQuery as getFeatureEvalDiagnosticsQueryFromSql } from "back-end/src/integrations/sql/queries/feature-eval-diagnostics-query";
import { getFilterColumnsClause } from "back-end/src/integrations/sql/clauses/filter-columns-clause";
import { getFreeFormQuery } from "back-end/src/integrations/sql/queries/free-form-query";
import { getIdentitiesCTE } from "back-end/src/integrations/sql/ctes/identities-cte";
import { getQuantileSketchGridColumns as getQuantileSketchGridColumnsFromSql } from "back-end/src/integrations/sql/columns/quantile-sketch-grid-columns";
import { getMetricAnalysisQuery as buildMetricAnalysisQuerySql } from "back-end/src/integrations/sql/queries/metric-analysis-query";
import { getMetricSourceTableSchema } from "back-end/src/integrations/sql/fact-metrics/metric-source-table-schema";
import { resolveClusterMetricGrain } from "back-end/src/integrations/sql/fact-metrics/cluster-metric-grain";
import { getMetricSourceCovariateTableColumnDefinitions } from "back-end/src/integrations/sql/fact-metrics/metric-source-covariate-table-schema";
import { getInsertMetricSourceCovariateDataLegacyQuery } from "back-end/src/integrations/sql/queries/insert-metric-source-covariate-data-legacy-query";
import { getInsertMetricSourceCovariateFromAggregatedFactTableQuery } from "back-end/src/integrations/sql/queries/insert-metric-source-covariate-from-aggregated-fact-table-query";
import { getMetricValueQuery as buildMetricValueQuerySql } from "back-end/src/integrations/sql/queries/metric-value-query";
import { getPastExperimentQuery as buildPastExperimentQuerySql } from "back-end/src/integrations/sql/queries/past-experiment-query";
import { getPipelineValidationInsertQuery } from "back-end/src/integrations/sql/queries/pipeline-validation-insert-query";
import { getPowerPopulationCTEs } from "back-end/src/integrations/sql/ctes/power-population-ctes";
import { processActivationMetric } from "back-end/src/integrations/sql/processing/process-activation-metric";
import { processDimensions } from "back-end/src/integrations/sql/processing/process-dimensions";
import { parseExperimentFactMetricsParams } from "back-end/src/integrations/sql/fact-metrics/parse-experiment-fact-metrics-params";
import { processExperimentFactMetricsQueryRows as processExperimentFactMetricsQueryRowsFromSql } from "back-end/src/integrations/sql/processing/process-experiment-fact-metrics-query-rows";
import { getQuantileBoundsFromQueryResponse } from "back-end/src/integrations/sql/columns/quantile-bounds-from-query-response";
import { getSampleUnitsCTE } from "back-end/src/integrations/sql/ctes/sample-units-cte";
import { getSegmentCTE } from "back-end/src/integrations/sql/ctes/segment-cte";
import { toTimestampWithMs } from "back-end/src/integrations/sql/primitives/to-timestamp-with-ms";
import {
  afterWatermark,
  beforeWatermark,
} from "back-end/src/integrations/sql/primitives/watermark";
import { getUserExperimentExposuresQuery as getUserExperimentExposuresQueryFromSql } from "back-end/src/integrations/sql/queries/user-experiment-exposures-query";
export { MAX_ROWS_UNIT_AGGREGATE_QUERY } from "back-end/src/services/experimentQueries/constants";
export { MAX_ROWS_PAST_EXPERIMENTS_QUERY } from "back-end/src/integrations/sql/queries/past-experiment-query";
export const TEST_QUERY_SQL = "SELECT 1";

const supportedEventTrackers: Record<AutoFactTableSchemas, true> = {
  segment: true,
  rudderstack: true,
  amplitude: true,
};

const getDateLimitStart = (start?: Date) =>
  start
    ? formatDate(start, "yyyy-MM-dd")
    : `{{date startDateISO "yyyy-MM-dd"}}`;

/**
 * Column names consumed/transformed by funnel resolution CTEs. These are
 * excluded from the passthrough list so they don't flow into the terminal
 * table twice.
 */
function getFunnelWorkingColumns(
  funnelMetrics: FunnelMetricForResolution[],
  filterFactTableId?: string,
): Set<string> {
  return new Set(
    funnelMetrics.flatMap(({ metric, alias }) =>
      (metric.funnelSettings?.steps ?? []).flatMap((step, stepIndex) => {
        if (filterFactTableId && step.factTableId !== filterFactTableId)
          return [];
        return [
          stepIndex === 0
            ? funnelStepResolvedTsColumn(alias, 0)
            : funnelStepArrayColumn(alias, stepIndex),
        ];
      }),
    ),
  );
}

/**
 * Columns the funnel resolution CTEs must carry through unchanged — base
 * identity columns, non-funnel metric values, and optionally covariates.
 */
function getFunnelPassthroughColumns({
  baseIdType,
  dimensionCols,
  includeVariationAndDimensions,
  metricData,
  covariatePairs,
  sourceIndex,
}: {
  baseIdType: string;
  dimensionCols: { alias: string }[];
  includeVariationAndDimensions: boolean;
  metricData: FactMetricData[];
  /** Only the metric columns hosted by this source; `null` for every source. */
  sourceIndex: number | null;
  covariatePairs?: {
    data: FactMetricData;
    includeNumerator: boolean;
    includeDenominator: boolean;
  }[];
}): string[] {
  const cols: string[] = [baseIdType];
  if (includeVariationAndDimensions) {
    cols.push("variation", ...dimensionCols.map((d) => d.alias));
  }
  cols.push("first_exposure_timestamp");
  const inSource = (index: number) =>
    sourceIndex === null || index === sourceIndex;
  for (const data of metricData) {
    if (isFactFunnelMetric(data.metric)) continue;
    if (isFactCompoundMetric(data.metric)) {
      const hasCovariate = covariatePairs
        ? covariatePairs.some((p) => p.data === data)
        : data.regressionAdjusted;
      data.compoundComponentSourceIndices.forEach((componentSource, k) => {
        if (!inSource(componentSource)) return;
        cols.push(compoundComponentColumn(data.alias, k));
        if (hasCovariate) {
          cols.push(compoundCovariateComponentColumn(data.alias, k));
        }
      });
      continue;
    }
    if (inSource(data.numeratorSourceIndex)) {
      cols.push(`${data.alias}_value`);
      if (data.quantileMetric === "event") cols.push(`${data.alias}_n_events`);
    }
    if (data.ratioMetric && inSource(data.denominatorSourceIndex)) {
      cols.push(`${data.alias}_denominator`);
    }
  }
  if (covariatePairs) {
    for (const {
      data,
      includeNumerator,
      includeDenominator,
    } of covariatePairs) {
      if (includeNumerator) cols.push(`${data.alias}_covariate_value`);
      if (includeDenominator) cols.push(`${data.alias}_covariate_denominator`);
    }
  }
  return cols;
}

/** Compound components (by index) whose events live in source `sourceIndex`. */
function compoundComponentsForSource(
  data: FactMetricData,
  sourceIndex: number,
): number[] {
  return data.compoundComponentSourceIndices.flatMap((componentSource, k) =>
    componentSource === sourceIndex ? [k] : [],
  );
}

const MAX_LOG_ERROR_LENGTH = 100;

// Parse a single numeric column from a raw query row, omitting absent ones
function parseFloatField(
  row: Record<string, unknown>,
  field: string,
): Record<string, number> {
  return row[field] !== undefined
    ? { [field]: parseFloat(row[field] as string) || 0 }
    : {};
}

type QueryLogOutcome =
  | { rowsReturned: number; statistics?: QueryStatistics }
  | { error: string; errorCode?: string };

export default abstract class SqlIntegration
  implements SourceIntegrationInterface, PipelineIntegration
{
  datasource: DataSourceInterface;
  context: ReqContext;
  // Metadata set by the individual query runners
  additionalMetadata?: AdditionalQueryMetadata;
  decryptionError: boolean;
  // eslint-disable-next-line
  params: any;
  abstract setParams(encryptedParams: string): void;
  abstract runQuery(
    sql: string,
    setExternalId: ExternalIdCallback | undefined,
    metadata: RunQueryMetadata,
  ): Promise<QueryResponse>;
  // Chunks of rows as they arrive, then returns the query's statistics if the
  // warehouse reports them. The caller stopping this iterator ends the query.
  // No external id is registered, so another request cannot cancel it.
  // Rows are raw: unlike runQuery, nothing normalizes their values (such as
  // Managed Warehouse datetimes).
  streamQuery?(
    sql: string,
    metadata: RunQueryMetadata,
  ): AsyncGenerator<Record<string, unknown>[], QueryStatistics | undefined>;
  getSqlDialect(): SqlDialect {
    const dialect = getDataSourceSqlDialect(this.datasource.type);
    if (!dialect) {
      throw new Error(`${this.datasource.type} is not a SQL Data Source`);
    }
    return dialect;
  }

  constructor(context: ReqContextClass, datasource: DataSourceInterface) {
    this.wrapRunQuery();
    this.wrapStreamQuery();
    this.datasource = datasource;
    this.context = context;
    this.decryptionError = false;
    try {
      this.setParams(datasource.params);
    } catch (e) {
      this.params = {};
      this.decryptionError = true;
    }
  }

  // Same checks and query-log row for runQuery and streamQuery.
  private gateQuery(sql: string, metadata: RunQueryMetadata): RunQueryMetadata {
    if (isMultiStatementSQL(sql, getSqlStringRules(this.getSqlDialect()))) {
      throw new Error("Multi-statement queries are not supported");
    }
    return {
      ...metadata,
      userId: this.context.actingUserId,
      userName: this.context.actingUserName,
      ...this.additionalMetadata,
    };
  }

  private wrapRunQuery() {
    const originalRunQuery = this.runQuery;
    this.runQuery = async (
      sql: string,
      setExternalId: ExternalIdCallback | undefined,
      metadata: RunQueryMetadata,
    ) => {
      metadata = this.gateQuery(sql, metadata);
      const startedAt = new Date();
      let externalId: string | undefined;
      try {
        const response = await originalRunQuery.call(
          this,
          sql,
          async (id, idMetadata) => {
            externalId = id;
            await setExternalId?.(id, idMetadata);
          },
          metadata,
        );
        void this.recordQueryLog(metadata, startedAt, externalId, {
          rowsReturned: response.rows.length,
          statistics: response.statistics,
        });
        return response;
      } catch (e) {
        void this.recordQueryLog(metadata, startedAt, externalId, {
          error: getErrorMessage(e),
          errorCode: getWarehouseErrorCode(e),
        });
        throw e;
      }
    };
  }

  private wrapStreamQuery() {
    const original = this.streamQuery;
    if (!original) return;
    this.streamQuery = (sql, metadata) =>
      this.streamRows(original, sql, metadata);
  }

  private async *streamRows(
    original: NonNullable<SqlIntegration["streamQuery"]>,
    sql: string,
    metadata: RunQueryMetadata,
  ): AsyncGenerator<Record<string, unknown>[], QueryStatistics | undefined> {
    const stamped = this.gateQuery(sql, metadata);
    const startedAt = new Date();
    // Stays as is when the caller stops reading early, which ends the query.
    let outcome: QueryLogOutcome = {
      error: "The query was stopped before it finished.",
    };
    const rows = original.call(this, sql, stamped);
    let rowsReturned = 0;
    try {
      // Counted as they pass, so the log has the same fields as runQuery's.
      for (;;) {
        const next = await rows.next();
        if (next.done) {
          outcome = { rowsReturned, statistics: next.value };
          return next.value;
        }
        rowsReturned += next.value.length;
        yield next.value;
      }
    } catch (e) {
      outcome = {
        error: getErrorMessage(e),
        errorCode: getWarehouseErrorCode(e),
      };
      throw e;
    } finally {
      // Ends the warehouse query when the caller stopped reading early; does
      // nothing once it finished or failed.
      await rows.return(undefined);
      void this.recordQueryLog(stamped, startedAt, undefined, outcome);
    }
  }

  // One row per warehouse query; not awaited, so it never delays or fails the query
  private async recordQueryLog(
    metadata: RunQueryMetadata,
    startedAt: Date,
    externalId: string | undefined,
    outcome: QueryLogOutcome,
  ) {
    const succeeded = "error" in outcome ? undefined : outcome;
    try {
      await this.context.models.queryLogs.create({
        datasource: this.datasource.id,
        datasourceType: this.datasource.type,
        // A few integration-internal callers still omit metadata
        queryType: metadata.queryType || "unknown",
        status: "error" in outcome ? "failed" : "succeeded",
        startedAt,
        durationMs: Date.now() - startedAt.getTime(),
        externalId,
        queryId: metadata.queryId,
        experimentId: metadata.experimentId,
        factTableIds: metadata.factTableIds,
        snapshotTriggeredBy: metadata.snapshotTriggeredBy,
        snapshotType: metadata.snapshotType,
        userId: metadata.userId || undefined,
        rowsReturned: succeeded?.rowsReturned,
        statistics: succeeded?.statistics,
        // Just enough for a short preview in the UI
        error:
          "error" in outcome
            ? outcome.error.slice(0, MAX_LOG_ERROR_LENGTH)
            : undefined,
        errorCode: "error" in outcome ? outcome.errorCode : undefined,
      });
    } catch (e) {
      logger.warn(e, `Failed to record query log for ${this.datasource.id}`);
    }
  }

  setAdditionalQueryMetadata(additionalQueryMetadata: AdditionalQueryMetadata) {
    this.additionalMetadata = additionalQueryMetadata;
  }

  getSourceProperties(): DataSourceProperties {
    return {
      queryLanguage: "sql",
      metricCaps: true,
      segments: true,
      dimensions: true,
      exposureQueries: true,
      separateExperimentResultQueries: true,
      hasSettings: true,
      userIds: true,
      experimentSegments: true,
      activationDimension: true,
      pastExperiments: true,
      supportsInformationSchema: this.supportsInformationSchema(),
      supportsAutoGeneratedMetrics: this.isAutoGeneratingMetricsSupported(),
      supportsWritingTables: this.isWritingTablesSupported(),
      dropUnitsTable: this.dropUnitsTable(),
      hasQuantileTesting: this.hasQuantileTesting(),
      hasEfficientPercentiles: this.hasEfficientPercentile(),
      canGroupPercentileCappedMetrics: this.canGroupPercentileCappedMetrics(),
      hasCountDistinctHLL: this.getSqlDialect().hasCountDistinctHLL(),
      hasQuantileSketch: this.hasQuantileSketch(),
      hasIncrementalRefresh: this.canRunIncrementalRefreshQueries(),
      hasArrayQuantileGrid: this.getSqlDialect().hasArrayQuantileGrid(),
      streamsQueryResults: !!this.streamQuery,
      maxColumns: 1000,
    };
  }

  canRunIncrementalRefreshQueries(): boolean {
    return PIPELINE_MODE_SUPPORTED_DATA_SOURCE_TYPES["incremental"].includes(
      this.datasource.type,
    );
  }

  async testConnection(): Promise<boolean> {
    await this.runQuery(TEST_QUERY_SQL, undefined, {
      queryType: "connectionTest",
    });
    return true;
  }

  isAutoGeneratingFactTablesSupported(): boolean {
    if (
      this.datasource.settings.schemaFormat &&
      supportedEventTrackers[
        this.datasource.settings.schemaFormat as AutoFactTableSchemas
      ]
    ) {
      return true;
    }
    return false;
  }

  // Currently, if auto generating fact tables is supported, so is generating auto metrics
  isAutoGeneratingMetricsSupported(): boolean {
    return this.isAutoGeneratingFactTablesSupported();
  }

  schemaFormatisAutoFactTablesSchemas(
    schemaFormat: SchemaFormat,
  ): schemaFormat is AutoFactTableSchemas {
    return (
      supportedEventTrackers[schemaFormat as AutoFactTableSchemas] || false
    );
  }

  supportsInformationSchema(): boolean {
    return true;
  }

  isWritingTablesSupported(): boolean {
    return false;
  }

  dropUnitsTable(): boolean {
    return false;
  }

  requiresDatabase = true;
  requiresSchema = true;
  escapePathCharacter: string | null = null;
  // Characters, besides letters, digits and underscores, that this warehouse
  // reads as part of a name written without quotes.
  protected unquotedNameCharacters = "";
  // True when this warehouse reads a backslash inside a string as a backslash,
  // whatever its settings.
  protected backslashIsLiteralInStrings = false;
  columnNamesAreCaseSensitive = false;

  ensureMaxLimit(sql: string, limit: number): string {
    return ensureLimit(sql, limit, getSqlStringRules(this.getSqlDialect()));
  }

  getCurrentTimestamp(): string {
    return this.getSqlDialect().getCurrentTimestamp();
  }

  hasQuantileTesting(): boolean {
    return true;
  }
  hasEfficientPercentile(): boolean {
    return true;
  }
  canGroupPercentileCappedMetrics(): boolean {
    return true;
  }
  hasQuantileSketch(): boolean {
    return false;
  }
  getPastExperimentQuery(params: PastExperimentQueryParams): string {
    return buildPastExperimentQuerySql(
      this.getSqlDialect(),
      params.exposureQuery,
      params.identifierTypes,
      params.from,
      new Date(),
    );
  }
  async runPastExperimentQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<PastExperimentQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      query,
      setExternalId,
      queryMetadata,
    );

    return {
      rows: rows.map((row) => {
        return {
          exposure_query: row.exposure_query,
          identifier_type: row.identifier_type,
          experiment_id: row.experiment_id,
          experiment_name: row.experiment_name,
          variation_id: row.variation_id ?? "",
          variation_name: row.variation_name,
          users: parseIntWithDefault(row.users, 0),
          end_date: getValidDate(row.end_date).toISOString(),
          start_date: getValidDate(row.start_date).toISOString(),
          latest_data: getValidDate(row.latest_data).toISOString(),
        };
      }),
      statistics: statistics,
    };
  }

  getMetricValueQuery(params: MetricValueParams): string {
    return buildMetricValueQuerySql(
      this.getSqlDialect(),
      this.datasource,
      params,
    );
  }

  getMetricAnalysisQuery(
    metric: FactMetricInterface,
    params: Omit<MetricAnalysisParams, "metric">,
  ): string {
    return buildMetricAnalysisQuerySql(
      this.getSqlDialect(),
      this.datasource,
      metric,
      params,
    );
  }

  async runMetricAnalysisQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<MetricAnalysisQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      query,
      setExternalId,
      queryMetadata,
    );

    function parseUnitsBinData(
      // eslint-disable-next-line
      row: Record<string, any>,
    ): Partial<MetricAnalysisQueryResponseRow> {
      const data: Record<string, number> = {};

      for (let i = 0; i < DEFAULT_METRIC_HISTOGRAM_BINS; i++) {
        const key = `units_bin_${i}`;
        const parsed = parseFloat(row[key]);
        if (parsed) {
          data[key] = parsed;
        }
      }

      return data as Partial<MetricAnalysisQueryResponseRow>;
    }

    return {
      rows: rows.map((row) => {
        const {
          date,
          data_type,
          units,
          capped,
          main_sum,
          main_sum_squares,
          denominator_sum,
          denominator_sum_squares,
          main_denominator_sum_product,
          value_min,
          value_max,
        } = row;

        const ret: MetricAnalysisQueryResponseRow = {
          date: date ? getValidDate(date).toISOString() : "",
          data_type: data_type ?? "",
          capped: (capped ?? "uncapped") == "capped",
          units: parseFloat(units) || 0,
          main_sum: parseFloat(main_sum) || 0,
          main_sum_squares: parseFloat(main_sum_squares) || 0,
          denominator_sum: parseFloat(denominator_sum) || 0,
          denominator_sum_squares: parseFloat(denominator_sum_squares) || 0,
          main_denominator_sum_product:
            parseFloat(main_denominator_sum_product) || 0,

          value_min: parseFloat(value_min) || 0,
          value_max: parseFloat(value_max) || 0,
          ...(parseFloat(row.bin_width) && {
            bin_width: parseFloat(row.bin_width),
          }),
          ...parseUnitsBinData(row),
        };
        return ret;
      }),
      statistics: statistics,
    };
  }

  async runPopulationFactMetricsQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentFactMetricsQueryResponse> {
    return this.runExperimentFactMetricsQuery(
      query,
      setExternalId,
      queryMetadata,
    );
  }

  processExperimentFactMetricsQueryRows(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rows: Record<string, any>[],
  ): Promise<ExperimentFactMetricsQueryResponseRows> {
    return processExperimentFactMetricsQueryRowsFromSql(rows);
  }

  async runExperimentFactMetricsQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentFactMetricsQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      query,
      setExternalId,
      queryMetadata,
    );
    return {
      rows: await this.processExperimentFactMetricsQueryRows(rows),
      statistics: statistics,
    };
  }

  async runPopulationMetricQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentMetricQueryResponse> {
    return this.runSnapshotMetricQuery(query, setExternalId, queryMetadata);
  }

  async runSnapshotMetricQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentMetricQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      query,
      setExternalId,
      queryMetadata,
    );

    // Helper function to parse non-float fields (cap values)
    const parseNonFloatField = (
      row: Record<string, unknown>,
      field: string,
    ): Record<string, unknown> => {
      return row[field] !== undefined ? { [field]: row[field] } : {};
    };

    return {
      rows: rows.map((row) => {
        const dimensionData: Record<string, string> = {};
        Object.entries(row)
          .filter(([key, _]) => key.startsWith("dim_") || key === "dimension")
          .forEach(([key, value]) => {
            dimensionData[key] = value;
          });
        // Build result object by processing all field types
        const result: ExperimentMetricQueryResponseRows[number] = {
          variation: row.variation ?? "",
          ...dimensionData,
          users: parseIntWithDefault(row.users, 0),
          count: parseIntWithDefault(row.users, 0),
          main_sum: parseFloat(row.main_sum as string) || 0,
          main_sum_squares: parseFloat(row.main_sum_squares as string) || 0,
        };

        // Quantile case
        if (row.quantile !== undefined) {
          result.quantile = parseFloat(row.quantile as string) || 0;
          Object.assign(result, getQuantileBoundsFromQueryResponse(row, ""));
        }

        Object.assign(
          result,
          // Ratio case
          parseFloatField(row, "denominator_sum"),
          parseFloatField(row, "denominator_sum_squares"),
          parseFloatField(row, "main_denominator_sum_product"),
          // CUPED case
          parseFloatField(row, "covariate_sum"),
          parseFloatField(row, "covariate_sum_squares"),
          parseFloatField(row, "main_covariate_sum_product"),
          // Ratio CUPED case
          parseFloatField(row, "denominator_pre_sum"),
          parseFloatField(row, "denominator_pre_sum_squares"),
          parseFloatField(row, "main_post_denominator_pre_sum_product"),
          parseFloatField(row, "main_pre_denominator_post_sum_product"),
          parseFloatField(row, "main_pre_denominator_pre_sum_product"),
          parseFloatField(row, "denominator_post_denominator_pre_sum_product"),
          // Capping case
          parseNonFloatField(row, "main_cap_value"),
          parseNonFloatField(row, "denominator_cap_value"),
          // Bandits case
          parseFloatField(row, "theta"),
          // Uncapped main case
          parseFloatField(row, "main_sum_uncapped"),
          parseFloatField(row, "main_sum_squares_uncapped"),
          // Uncapped ratio case
          parseFloatField(row, "denominator_sum_uncapped"),
          parseFloatField(row, "denominator_sum_squares_uncapped"),
          parseFloatField(row, "main_denominator_sum_product_uncapped"),
          // Uncapped CUPED case
          parseFloatField(row, "covariate_sum_uncapped"),
          parseFloatField(row, "covariate_sum_squares_uncapped"),
          parseFloatField(row, "main_covariate_sum_product_uncapped"),
          // Uncapped CUPED ratio case
          parseFloatField(row, "denominator_pre_sum_uncapped"),
          parseFloatField(row, "denominator_pre_sum_squares_uncapped"),
          parseFloatField(
            row,
            "main_post_denominator_pre_sum_product_uncapped",
          ),
          parseFloatField(
            row,
            "main_pre_denominator_post_sum_product_uncapped",
          ),
          parseFloatField(row, "main_pre_denominator_pre_sum_product_uncapped"),
          parseFloatField(
            row,
            "denominator_post_denominator_pre_sum_product_uncapped",
          ),
        );
        return result;
      }),
      statistics: statistics,
    };
  }

  async runExperimentAggregateUnitsQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentAggregateUnitsQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      query,
      setExternalId,
      queryMetadata,
    );
    return {
      rows: rows.map((row) => {
        return {
          variation: row.variation ?? "",
          units: parseFloat(row.units) || 0,
          dimension_value: row.dimension_value ?? "",
          dimension_name: row.dimension_name ?? "",
        };
      }),
      statistics: statistics,
    };
  }

  async runExperimentClusterHealthQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentClusterHealthQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      query,
      setExternalId,
      queryMetadata,
    );
    return {
      rows: rows.map((row) => {
        return {
          kind: row.kind ?? "",
          cluster_id: row.cluster_id ?? "",
          variation: row.variation ?? "",
          metric_a: parseFloat(row.metric_a) || 0,
          metric_b: parseFloat(row.metric_b) || 0,
        };
      }),
      statistics: statistics,
    };
  }

  async runInterleavingMetricQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<InterleavingMetricQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      query,
      setExternalId,
      queryMetadata,
    );
    return {
      rows: rows.map((row) =>
        Object.keys(row).reduce<Record<string, number>>(
          (out, field) => Object.assign(out, parseFloatField(row, field)),
          {},
        ),
      ),
      statistics,
    };
  }

  async runContextualBanditSrmQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ContextualBanditSrmQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      query,
      setExternalId,
      queryMetadata,
    );
    return {
      rows: rows.map((row) => ({
        row_type: row.row_type === "cell" ? "cell" : "summary",
        statistic: parseFloat(row.statistic) || 0,
        degrees_of_freedom: parseInt(row.degrees_of_freedom, 10) || 0,
        bandit_version:
          (row.bandit_version ?? null) !== null ? `${row.bandit_version}` : "",
        leaf_id: (row.leaf_id ?? null) !== null ? `${row.leaf_id}` : "",
        variation: (row.variation ?? null) !== null ? `${row.variation}` : "",
        observed: parseFloat(row.observed) || 0,
        expected: parseFloat(row.expected) || 0,
        multiple_exposures: parseInt(row.multiple_exposures, 10) || 0,
      })),
      statistics,
    };
  }

  async runExperimentUnitsQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentUnitsQueryResponse> {
    return await this.runQuery(query, setExternalId, queryMetadata);
  }

  async runMetricValueQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<MetricValueQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      query,
      setExternalId,
      queryMetadata,
    );

    return {
      rows: rows.map((row) => {
        const { date, count, main_sum, main_sum_squares } = row;

        const ret: MetricValueQueryResponseRow = {
          date: date ? getValidDate(date).toISOString() : "",
          count: parseFloat(count) || 0,
          main_sum: parseFloat(main_sum) || 0,
          main_sum_squares: parseFloat(main_sum_squares) || 0,
        };

        return ret;
      }),
      statistics: statistics,
    };
  }

  //Test the validity of a query as cheaply as possible
  getTestValidityQuery(
    query: string,
    testDays?: number,
    templateVariables?: TemplateVariables,
    timestampColumn?: string,
  ): string {
    // Every SQL data source reports its output columns without returning any
    // rows, so validate against the schema rather than reading data
    return this.getTestQuery({
      query,
      templateVariables,
      testDays: testDays ?? DEFAULT_TEST_QUERY_DAYS,
      limit: 0,
      timestampColumn,
    });
  }

  getFreeFormQuery(sql: string, limit?: number): string {
    return getFreeFormQuery(this.getSqlDialect(), sql, limit);
  }

  getTestQuery(params: TestQueryParams): string {
    const { query, templateVariables, timestampColumn, notNullColumn } = params;
    const limit = params.limit ?? 5;
    const testDays = params.testDays ?? DEFAULT_TEST_QUERY_DAYS;
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - testDays);

    const dialect = this.getSqlDialect();

    if (timestampColumn && !/^[\w.]+$/.test(timestampColumn)) {
      throw new Error(`Invalid timestamp column: ${timestampColumn}`);
    }
    if (notNullColumn && !/^[\w.]+$/.test(notNullColumn)) {
      throw new Error(`Invalid column: ${notNullColumn}`);
    }
    const whereConditions: string[] = [];
    if (timestampColumn) {
      whereConditions.push(
        `${timestampColumn} >= ${dialect.toTimestamp(startDate)}`,
      );
    }
    if (notNullColumn) {
      whereConditions.push(`${notNullColumn} IS NOT NULL`);
    }
    const tableWhereClause = whereConditions.length
      ? `WHERE ${whereConditions.join(" AND ")}`
      : "";

    const limitedQuery = compileSqlTemplate(
      `WITH __table as (
        ${query}
      )
      ${dialect.selectStarLimit("__table", limit, tableWhereClause)}`,
      {
        startDate,
        templateVariables,
      },
      this.getSqlDialect(),
    );
    return format(limitedQuery, dialect.formatDialect);
  }

  async runTestQuery(
    sql: string,
    timestampCols: string[] | undefined,
    queryType: QueryType,
    /** Metadata only */
    factTableId: string | null,
  ): Promise<TestQueryResult> {
    const queryStartTime = Date.now();
    const results = await this.runQuery(sql, undefined, {
      queryType,
      ...(factTableId && { factTableIds: [factTableId] }),
    }).catch((e) => {
      // If the user forgets to include a timestamp column in their SQL
      // The error message from the db will be confusing, so make it more clear.
      for (const col of timestampCols ?? []) {
        if (e.message.includes(col)) {
          throw new Error(`The column '${col}' is required. ${e.message}`);
        }
      }
      throw e;
    });
    const queryEndTime = Date.now();
    const duration = queryEndTime - queryStartTime;

    if (timestampCols) {
      results.rows.forEach((row) => {
        timestampCols.forEach((col) => {
          if (row[col]) {
            row[col] = getValidDate(row[col]);
          }
        });
      });
    }

    return { results: results.rows, columns: results.columns, duration };
  }

  getDropUnitsTableQuery(params: DropTableQueryParams): string {
    return getDropUnitsTableQuery(params);
  }

  async runDropTableQuery(
    sql: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<DropTableQueryResponse> {
    const results = await this.runQuery(sql, setExternalId, queryMetadata);
    return results;
  }

  createUnitsTableOptions() {
    return "";
  }

  createTablePartitions(
    _columns: string[],
    _opts?: { partitionByDate?: boolean; partitionExpirationDays?: number },
  ) {
    return "";
  }

  getExperimentUnitsTableQueryFromCte(
    unitsTableFullName: string,
    cteSql: string,
  ): string {
    return format(
      `
      CREATE OR REPLACE TABLE ${unitsTableFullName}
      ${this.createUnitsTableOptions()}
      AS (
        WITH
        ${cteSql}
        SELECT * FROM __experimentUnits
      );
    `,
      this.getSqlDialect().formatDialect,
    );
  }

  getExperimentUnitsTableQuery(params: ExperimentUnitsQueryParams): string {
    if (!params.unitsTableFullName) {
      throw new Error("Units table full name is required");
    }

    const cteSql = this.getExperimentUnitsQuery(params);

    return this.getExperimentUnitsTableQueryFromCte(
      params.unitsTableFullName,
      cteSql,
    );
  }

  getPopulationMetricQuery(params: PopulationMetricQueryParams): string {
    const { factTableMap, segment, populationSettings } = params;
    // dimension date?
    const populationSQL = getPowerPopulationCTEs(this.getSqlDialect(), {
      settings: populationSettings,
      factTableMap,
      segment,
    });

    return this.getSnapshotMetricQuery({
      ...params,
      unitsSource: "otherQuery",
      unitsSql: populationSQL,
    });
  }

  getPopulationFactMetricsQuery(
    params: PopulationFactMetricsQueryParams,
  ): string {
    const { factTableMap, segment, populationSettings } = params;

    const populationSQL = getPowerPopulationCTEs(this.getSqlDialect(), {
      settings: populationSettings,
      factTableMap,
      segment,
    });
    return this.getExperimentFactMetricsQuery({
      ...params,
      unitsSource: "otherQuery",
      unitsSql: populationSQL,
    });
  }

  getExperimentUnitsQuery(params: ExperimentUnitsQueryParams): string {
    return buildExperimentUnitsQuerySql(
      this.getSqlDialect(),
      this.datasource,
      params,
    );
  }
  getBanditVariationPeriodWeights(
    banditSettings: SnapshotBanditSettings,
    variations: SnapshotSettingsVariation[],
  ): VariationPeriodWeight[] | undefined {
    return getBanditVariationPeriodWeightsFromSql(banditSettings, variations);
  }

  getExperimentAggregateUnitsQuery(
    params: ExperimentAggregateUnitsQueryParams,
  ): string {
    return getExperimentAggregateUnitsQueryFromSql(
      this.getSqlDialect(),
      this.datasource,
      params,
    );
  }

  getExperimentClusterHealthQuery(
    params: ExperimentAggregateUnitsQueryParams,
  ): string {
    return getExperimentClusterHealthQueryFromSql(
      this.getSqlDialect(),
      this.datasource,
      params,
    );
  }

  getContextualBanditSrmQuery(params: ContextualBanditSrmQueryParams): string {
    return getContextualBanditSrmQueryFromSql(this.getSqlDialect(), params);
  }

  getInterleavingMetricQuery(params: InterleavingMetricQueryParams): string {
    return getInterleavingMetricQueryFromSql(this.getSqlDialect(), params);
  }

  getDimensionSlicesQuery(params: DimensionSlicesQueryParams): string {
    return getDimensionSlicesQueryFromSql(this.getSqlDialect(), params);
  }

  async runDimensionSlicesQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<DimensionSlicesQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      query,
      setExternalId,
      queryMetadata,
    );
    return {
      rows: rows.map((row) => {
        return {
          dimension_value: row.dimension_value ?? "",
          dimension_name: row.dimension_name ?? "",
          units: parseIntWithDefault(row.units, 0),
          total_units: parseIntWithDefault(row.total_units, 0),
        };
      }),
      statistics: statistics,
    };
  }

  getUserExperimentExposuresQuery(
    params: UserExperimentExposuresQueryParams,
  ): string {
    return getUserExperimentExposuresQueryFromSql(
      this.getSqlDialect(),
      this.datasource,
      params,
    );
  }

  getFeatureEvalDiagnosticsQuery(
    params: FeatureEvalDiagnosticsQueryParams,
  ): string {
    return getFeatureEvalDiagnosticsQueryFromSql(
      this.getSqlDialect(),
      this.datasource,
      params,
    );
  }

  public async runUserExperimentExposuresQuery(
    query: string,
  ): Promise<UserExperimentExposuresQueryResponse> {
    const { rows, statistics } = await this.runQuery(query, undefined, {
      queryType: "userExposure",
    });

    // Check if SQL_ROW_LIMIT was reached
    const truncated = rows.length === SQL_ROW_LIMIT;

    return {
      rows: rows.map((row) => {
        return {
          timestamp: row.timestamp,
          experiment_id: row.experiment_id,
          variation_id: row.variation_id,
          ...row,
        };
      }),
      statistics,
      truncated,
    };
  }

  public async runFeatureEvalDiagnosticsQuery(
    query: string,
  ): Promise<FeatureEvalDiagnosticsQueryResponse> {
    const { rows, statistics } = await this.runQuery(query, undefined, {
      queryType: "featureEvalDiagnostics",
    });

    // Check if SQL_ROW_LIMIT was reached
    const truncated = rows.length === SQL_ROW_LIMIT;

    return {
      rows: rows.map((row) => {
        return {
          timestamp: row.timestamp,
          feature_key: row.feature_key,
          ...row,
        };
      }),
      statistics,
      truncated,
    };
  }

  getExperimentExposuresQuery(params: ExperimentExposuresQueryParams): string {
    return getExperimentExposuresQueryFromSql(this.getSqlDialect(), params);
  }

  // Rows are returned raw. shapeExposureRows() owns coercion and the split
  // between typed columns and the `extra` bag, so it stays unit-testable.
  async runExperimentExposuresQuery(
    query: string,
  ): Promise<ExperimentExposuresQueryResponse> {
    const { rows, statistics } = await this.runQuery(query, undefined, {
      queryType: "experimentExposures",
    });
    return { rows, statistics };
  }

  getExperimentFactMetricsQuery(
    params: ExperimentFactMetricsQueryParams,
  ): string {
    return getExperimentFactMetricsQueryFromSql(
      this.getSqlDialect(),
      this.datasource,
      params,
    );
  }

  getSnapshotMetricQuery(params: ExperimentMetricQueryParams): string {
    return buildSnapshotMetricQuerySql(
      this.getSqlDialect(),
      this.datasource,
      params,
    );
  }

  getExperimentResultsQuery(): string {
    return getExperimentResultsQuery();
  }
  async getExperimentResults(): Promise<ExperimentQueryResponses> {
    throw new Error("Not implemented");
  }

  getDefaultDatabase() {
    return "";
  }

  generateTablePath(
    tableName: string,
    schema?: string,
    database?: string,
    queryRequiresSchema?: boolean,
  ) {
    let path = "";
    // Add database if required
    if (this.requiresDatabase) {
      database = database || this.getDefaultDatabase();
      if (!database) {
        throw new MissingDatasourceParamsError(
          "No database provided. Please edit the connection settings and try again.",
        );
      }
      path += database + ".";
    }

    // Add schema if required
    if (this.requiresSchema || queryRequiresSchema) {
      if (!schema) {
        throw new MissingDatasourceParamsError(
          "No schema provided. Please edit the connection settings and try again.",
        );
      }
      path += schema + ".";
    }

    // Add table name
    path += tableName;
    return this.escapePathCharacter
      ? `${this.escapePathCharacter}${path}${this.escapePathCharacter}`
      : path;
  }

  protected informationSchemaTablePath = "information_schema.columns";

  // generateTablePath puts the database and schema into the path as given, so
  // a name that could end the path is rejected here.
  getInformationSchemaTable(schema?: string, database?: string): string {
    const quote = this.escapePathCharacter;
    const unquotedName = new RegExp(
      `^[\\p{L}\\p{N}_][\\p{L}\\p{M}\\p{N}_${this.unquotedNameCharacters}]*$`,
      "u",
    );
    const isSafe = (name: string) =>
      quote
        ? !name.includes(quote) && !name.includes("\\")
        : unquotedName.test(name);
    const inPath = [
      this.requiresDatabase && database,
      this.requiresSchema && schema,
    ];
    if (inPath.some((name) => name && !isSafe(name))) {
      throw new Error(
        quote
          ? `Database and schema names cannot contain ${quote} or a backslash`
          : "Database and schema names cannot contain spaces, quotes, or other special characters",
      );
    }
    return this.generateTablePath(
      this.informationSchemaTablePath,
      schema,
      database,
    );
  }

  getInformationSchemaWhereClause(): string {
    return "table_schema NOT IN ('information_schema')";
  }
  async getInformationSchema(): Promise<InformationSchema[]> {
    const sql = `
  SELECT
    table_name as table_name,
    table_catalog as table_catalog,
    table_schema as table_schema,
    count(column_name) as column_count
  FROM
    ${this.getInformationSchemaTable()}
    WHERE ${this.getInformationSchemaWhereClause()}
    GROUP BY table_name, table_schema, table_catalog`;

    const results = await this.runQuery(
      format(sql, this.getSqlDialect().formatDialect),
      undefined,
      { queryType: "informationSchema" },
    );

    if (!results.rows.length) {
      throw new Error(`No tables found.`);
    }

    return formatInformationSchema(results.rows as RawInformationSchema[]);
  }
  async estimateQueryCost(
    _sql: string,
  ): Promise<{ bytesProcessed: number; costEstimateUsd?: number }> {
    return { bytesProcessed: 0 };
  }

  // SQL condition on information_schema.columns matching partition columns
  getPartitionColumnCondition(): string | null {
    return null;
  }

  async getTableData(
    databaseName: string,
    tableSchema: string,
    tableName: string,
  ): Promise<{ tableData: null | unknown[] }> {
    // Each name is written into a string, and a quote would end that string.
    // On most warehouses a backslash can escape the next character, and
    // whether it does can depend on settings.
    const unsafe = this.backslashIsLiteralInStrings ? /'/ : /['\\]/;
    if (
      [databaseName, tableSchema, tableName].some((name) => unsafe.test(name))
    ) {
      throw new Error(
        this.backslashIsLiteralInStrings
          ? "Table, schema, and database names cannot contain a single quote"
          : "Table, schema, and database names cannot contain a single quote or a backslash",
      );
    }
    const partitionCondition = this.getPartitionColumnCondition();
    const sql = `
  SELECT
    data_type as data_type,
    column_name as column_name${
      partitionCondition
        ? `,\n    CASE WHEN ${partitionCondition} THEN 1 ELSE 0 END as is_partition`
        : ""
    }
  FROM
    ${this.getInformationSchemaTable(tableSchema, databaseName)}
  WHERE
    table_name = '${tableName}'
    AND table_schema = '${tableSchema}'
    AND table_catalog = '${databaseName}'`;

    const results = await this.runQuery(
      format(sql, this.getSqlDialect().formatDialect),
      undefined,
      { queryType: "tableColumns" },
    );

    return { tableData: results.rows };
  }
  getSchemaFormatConfig(
    schemaFormat: AutoFactTableSchemas,
  ): SchemaFormatConfig {
    switch (schemaFormat) {
      case "amplitude": {
        return {
          trackedEventTableName: `EVENTS_${
            this.datasource.settings.schemaOptions?.projectId || `*`
          }`,
          eventColumn: "event_type",
          timestampColumn: "event_time",
          userIdColumn: "user_id",
          filterColumns: [
            "device_family as device",
            "os_name as os",
            "country",
            "paying",
          ],
          anonymousIdColumn: "amplitude_id",
          getTrackedEventTablePath: ({ schema }) =>
            this.generateTablePath(
              `EVENTS_${
                this.datasource.settings.schemaOptions?.projectId || `*`
              }`,
              schema,
            ),
          getDateLimitClause: (start) =>
            `event_time >= '${getDateLimitStart(start)}'`,
          getAdditionalEvents: () => [],
          getEventFilterWhereClause: (eventName: string) =>
            `event_name = '${eventName}'`,
        };
      }
      case "rudderstack":
      case "segment":
        return {
          trackedEventTableName: "tracks",
          eventColumn: "event",
          timestampColumn: "received_at",
          userIdColumn: "user_id",
          filterColumns: [
            "(CASE WHEN context_user_agent LIKE '%Mobile%' THEN 'Mobile' ELSE 'Tablet/Desktop' END) as device",
            "(CASE WHEN context_user_agent LIKE '% Firefox%' THEN 'Firefox' WHEN context_user_agent LIKE '% OPR%' THEN 'Opera' WHEN context_user_agent LIKE '% Edg%' THEN ' Edge' WHEN context_user_agent LIKE '% Chrome%' THEN 'Chrome' WHEN context_user_agent LIKE '% Safari%' THEN 'Safari' ELSE 'Other' END) as browser",
          ],
          anonymousIdColumn: "anonymous_id",
          displayNameColumn: "event_text",
          getTrackedEventTablePath: ({ eventName, schema }) =>
            this.generateTablePath(eventName, schema),
          getDateLimitClause: (start) =>
            `received_at >= '${getDateLimitStart(start)}'`,
          getAdditionalEvents: () => [
            {
              eventName: "pages",
              displayName: "Page Viewed",
              groupBy: "event",
            },
            {
              eventName: "screens",
              displayName: "Screen Viewed",
              groupBy: "event",
            },
          ],
          getEventFilterWhereClause: (_eventName: string) => "",
        };
    }
  }

  getAutoGeneratedMetricSqlQuery(
    eventName: string,
    hasUserId: boolean,
    schemaFormat: AutoFactTableSchemas,
    type: MetricType,
    schema?: string,
  ): string {
    return getAutoGeneratedMetricSqlQueryFromSql(
      this.getSqlDialect(),
      this.getSchemaFormatConfig(schemaFormat),
      eventName,
      hasUserId,
      type,
      schema,
    );
  }

  doesMetricExist(
    existingMetrics: MetricInterface[],
    sqlQuery: string,
    type: MetricType,
  ): boolean {
    return existingMetrics.some(
      (metric) => metric.sql === sqlQuery && metric.type === type,
    );
  }

  getAutoGeneratedFactTableSqlQuery(
    eventName: string,
    hasUserId: boolean,
    schemaFormat: AutoFactTableSchemas,
    schema?: string,
  ): string {
    const {
      timestampColumn,
      userIdColumn,
      anonymousIdColumn,
      getTrackedEventTablePath,
      getEventFilterWhereClause,
      filterColumns,
      getDateLimitClause,
    } = this.getSchemaFormatConfig(schemaFormat);

    const sqlQuery = `
      SELECT
        ${hasUserId ? `${userIdColumn} as user_id, ` : ""}
        ${anonymousIdColumn} as anonymous_id,
        ${timestampColumn} as timestamp
        ${getFilterColumnsClause(filterColumns)}
        FROM ${getTrackedEventTablePath({ eventName, schema })}
        WHERE ${getDateLimitClause()} ${
          getEventFilterWhereClause(eventName).length
            ? ` AND ${getEventFilterWhereClause(eventName)}`
            : ""
        }
`;
    return format(sqlQuery, this.getSqlDialect().formatDialect);
  }
  getMetricsToCreate(
    result: TrackedEventData,
    schemaFormat: AutoFactTableSchemas,
    existingMetrics: MetricInterface[],
    schema?: string,
  ): AutoMetricToCreate[] {
    const metricsToCreate: AutoMetricToCreate[] = [];

    const userIdTypes: string[] = ["anonymous_id"];

    if (result.hasUserId) {
      userIdTypes.push("user_id");
    }

    const binomialSqlQuery = this.getAutoGeneratedMetricSqlQuery(
      result.eventName,
      result.hasUserId,
      schemaFormat,
      "binomial",
      schema,
    );

    const binomialExists = this.doesMetricExist(
      existingMetrics,
      binomialSqlQuery,
      "binomial",
    );

    //TODO Build some logic where based on the event, we determine what metrics to create (by default, we create binomial and count) for every event
    metricsToCreate.push({
      name: result.displayName,
      type: "binomial",
      alreadyExists: binomialExists,
      shouldCreate: !binomialExists,
      sql: binomialSqlQuery,
      userIdTypes,
    });

    const countSqlQuery = this.getAutoGeneratedMetricSqlQuery(
      result.eventName,
      result.hasUserId,
      schemaFormat,
      "count",
      schema,
    );

    const countExists = this.doesMetricExist(
      existingMetrics,
      binomialSqlQuery,
      "binomial",
    );

    metricsToCreate.push({
      name: `Count of ${result.displayName}`,
      type: "count",
      alreadyExists: countExists,
      shouldCreate: !countExists,
      sql: countSqlQuery,
      userIdTypes,
    });

    return metricsToCreate;
  }

  private getTrackedEventSql(
    eventColumn: string,
    displayNameColumn: string,
    userIdColumn: string,
    timestampColumn: string,
    trackedEventTableName: string,
    getDateLimitClause: SchemaFormatConfig["getDateLimitClause"],
    schema: string,
    groupByColumn?: string,
  ) {
    const start = subDays(new Date(), 7);

    return `
      SELECT
        ${eventColumn} as event,
        MAX(${displayNameColumn}) as display_name,
        (CASE WHEN COUNT(${userIdColumn}) > 0 THEN 1 ELSE 0 END) as has_user_id,
        COUNT (*) as count,
        MAX(${timestampColumn}) as last_tracked_at
      FROM
        ${this.generateTablePath(
          trackedEventTableName,
          schema,
          undefined,
          !!schema,
        )}
      WHERE ${getDateLimitClause(start)}
      AND ${eventColumn} NOT IN ('experiment_viewed', 'experiment_started')
      GROUP BY ${groupByColumn || eventColumn}
    `;
  }

  async getAutoMetricsToCreate(
    existingMetrics: MetricInterface[],
    schema: string,
  ): Promise<AutoMetricTrackedEvent[]> {
    const schemaFormat = this.datasource.settings.schemaFormat;

    if (
      schemaFormat &&
      this.schemaFormatisAutoFactTablesSchemas(schemaFormat)
    ) {
      const trackedEvents = await this.getEventsTrackedByDatasource(
        schemaFormat,
        schema,
      );

      if (!trackedEvents.length) {
        throw new Error(
          "No events found. The query we run to identify tracked events only looks at events from the last 7 days.",
        );
      }

      return trackedEvents.map((event) => {
        return {
          ...event,
          metricsToCreate: this.getMetricsToCreate(
            event,
            schemaFormat,
            existingMetrics,
            schema,
          ),
        };
      });
    } else {
      throw new Error(
        "Data Source does not support automatic metric generation.",
      );
    }
  }

  async getEventsTrackedByDatasource(
    // schemaFormat: SchemaFormat,
    schemaFormat: AutoFactTableSchemas,
    schema?: string,
  ): Promise<TrackedEventData[]> {
    const {
      trackedEventTableName,
      userIdColumn,
      eventColumn,
      timestampColumn,
      displayNameColumn,
      getAdditionalEvents,
      getDateLimitClause,
    } = this.getSchemaFormatConfig(schemaFormat);

    const sql = this.getTrackedEventSql(
      eventColumn,
      displayNameColumn || eventColumn,
      userIdColumn,
      timestampColumn,
      trackedEventTableName,
      getDateLimitClause,
      schema || "",
    );

    const { rows: resultRows } = await this.runQuery(
      format(sql, this.getSqlDialect().formatDialect),
      undefined,
      { queryType: "trackedEvents" },
    );

    const additionalEvents = getAdditionalEvents();

    for (const additionalEvent of additionalEvents) {
      const sql = this.getTrackedEventSql(
        `'${additionalEvent.eventName}'`,
        `'${additionalEvent.displayName}'`,
        userIdColumn,
        timestampColumn,
        additionalEvent.eventName,
        getDateLimitClause,
        schema || "",
        additionalEvent.groupBy,
      );

      try {
        const { rows: additionalEventResults } = await this.runQuery(
          format(sql, this.getSqlDialect().formatDialect),
          undefined,
          { queryType: "trackedEvents" },
        );

        additionalEventResults.forEach((result) => {
          if (result.count > 0) {
            resultRows.push(result);
          }
        });
      } catch (e) {
        // This happens when the table doesn't exists - this is optional, so just ignoring
      }
    }

    if (!resultRows) {
      throw new Error(`No events found.`);
    }

    return resultRows.map((result) => {
      const row = result as TrackedEventResponseRow;
      const processedEventData: TrackedEventData = {
        eventName: row.event,
        displayName: row.display_name,
        hasUserId: row.has_user_id,
        count: row.count,
        lastTrackedAt: result.last_tracked_at.value
          ? new Date(result.last_tracked_at.value)
          : new Date(result.last_tracked_at),
      };
      return processedEventData;
    });
  }

  /**
   * Like getQuantileGridColumns but extracts points from a merged quantile
   * sketch column instead of calling APPROX_PERCENTILE on raw values. Used by
   * the incremental-refresh path where the metric source table stores
   * per-user-date sketches that are merged at stats time.
   */
  getQuantileSketchGridColumns(
    metricQuantileSettings: MetricQuantileSettings,
    sketchCol: string,
    prefix: string,
  ) {
    return getQuantileSketchGridColumnsFromSql(
      this.getSqlDialect(),
      metricQuantileSettings,
      sketchCol,
      prefix,
    );
  }

  public getColumnsTopValuesQuery(params: ColumnTopValuesParams) {
    return getColumnsTopValuesQuery(this.getSqlDialect(), params);
  }

  public async runColumnsTopValuesQuery(
    sql: string,
    factTableId: string | null,
  ): Promise<ColumnTopValuesResponse> {
    const { rows, statistics } = await this.runQuery(sql, undefined, {
      queryType: "columnTopValues",
      ...(factTableId && { factTableIds: [factTableId] }),
    });

    return {
      statistics,
      rows: parseColumnTopValuesRows(rows),
    };
  }

  // Pipeline validation queries (engine-aware)
  getPipelineValidationInsertQuery({
    tableFullName,
  }: {
    tableFullName: string;
  }): string {
    return getPipelineValidationInsertQuery(this.getSqlDialect(), {
      tableFullName,
    });
  }

  // Finally, one per fact table for now:
  // getExperimentIncrementalStatisticsQuery
  parseExperimentParams(params: {
    settings: ExperimentSnapshotSettings;
    exposureQuery: ResolvedExposureQuery;
    activationMetric: ExperimentMetricInterface | null;
    dimensions: Dimension[];
    unitsTableFullName: string;
  }): {
    exposureQuery: ResolvedExposureQuery;
    activationMetric: ExperimentMetricInterface | null;
    experimentDimensions: ExperimentDimension[];
    unitDimensions: Dimension[];
    clusterSubUnit: string | null;
    clusterIdColumn: string | null;
    effectiveBaseIdType: string;
  } {
    const {
      settings,
      exposureQuery,
      activationMetric: activationMetricDoc,
    } = params;

    const activationMetric = processActivationMetric(
      activationMetricDoc,
      settings,
    );

    const { experimentDimensions } = processDimensions(
      this.getSqlDialect(),
      params.dimensions,
      settings,
      activationMetric,
    );

    const clusterSubUnit = getClusterSubUnit(settings);
    const clusterIdColumn = clusterSubUnit
      ? exposureQuery.identifierType
      : null;
    const effectiveBaseIdType = clusterSubUnit ?? exposureQuery.identifierType;

    return {
      activationMetric,
      experimentDimensions,
      exposureQuery,
      unitDimensions: params.dimensions,
      clusterSubUnit,
      clusterIdColumn,
      effectiveBaseIdType,
    };
  }

  getCreateExperimentIncrementalUnitsQuery(
    params: CreateExperimentIncrementalUnitsQueryParams,
  ): string {
    const {
      activationMetric,
      experimentDimensions,
      clusterIdColumn,
      effectiveBaseIdType,
    } = this.parseExperimentParams(params);

    const useSwitchbackPeriods = !!params.settings.switchbackSettings;

    return format(
      `
    CREATE TABLE ${params.unitsTableFullName}
    (
      ${effectiveBaseIdType} ${this.getSqlDialect().getDataType("string")}
      ${
        clusterIdColumn
          ? `, ${clusterIdColumn} ${this.getSqlDialect().getDataType("string")}`
          : ""
      }
      ${
        useSwitchbackPeriods
          ? `, period_index ${this.getSqlDialect().getDataType("integer")}`
          : ""
      }
      , variation ${this.getSqlDialect().getDataType("string")}
      , first_exposure_timestamp ${this.getSqlDialect().getDataType("timestamp")}
      ${
        activationMetric
          ? `, first_activation_timestamp ${this.getSqlDialect().getDataType("timestamp")}`
          : ""
      }
      ${experimentDimensions
        .map(
          (d) =>
            `, dim_exp_${d.id} ${this.getSqlDialect().getDataType("string")}`,
        )
        .join("\n")}
      , max_timestamp ${this.getSqlDialect().getDataType("timestamp")}
    )
    ${this.createTablePartitions(["max_timestamp"])}
    `,
      this.getSqlDialect().formatDialect,
    );
  }

  getUpdateExperimentIncrementalUnitsQuery(
    params: UpdateExperimentIncrementalUnitsQueryParams,
  ): string {
    const { settings, segment, factTableMap } = params;
    const {
      exposureQuery,
      activationMetric,
      experimentDimensions,
      clusterIdColumn,
      effectiveBaseIdType,
    } = this.parseExperimentParams(params);

    const switchbackSettings = settings.switchbackSettings;
    const useSwitchbackPeriods = !!switchbackSettings;
    const switchbackPeriodIndexExpr = switchbackSettings
      ? getSwitchbackPeriodClauses(this.getSqlDialect(), {
          analysisStartDate: settings.startDate,
          scheduleAnchorDate: switchbackSettings.periodAnchorDate,
          periodHours: switchbackSettings.periodHours,
          burnInHours: switchbackSettings.burnInHours,
          burnOutHours: switchbackSettings.burnOutHours,
        }).periodIndexExpr
      : null;

    // A segment keyed on the cluster column joins through the exposure rows
    // directly, so it needs no identity join table.
    const segmentIdType = segment ? segment.userIdType || "user_id" : null;
    const segmentIsClusterKeyed =
      segmentIdType !== null && segmentIdType === clusterIdColumn;

    const { baseIdType, idJoinMap, idJoinSQL } = getIdentitiesCTE(
      this.getSqlDialect(),
      this.datasource.settings,
      {
        objects: [
          [effectiveBaseIdType],
          // activationMetric ? getUserIdTypes(activationMetric, factTableMap) : [],
          segmentIdType && !segmentIsClusterKeyed ? [segmentIdType] : [],
        ],
        from: settings.startDate,
        to: settings.endDate,
        forcedBaseIdType: effectiveBaseIdType,
        experimentId: settings.experimentId,
      },
    );
    const segmentJoinIdType = segmentIsClusterKeyed
      ? clusterIdColumn
      : baseIdType;

    const newExpIdentifierCol = `e.${getExposureQueryIdentifierColumn(
      exposureQuery,
      baseIdType,
    )}`;
    const newExpVariationCol = `e.${getExposureQueryVariationIdColumn(
      exposureQuery,
    )}`;
    const newExpTimestampCol = `e.${getExposureQueryTimestampColumn(
      exposureQuery,
    )}`;
    const newExpExperimentIdCol = `e.${getExposureQueryExperimentIdColumn(
      exposureQuery,
    )}`;

    // TODO(incremental-refresh): activation metric
    if (activationMetric) {
      throw new Error(
        "Activation metrics are not yet supported for incremental refresh",
      );
    }

    const lastMaxTimestampBinds =
      params.lastMaxTimestamp && params.lastMaxTimestamp > settings.startDate;

    // For the units table, we collect every exposure up to the phase end.
    // conversionWindow / skipPartialData is applied at read time in the statistics query.
    const endDate = getExperimentEndDate(settings, 0);

    return format(
      `
      CREATE TABLE ${params.unitsTempTableFullName} 
      ${this.createTablePartitions(["max_timestamp"])}
        AS (
        WITH ${idJoinSQL}
        __existingUnits AS (
          SELECT 
            ${baseIdType}
            ${clusterIdColumn ? `, ${clusterIdColumn}` : ""}
            ${useSwitchbackPeriods ? `, period_index` : ""}
            , variation
            , first_exposure_timestamp AS timestamp
            , max_timestamp
            ${
              activationMetric
                ? `, first_activation_timestamp AS activation_timestamp`
                : ""
            }
            ${experimentDimensions.map((d) => `, dim_exp_${d.id}`).join("\n")}
          FROM ${params.unitsTableFullName}
        )
        ${
          segment
            ? `, __segment as (${getSegmentCTE(
                this.getSqlDialect(),
                segment,
                segmentJoinIdType,
                idJoinMap,
                factTableMap,
                {
                  startDate: settings.startDate,
                  endDate: settings.endDate,
                  experimentId: settings.experimentId,
                  phase: settings.phase,
                  customFields: settings.customFields,
                },
              )})`
            : ""
        }
        , __newExposures AS (
          ${compileSqlTemplate(
            exposureQuery.query,
            {
              startDate: settings.startDate,
              endDate: settings.endDate,
              experimentId: settings.experimentId,
              phase: settings.phase,
              customFields: settings.customFields,
              // TODO(incremental-refresh): add incremental start data as template variable
            },
            this.getSqlDialect(),
          )}
        )
        , __filteredNewExposures AS (
          SELECT
            ${this.getSqlDialect().castToString(newExpIdentifierCol)} AS ${baseIdType}
            ${
              clusterIdColumn
                ? `, ${this.getSqlDialect().castToString(
                    `e.${getExposureQueryIdentifierColumn(
                      exposureQuery,
                      clusterIdColumn,
                    )}`,
                  )} AS ${clusterIdColumn}`
                : ""
            }
            ${
              switchbackPeriodIndexExpr
                ? `, CAST(${switchbackPeriodIndexExpr(
                    this.getSqlDialect().castUserDateCol(newExpTimestampCol),
                  )} AS ${this.getSqlDialect().getDataType(
                    "integer",
                  )}) AS period_index`
                : ""
            }
            , ${this.getSqlDialect().castToString(newExpVariationCol)} AS variation
            , ${newExpTimestampCol} AS timestamp
            ${activationMetric ? `, NULL AS activation_timestamp` : ""}
            ${experimentDimensions
              .map(
                (d) =>
                  `, ${this.getSqlDialect().castToString(`e.${d.id}`)} AS dim_exp_${d.id}`,
              )
              .join("\n")}
          FROM __newExposures e
          WHERE
            ${newExpExperimentIdCol} = '${settings.experimentId}'
            ${
              lastMaxTimestampBinds && params.lastMaxTimestamp
                ? `AND ${afterWatermark(this.getSqlDialect(), newExpTimestampCol, params.lastMaxTimestamp, params.lastMaxTimestampRaw)}`
                : `AND ${newExpTimestampCol} >= ${toTimestampWithMs(settings.startDate)}`
            }
            ${endDate ? `AND ${newExpTimestampCol} <= ${toTimestampWithMs(endDate)}` : ""}
            ${settings.queryFilter ? `AND (\n${settings.queryFilter}\n)` : ""}
        )
        , __jointExposures AS (
          SELECT * FROM __existingUnits
          UNION ALL
          (
            SELECT
              e.${baseIdType}
              ${clusterIdColumn ? `, e.${clusterIdColumn}` : ""}
              ${useSwitchbackPeriods ? `, e.period_index` : ""}
              , e.variation
              , e.timestamp
              , MAX(e.timestamp) OVER () AS max_timestamp
              ${activationMetric ? `, e.activation_timestamp` : ""}
              ${experimentDimensions.map((d) => `, e.dim_exp_${d.id}`).join("\n")}
            FROM __filteredNewExposures e
            ${
              segment
                ? `JOIN __segment s ON (s.${segmentJoinIdType} = e.${segmentJoinIdType})
            WHERE s.date <= ${this.getSqlDialect().castUserDateCol("e.timestamp")}`
                : ""
            }
          )
        )
        ${
          clusterIdColumn && useSwitchbackPeriods
            ? `, __switchbackUnitCluster AS (
          -- One cluster per user across the phase, before rows are split into periods.
          SELECT
            e.${baseIdType} AS ${baseIdType}
            , ${this.getSqlDialect().ifElse(
              `COUNT(DISTINCT e.${clusterIdColumn}) > 1`,
              `'${MULTIPLE_CLUSTER_SENTINEL}'`,
              `MAX(e.${clusterIdColumn})`,
            )} AS ${clusterIdColumn}
          FROM __jointExposures e
          GROUP BY
            e.${baseIdType}
        )`
            : ""
        }
        , __experimentUnits AS (
          SELECT
            e.${baseIdType} AS ${baseIdType}
            ${
              clusterIdColumn
                ? useSwitchbackPeriods
                  ? `, MAX(uc.${clusterIdColumn}) AS ${clusterIdColumn}`
                  : `, ${this.getSqlDialect().ifElse(
                      `COUNT(DISTINCT e.${clusterIdColumn}) > 1`,
                      `'${MULTIPLE_CLUSTER_SENTINEL}'`,
                      `MAX(e.${clusterIdColumn})`,
                    )} AS ${clusterIdColumn}`
                : ""
            }
            ${useSwitchbackPeriods ? `, e.period_index AS period_index` : ""}
            , ${this.getSqlDialect().ifElse(
              "COUNT(DISTINCT e.variation) > 1",
              "'__multiple__'",
              "MAX(e.variation)",
            )} AS variation
            , MIN(e.timestamp) AS first_exposure_timestamp
            , MIN(e.max_timestamp) AS max_timestamp
            ${experimentDimensions
              .map(
                (d) => `
              , ${getDimensionValuePerUnit(this.getSqlDialect(), d, "dim_exp_")} AS dim_exp_${d.id}`,
              )
              .join("\n")}
          FROM __jointExposures e${
            clusterIdColumn && useSwitchbackPeriods
              ? `\n          JOIN __switchbackUnitCluster uc ON (uc.${baseIdType} = e.${baseIdType})`
              : ""
          }
          GROUP BY
            ${
              clusterIdColumn && useSwitchbackPeriods
                ? `e.${baseIdType}`
                : baseIdType
            }${useSwitchbackPeriods ? `\n            , e.period_index` : ""}
        )
        SELECT 
          ${baseIdType}
          ${clusterIdColumn ? `, ${clusterIdColumn}` : ""}
          ${useSwitchbackPeriods ? `, period_index` : ""}
          , variation
          , first_exposure_timestamp
          ${activationMetric ? `, first_activation_timestamp` : ""}
          ${experimentDimensions
            .map((d) =>
              useSwitchbackPeriods
                ? `, ${broadcastDimensionToGlobalFirstExposure(
                    `dim_exp_${d.id}`,
                    baseIdType,
                    "first_exposure_timestamp",
                  )} AS dim_exp_${d.id}`
                : `, dim_exp_${d.id}`,
            )
            .join("\n")}
          , max_timestamp
        FROM __experimentUnits
      )
      `,
      this.getSqlDialect().formatDialect,
    );
  }

  getDropOldIncrementalUnitsQuery(
    params: DropOldIncrementalUnitsQueryParams,
  ): string {
    return getDropOldIncrementalUnitsQuery(this.getSqlDialect(), params);
  }

  getAlterNewIncrementalUnitsQuery(
    params: AlterNewIncrementalUnitsQueryParams,
  ): string {
    return getAlterNewIncrementalUnitsQuery(this.getSqlDialect(), params);
  }

  getMaxTimestampIncrementalUnitsQuery(
    params: MaxTimestampIncrementalUnitsQueryParams,
  ): string {
    return format(
      `
      SELECT
        MAX(max_timestamp) AS max_timestamp
        , ${this.getSqlDialect().formatTimestampExact("MAX(max_timestamp)")} AS max_timestamp_raw
      FROM ${params.unitsTableFullName}
      `,
      this.getSqlDialect().formatDialect,
    );
  }

  async runMaxTimestampQuery(
    sql: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<MaxTimestampQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      sql,
      setExternalId,
      queryMetadata,
    );

    const row = rows?.[0];

    if (!row) {
      return {
        rows: [],
        statistics,
      };
    }

    return {
      rows: [
        {
          max_timestamp: row.max_timestamp,
          max_timestamp_raw: row.max_timestamp_raw,
        },
      ],
      statistics,
    };
  }

  async runIncrementalWithNoOutputQuery(
    sql: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<IncrementalWithNoOutputQueryResponse> {
    const results = await this.runQuery(sql, setExternalId, queryMetadata);
    return results;
  }

  getDataType(dataType: DataType): string {
    switch (dataType) {
      case "string":
        return "VARCHAR";
      case "integer":
        return "INTEGER";
      case "float":
        return "DOUBLE";
      case "boolean":
        return "BOOLEAN";
      case "date":
        return "DATE";
      case "timestamp":
        return "TIMESTAMP";
      case "datetime":
        // Event-timestamp type; Trino-flavored default treats it as TIMESTAMP
        // (identity castUserDateCol). BigQuery overrides to DATETIME.
        return "TIMESTAMP";
      case "hll":
        return "VARBINARY";
      case "quantileSketch":
        return "VARBINARY";
      case "arrayTimestamp":
        // Trino/Presto/Athena array syntax (Trino-flavored default); dialects
        // with different array syntax handle it in their own getDataType.
        return "ARRAY(TIMESTAMP)";
      default: {
        const _: never = dataType;
        throw new Error(`Unsupported data type: ${dataType}`);
      }
    }
  }

  getMaxTimestampMetricSourceQuery(
    params: MaxTimestampMetricSourceQueryParams,
  ): string {
    return format(
      `
      SELECT
        MAX(max_timestamp) AS max_timestamp
        , ${this.getSqlDialect().formatTimestampExact("MAX(max_timestamp)")} AS max_timestamp_raw
      FROM ${params.metricSourceTableFullName}
      `,
      this.getSqlDialect().formatDialect,
    );
  }

  getDropMetricSourceCovariateTableQuery(
    params: DropMetricSourceCovariateTableQueryParams,
  ): string {
    return getDropMetricSourceCovariateTableQuery(this.getSqlDialect(), params);
  }

  getCreateAggregatedFactTableQuery(
    params: CreateAggregatedFactTableQueryParams,
  ): string {
    return getCreateAggregatedFactTableQuery(
      this.getSqlDialect(),
      params,
      this.createTablePartitions.bind(this),
    );
  }

  getInsertAggregatedFactTableDataQuery(
    params: InsertAggregatedFactTableDataQueryParams,
  ): string {
    return getInsertAggregatedFactTableDataQuery(this.getSqlDialect(), params);
  }

  getAggregatedFactTableMaxTimestampQuery(
    params: AggregatedFactTableMaxTimestampQueryParams,
  ): string {
    return getAggregatedFactTableMaxTimestampQuery(
      this.getSqlDialect(),
      params,
    );
  }

  getDropAggregatedFactTableQuery(
    params: DropAggregatedFactTableQueryParams,
  ): string {
    return getDropAggregatedFactTableQuery(this.getSqlDialect(), params);
  }

  getCreateMetricSourceCovariateTableQuery(
    params: CreateMetricSourceCovariateTableQueryParams,
  ): string {
    const { baseIdType } = resolveClusterMetricGrain({
      settings: params.settings,
      metrics: params.metrics,
      exposureIdentifierType: params.exposureQuery.identifierType,
    });
    const sortedMetrics = params.metrics.sort((a, b) =>
      a.id.localeCompare(b.id),
    );

    const columnDefinitions =
      this.getMetricSourceCovariateTableColumnDefinitions(
        baseIdType,
        params.factTableId,
        sortedMetrics,
      );

    return format(
      `
    CREATE TABLE ${params.metricSourceCovariateTableFullName}
    (
      ${columnDefinitions.join("\n, ")}
    )
    `,
      this.getSqlDialect().formatDialect,
    );
  }

  getInsertMetricSourceCovariateDataQuery(
    params: InsertMetricSourceCovariateDataQueryParams,
  ): string {
    return getInsertMetricSourceCovariateDataLegacyQuery(
      this.getSqlDialect(),
      this.datasource,
      params,
    );
  }

  getInsertMetricSourceCovariateFromAggregatedFactTableQuery(
    params: InsertMetricSourceCovariateFromAggregatedFactTableQueryParams,
  ): string {
    return getInsertMetricSourceCovariateFromAggregatedFactTableQuery(
      this.getSqlDialect(),
      params,
    );
  }

  getCreateMetricSourceTableQuery(
    params: CreateMetricSourceTableQueryParams,
  ): string {
    const { baseIdType } = resolveClusterMetricGrain({
      settings: params.settings,
      metrics: params.metrics,
      exposureIdentifierType: params.exposureQuery.identifierType,
    });
    // Sort by metric id so column order is stable across runs even when the
    // caller hands us metrics in any order.
    const sortedMetrics = [...params.metrics].sort((a, b) =>
      a.id.localeCompare(b.id),
    );

    const columnDefinitions = this.getMetricSourceTableColumnDefinitions(
      baseIdType,
      params.factTableId,
      sortedMetrics,
      !!params.settings.switchbackSettings,
    );

    // Only the cache that holds the numerator side of an event-quantile
    // metric actually materializes the KLL sketch; a denominator-only cache
    // contributes a plain SUM column instead and doesn't need KLL support.
    if (
      sortedMetrics.some(
        (m) =>
          m.numerator?.factTableId === params.factTableId &&
          quantileMetricType(m) === "event",
      ) &&
      !this.hasQuantileSketch()
    ) {
      throw new Error(
        "Event quantile metrics with incremental refresh require a data source that supports quantile sketches.",
      );
    }

    // TODO(incremental-refresh)
    // Compute data types and columns elsewhere and store in metadata to govern this query
    // and for validating queries match going forward
    return format(
      `
    CREATE TABLE ${params.metricSourceTableFullName}
    (
      ${columnDefinitions.join("\n, ")}
    )
    ${this.createTablePartitions(["max_timestamp", "metric_date"])}
    `,
      this.getSqlDialect().formatDialect,
    );
  }

  protected getMetricSourceTableColumnDefinitions(
    baseIdType: string,
    factTableId: string,
    metrics: FactMetricInterface[],
    useSwitchbackPeriods = false,
  ): string[] {
    const schema = getMetricSourceTableSchema(
      this.getSqlDialect(),
      baseIdType,
      factTableId,
      metrics,
      useSwitchbackPeriods,
    );
    return Array.from(schema.entries()).map(
      ([columnName, dataType]) => `${columnName} ${dataType}`,
    );
  }

  protected getMetricSourceTableColumns(
    baseIdType: string,
    factTableId: string,
    metrics: FactMetricInterface[],
    useSwitchbackPeriods = false,
  ): string[] {
    const schema = getMetricSourceTableSchema(
      this.getSqlDialect(),
      baseIdType,
      factTableId,
      metrics,
      useSwitchbackPeriods,
    );
    return Array.from(schema.keys());
  }

  protected getMetricSourceCovariateTableColumnDefinitions(
    baseIdType: string,
    factTableId: string,
    metrics: FactMetricInterface[],
  ): string[] {
    return getMetricSourceCovariateTableColumnDefinitions(
      this.getSqlDialect(),
      baseIdType,
      factTableId,
      metrics,
    );
  }

  getInsertMetricSourceDataQuery(
    params: InsertMetricSourceDataQueryParams,
  ): string {
    const exposureQuery = params.exposureQuery;

    const factTableMap = params.factTableMap;
    // The caller pins which fact table is feeding this cache (numerator vs
    // denominator side of cross-FT ratios both fan out into separate
    // getInsertMetricSourceDataQuery calls, each pinned to its own FT).
    const factTable = factTableMap.get(params.factTableId);
    if (!factTable) {
      throw new Error(
        `Could not find fact table "${params.factTableId}" for insert query.`,
      );
    }

    const { baseIdType: effectiveBaseIdType, isClusterLevelGroup } =
      resolveClusterMetricGrain({
        settings: params.settings,
        metrics: params.metrics,
        exposureIdentifierType: exposureQuery.identifierType,
      });

    const switchbackSettings = params.settings.switchbackSettings;
    const useSwitchbackPeriods = !!switchbackSettings;
    const switchbackClauses = switchbackSettings
      ? getSwitchbackPeriodClauses(this.getSqlDialect(), {
          analysisStartDate: params.settings.startDate,
          scheduleAnchorDate: switchbackSettings.periodAnchorDate,
          periodHours: switchbackSettings.periodHours,
          burnInHours: switchbackSettings.burnInHours,
          burnOutHours: switchbackSettings.burnOutHours,
        })
      : null;

    const { baseIdType, idJoinMap, idJoinSQL } = getIdentitiesCTE(
      this.getSqlDialect(),
      this.datasource.settings,
      {
        objects: [[effectiveBaseIdType], factTable?.userIdTypes || []],
        // TODO(incremental-refresh): this gets all identities from history
        // of experiment, which we think is right, but could be improved
        from: params.settings.startDate,
        to: params.settings.endDate,
        forcedBaseIdType: effectiveBaseIdType,
        experimentId: params.settings.experimentId,
      },
    );

    const sortedMetrics = [...params.metrics].sort((a, b) =>
      a.id.localeCompare(b.id),
    );

    const unitsJoinSource = isClusterLevelGroup
      ? `(
          SELECT
            ${baseIdType}
            ${useSwitchbackPeriods ? `, period_index` : ""}
            , MIN(first_exposure_timestamp) AS first_exposure_timestamp
          FROM ${params.unitsSourceTableFullName}
          GROUP BY ${baseIdType}${useSwitchbackPeriods ? `, period_index` : ""}
        )`
      : params.unitsSourceTableFullName;

    // Scope FT discovery to this insert's target FT so a pipeline with
    // multiple cross-FT ratios that share a hub (e.g. `[A/B, A/C]`) only
    // populates the hub's data cache. The other FTs' data is populated by
    // separate calls scoped to their own FT.
    const { sources, metricData } = parseExperimentFactMetricsParams(
      this.getSqlDialect(),
      {
        ...params,
        metrics: sortedMetrics,
        covariateTableAlias: "c",
        targetFactTableId: params.factTableId,
      },
    );

    // Each insert query targets one cache table, which holds rows from a
    // single fact table. With `targetFactTableId` set above we only get the
    // bucket for this FT — but a metric that doesn't touch the target FT
    // would yield an empty result, so we still defend against that.
    const source = sources.find((s) => s.factTable.id === params.factTableId);
    if (!source) {
      throw new Error(
        `getInsertMetricSourceDataQuery: no metric data found for fact table "${params.factTableId}".`,
      );
    }

    // Get consistent column names using the helper. The schema must match the
    // CREATE TABLE we already issued, so we thread the same factTableId
    // through.
    const columnNames = this.getMetricSourceTableColumns(
      baseIdType,
      params.factTableId,
      sortedMetrics,
      useSwitchbackPeriods,
    );

    // Which side(s) of a metric this cache materializes. A cross-FT ratio
    // metric's numerator-only cache lives in its numerator FT; its
    // denominator-only cache lives in its denominator FT; same-FT metrics
    // carry both sides in their one cache.
    const includesNumerator = (metric: FactMetricInterface) =>
      metric.numerator?.factTableId === params.factTableId;
    const includesDenominator = (metric: FactMetricInterface) =>
      isRatioMetric(metric) &&
      metric.denominator?.factTableId === params.factTableId;

    // A conversion window extends the scan past the phase end date. For a
    // running phase that would admit rows stamped in the future, or past a
    // lagged analysis end date, and they must not become the watermark (see
    // InsertAggregatedFactTableDataQueryParams.windowEndDate). The caller caps
    // the scan (getIncrementalMetricScanEnd).
    const metricEnd =
      source.metricEnd > params.incrementalRefreshStartTime
        ? params.incrementalRefreshStartTime
        : source.metricEnd;

    // A parallel insert scans __factTable only. A switchback may also re-read
    // events the watermark already passed, for periods first seen this run.
    let switchbackBackfillCte = "";
    let factSource = "__factTable";
    let backfillWhere = "";
    if (switchbackClauses) {
      const metricWatermark = source.bindingLastMaxTimestamp
        ? params.lastMaxTimestamp
        : null;
      const unitsWatermark = params.unitsLastMaxTimestamp ?? null;
      if (metricWatermark && unitsWatermark) {
        const backfillStart = new Date(
          Math.max(
            params.settings.startDate.getTime(),
            unitsWatermark.getTime() - switchbackClauses.periodMs,
          ),
        );
        // Once the metric watermark has reached the scan end, the forward
        // scan is empty and the backfill has to cover through that end.
        const backfillThroughWatermark = metricWatermark < metricEnd;
        const backfillRangeEnd = backfillThroughWatermark
          ? metricWatermark
          : metricEnd;
        if (backfillStart < backfillRangeEnd) {
          const backfillEnd = backfillThroughWatermark
            ? new Date(metricWatermark.getTime() + 1)
            : metricEnd;
          switchbackBackfillCte = `
        , __backfillFactTable AS (${getFactMetricCTE(this.getSqlDialect(), {
          baseIdType,
          idJoinMap,
          metricsWithIndices: metricData.map((m) => ({
            metric: m.metric,
            index: m.metricIndex,
          })),
          factTable: source.factTable,
          startDate: backfillStart,
          endDate: backfillEnd,
          experimentId: params.settings.experimentId,
          phase: params.settings.phase,
          customFields: params.settings.customFields,
          castIdToString: true,
          addFiltersToWhere: true,
          exclusiveEndDateFilter: backfillThroughWatermark,
        })})
        , __metricFacts AS (
          SELECT
            *
            , 0 AS __sb_backfill
          FROM __factTable
          UNION ALL
          SELECT
            *
            , 1 AS __sb_backfill
          FROM __backfillFactTable
        )`;
          factSource = "__metricFacts";
          backfillWhere = `WHERE m.__sb_backfill = 0 OR (
            ${beforeWatermark(
              this.getSqlDialect(),
              "m.timestamp",
              metricWatermark,
              source.lastMaxTimestampRaw,
            )}
            AND ${afterWatermark(
              this.getSqlDialect(),
              "d.first_exposure_timestamp",
              unitsWatermark,
              params.unitsLastMaxTimestampRaw,
            )}
          )`;
        }
      }
    }

    return format(
      `
    INSERT INTO ${params.metricSourceTableFullName}
    (${columnNames.join(", \n")})
    SELECT * FROM (
      WITH 
        ${idJoinSQL}
        __factTable AS (${getFactMetricCTE(this.getSqlDialect(), {
          baseIdType,
          idJoinMap,
          metricsWithIndices: metricData.map((m) => ({
            metric: m.metric,
            index: m.metricIndex,
          })),
          factTable: source.factTable,
          startDate: source.metricStart,
          startDateRaw: source.lastMaxTimestampRaw,
          endDate: metricEnd,
          experimentId: params.settings.experimentId,
          phase: params.settings.phase,
          customFields: params.settings.customFields,
          castIdToString: true,
          addFiltersToWhere: true,
          // if last max timestamp is later than metric start and thus the start
          // date, we need to get data strictly greater than, not just greater than
          // or equal to the start date
          exclusiveStartDateFilter: source.bindingLastMaxTimestamp,
        })})
        , __maxTimestamp AS (
          SELECT ${castToTimestamp("MAX(timestamp)")} AS max_timestamp FROM __factTable
        )${switchbackBackfillCte}
        , __newMetricRows AS (
          SELECT
            m.${baseIdType} AS ${baseIdType}
            , m.timestamp AS timestamp
            ${useSwitchbackPeriods ? `, d.period_index AS period_index` : ""}
            ${metricData
              .map((data) => {
                if (isFactFunnelMetric(data.metric)) {
                  const funnelMetric = data.metric;
                  const dialect = this.getSqlDialect();
                  return (funnelMetric.funnelSettings?.steps ?? [])
                    .map((step, stepIndex) => {
                      if (step.factTableId !== params.factTableId) return "";
                      const col = funnelStepTimestampColumn(
                        data.alias,
                        stepIndex,
                      );
                      // Overall (funnel-wide) window + exposure lower bound.
                      const overall = addCaseWhenTimeFilter(dialect, {
                        col: `m.${col}`,
                        metric: funnelMetric,
                        overrideConversionWindows:
                          data.overrideConversionWindows,
                        endDate: params.settings.endDate,
                        metricTimestampColExpr: castToTimestamp("m.timestamp"),
                        exposureTimestampColExpr: "d.first_exposure_timestamp",
                      });
                      // Step 0 is resolved to a scalar (MIN) downstream, so its
                      // own conversion window must be applied here (exposure is
                      // available per-row). Later steps keep only the overall
                      // window and are windowed against their prior step at read.
                      if (stepIndex === 0 && step.conversionWindow) {
                        const exposure = dialect.castUserDateCol(
                          "d.first_exposure_timestamp",
                        );
                        const conc =
                          funnelMetric.funnelSettings
                            .concurrencyWindowSeconds ?? 0;
                        const lower =
                          conc > 0
                            ? dialect.addIntervalSeconds(exposure, "-", conc)
                            : exposure;
                        const upper = dialect.addIntervalSeconds(
                          exposure,
                          "+",
                          conversionWindowToSeconds(step.conversionWindow),
                        );
                        return `, CASE WHEN m.${col} >= ${lower} AND m.${col} <= ${upper} THEN (${overall}) ELSE NULL END AS ${col}`;
                      }
                      return `, ${overall} AS ${col}`;
                    })
                    .join("\n");
                }
                if (isFactCompoundMetric(data.metric)) {
                  return data.metric.compoundSettings.components
                    .flatMap((component, k) => {
                      if (component.factTableId !== params.factTableId) {
                        return [];
                      }
                      const col = compoundComponentColumn(data.alias, k);
                      if (useSwitchbackPeriods) {
                        return [`, m.${col} AS ${col}`];
                      }
                      return [
                        `, ${addCaseWhenTimeFilter(this.getSqlDialect(), {
                          col: `m.${col}`,
                          metric: data.metric,
                          overrideConversionWindows:
                            data.overrideConversionWindows,
                          endDate: params.settings.endDate,
                          metricTimestampColExpr:
                            castToTimestamp("m.timestamp"),
                          exposureTimestampColExpr:
                            "d.first_exposure_timestamp",
                        })} AS ${col}`,
                      ];
                    })
                    .join("\n");
                }
                // For each metric, project only the columns this cache owns.
                // Cross-FT ratio metrics fan into a numerator-only insert
                // against the numerator FT and a denominator-only insert
                // against the denominator FT, so the same FactMetricInterface
                // appears in two separate getInsertMetricSourceDataQuery
                // calls (one per factTableId).
                const numeratorCol = includesNumerator(data.metric)
                  ? useSwitchbackPeriods
                    ? `, m.${data.alias}_value AS ${data.alias}_value`
                    : `, ${addCaseWhenTimeFilter(this.getSqlDialect(), {
                        col: `m.${data.alias}_value`,
                        metric: data.metric,
                        overrideConversionWindows:
                          data.overrideConversionWindows,
                        endDate: params.settings.endDate,
                        metricQuantileSettings: data.quantileMetric
                          ? data.metricQuantileSettings
                          : undefined,
                        metricTimestampColExpr: castToTimestamp("m.timestamp"),
                        exposureTimestampColExpr: "d.first_exposure_timestamp",
                      })} AS ${data.alias}_value`
                  : "";
                const denominatorCol =
                  data.ratioMetric && includesDenominator(data.metric)
                    ? useSwitchbackPeriods
                      ? `, m.${data.alias}_denominator AS ${data.alias}_denominator`
                      : `, ${addCaseWhenTimeFilter(this.getSqlDialect(), {
                          col: `m.${data.alias}_denominator`,
                          metric: data.metric,
                          overrideConversionWindows:
                            data.overrideConversionWindows,
                          endDate: params.settings.endDate,
                          metricTimestampColExpr:
                            castToTimestamp("m.timestamp"),
                          exposureTimestampColExpr:
                            "d.first_exposure_timestamp",
                        })} AS ${data.alias}_denominator`
                    : "";
                // n_events lives with the numerator side: it counts events
                // contributing to the KLL sketch in _value. Only emit it when
                // this cache holds the numerator side.
                const nEventsCol =
                  includesNumerator(data.metric) &&
                  data.metric.numerator?.aggregation === "kll merge"
                    ? `, ${addCaseWhenTimeFilter(this.getSqlDialect(), {
                        col: `m.${data.alias}_n_events`,
                        metric: data.metric,
                        overrideConversionWindows:
                          data.overrideConversionWindows,
                        endDate: params.settings.endDate,
                        // Skip ignoreZeros for n_events (it would emit a
                        // numeric != 0 filter that's irrelevant here)
                        metricQuantileSettings: {
                          ...data.metricQuantileSettings,
                          ignoreZeros: false,
                        },
                        metricTimestampColExpr: castToTimestamp("m.timestamp"),
                        exposureTimestampColExpr: "d.first_exposure_timestamp",
                      })} AS ${data.alias}_n_events`
                    : "";
                return `${numeratorCol}${denominatorCol}${nEventsCol}`;
              })
              .join("\n")}
          FROM ${factSource} m
          INNER JOIN ${unitsJoinSource} d
            ON (d.${baseIdType} = m.${baseIdType}${
              switchbackClauses
                ? ` AND d.period_index = ${switchbackClauses.periodIndexExpr(
                    "m.timestamp",
                  )} AND ${switchbackClauses.activeWindowClause("m.timestamp")}`
                : ""
            })
          ${backfillWhere}
        )
        , __newDailyValues AS (
          SELECT
            ${baseIdType}
            ${useSwitchbackPeriods ? `, period_index` : ""}
            , ${this.getSqlDialect().castToDate("timestamp")} AS metric_date
            ${metricData
              .map((m) => {
                if (isFactFunnelMetric(m.metric)) {
                  const prefix = encodeMetricIdForColumnName(m.id);
                  return (m.metric.funnelSettings?.steps ?? [])
                    .map((step, stepIndex) => {
                      if (step.factTableId !== params.factTableId) return "";
                      const inCol = funnelStepTimestampColumn(
                        m.alias,
                        stepIndex,
                      );
                      // Step 0 is already window-filtered in __newMetricRows, so
                      // a plain MIN resolves it (decomposable across days).
                      if (stepIndex === 0) {
                        return `, MIN(${inCol}) AS ${funnelStepResolvedTsColumn(prefix, 0)}`;
                      }
                      return `, ${this.getSqlDialect().arrayAggSorted(
                        inCol,
                        "timestamp",
                      )} AS ${funnelStepArrayColumn(prefix, stepIndex)}`;
                    })
                    .join("\n");
                }
                if (isFactCompoundMetric(m.metric)) {
                  const prefix = encodeMetricIdForColumnName(m.id);
                  return m.metric.compoundSettings.components
                    .flatMap((component, k) =>
                      component.factTableId === params.factTableId
                        ? [
                            `, SUM(${compoundComponentColumn(m.alias, k)}) AS ${compoundComponentColumn(prefix, k)}`,
                          ]
                        : [],
                    )
                    .join("\n");
                }
                // Use partial aggregation function since we are
                // aggregating at the user-date level, not the user level
                const aggfunction =
                  m.numeratorAggFns.partialAggregationFunction;
                const denomAggFunction =
                  m.denominatorAggFns.partialAggregationFunction;
                const numeratorCol = includesNumerator(m.metric)
                  ? `, ${aggfunction(`${m.alias}_value`)} AS ${encodeMetricIdForColumnName(m.id)}_value`
                  : "";
                const denominatorCol =
                  !!denomAggFunction &&
                  m.ratioMetric &&
                  includesDenominator(m.metric)
                    ? `, ${denomAggFunction(`${m.alias}_denominator`)} AS ${encodeMetricIdForColumnName(m.id)}_denominator_value`
                    : "";
                const nEventsCol =
                  includesNumerator(m.metric) && m.quantileMetric === "event"
                    ? // For 'kll merge' metrics, each row in __newMetricRows
                      // is a pre-aggregated sketch covering many events, so
                      // COUNT(rows) does NOT equal events. SUM the paired
                      // count column instead.
                      m.metric.numerator?.aggregation === "kll merge"
                      ? `, SUM(COALESCE(${m.alias}_n_events, 0)) AS ${encodeMetricIdForColumnName(m.id)}_n_events`
                      : `, COUNT(${m.alias}_value) AS ${encodeMetricIdForColumnName(m.id)}_n_events`
                    : "";
                return `${numeratorCol}${denominatorCol}${nEventsCol}`;
              })
              .join("\n")}
          FROM __newMetricRows
          GROUP BY
            ${baseIdType}${useSwitchbackPeriods ? `\n            , period_index` : ""}
            , ${this.getSqlDialect().castToDate("timestamp")}
        )
       SELECT
          dv.${baseIdType} AS ${baseIdType}
          ${metricData
            .map((m) => {
              // Funnels: pass through the per-step columns produced above.
              if (isFactFunnelMetric(m.metric)) {
                const prefix = encodeMetricIdForColumnName(m.id);
                return (m.metric.funnelSettings?.steps ?? [])
                  .map((step, stepIndex) => {
                    if (step.factTableId !== params.factTableId) return "";
                    const outCol =
                      stepIndex === 0
                        ? funnelStepResolvedTsColumn(prefix, 0)
                        : funnelStepArrayColumn(prefix, stepIndex);
                    return `, ${outCol} AS ${outCol}`;
                  })
                  .join("\n");
              }
              if (isFactCompoundMetric(m.metric)) {
                const prefix = encodeMetricIdForColumnName(m.id);
                return m.metric.compoundSettings.components
                  .flatMap((component, k) =>
                    component.factTableId === params.factTableId
                      ? [
                          `, ${compoundComponentColumn(prefix, k)} AS ${compoundComponentColumn(prefix, k)}`,
                        ]
                      : [],
                  )
                  .join("\n");
              }
              const numeratorCol = includesNumerator(m.metric)
                ? `, ${encodeMetricIdForColumnName(m.id)}_value AS ${encodeMetricIdForColumnName(m.id)}_value`
                : "";
              const denominatorCol =
                m.ratioMetric && includesDenominator(m.metric)
                  ? `, ${encodeMetricIdForColumnName(m.id)}_denominator_value AS ${encodeMetricIdForColumnName(m.id)}_denominator_value`
                  : "";
              const nEventsCol =
                includesNumerator(m.metric) && m.quantileMetric === "event"
                  ? `, ${encodeMetricIdForColumnName(m.id)}_n_events AS ${encodeMetricIdForColumnName(m.id)}_n_events`
                  : "";
              return `${numeratorCol}${denominatorCol}${nEventsCol}`;
            })
            .join("\n")}
          , ${this.getSqlDialect().getCurrentTimestamp()} AS refresh_timestamp
          , mt.max_timestamp AS max_timestamp
          , dv.metric_date AS metric_date
          ${useSwitchbackPeriods ? `, dv.period_index AS period_index` : ""}
        FROM __newDailyValues dv
        CROSS JOIN __maxTimestamp mt
)
      `,
      this.getSqlDialect().formatDialect,
    );
  }

  // Generates the statistics query for one slice of an incremental refresh
  // run. `metricSources` carries one entry per fact table referenced by
  // `metrics`:
  //   - 1 entry: same-fact-table metrics (the original incremental refresh
  //     shape — one cache, one stats query).
  //   - 2 entries: cross-fact-table ratio metrics. The two cache tables are
  //     joined on baseIdType and per-metric SQL reads each side from the
  //     cache whose factTableId matches the metric's numerator /
  //     denominator column ref.
  // Source ordering and `m{i}` aliases are derived internally from the
  // metrics' first-appearance order, so the caller-supplied entry order is
  // not significant. Three or more sources are rejected below: only funnels
  // can span up to 5 tables for multifact funnels.
  getIncrementalRefreshStatisticsQuery(
    params: IncrementalRefreshStatisticsQueryParams,
  ): string {
    const exposureQuery = params.exposureQuery;

    if (params.metricSources.length === 0) {
      throw new Error(
        "getIncrementalRefreshStatisticsQuery requires at least one metric source.",
      );
    }

    // Cluster-level metrics join on the cluster id with one row per cluster, so
    // they skip the sub-unit rollup entirely. resolveClusterMetricGrain also
    // enforces that a single query is entirely one grain.
    const {
      clusterSubUnit,
      isClusterLevelGroup: isClusterLevelQuery,
      baseIdType: userIdType,
    } = resolveClusterMetricGrain({
      settings: params.settings,
      metrics: params.metrics,
      exposureIdentifierType: exposureQuery.identifierType,
    });
    const clusterIdColumn =
      clusterSubUnit && !isClusterLevelQuery
        ? exposureQuery.identifierType
        : null;
    const useClusterRollup = clusterIdColumn !== null;
    // Units are built per sub-unit at either grain, as in a full refresh;
    // cluster-level queries then collapse to the cluster (see
    // __experimentUnitsCluster) and join the cluster's own dimensions there
    const unitsIdType = clusterSubUnit ?? userIdType;
    const unitsClusterColumn = clusterSubUnit
      ? exposureQuery.identifierType
      : null;

    // Switchback keeps one (unit, period) cell per observation. The cache and
    // units table both carry period_index.
    const switchbackSettings = params.settings.switchbackSettings;
    const useSwitchbackPeriods = !!switchbackSettings;
    const clusterConsistencyPartitionColumns = useSwitchbackPeriods
      ? ["period_index"]
      : [];
    // Sub-unit cluster switchbacks cluster the sandwich covariance on the
    // region; user and cluster-level switchbacks cluster on baseIdType (handled
    // inside the CTE via scoreKey).
    const switchbackScoreClusterColumn = useSwitchbackPeriods
      ? clusterIdColumn
      : null;

    const includeClusterSubCount =
      isClusterLevelQuery && useSwitchbackPeriods && !!clusterSubUnit;

    // Multi-FT funnels flatten all sources into one table, so column refs
    // must use the bare `m` alias instead of per-source `m{i}`.
    const hasMultiFtFunnelMetrics = params.metrics.some(
      (m) =>
        isFactFunnelMetric(m) &&
        [...new Set(getFactMetricFactTableIds(m))].length > 1,
    );

    const {
      sources,
      metricData,
      percentileData,
      eventQuantileData,
      regressionAdjustedMetrics,
    } = parseExperimentFactMetricsParams(this.getSqlDialect(), {
      ...params,
      // Covariate data joined to single table with `m` alias before columns are extracted
      covariateTableAlias: "m",
      flattenSources: hasMultiFtFunnelMetrics,
    });

    if (sources.length > 5) {
      throw new Error(
        "getIncrementalRefreshStatisticsQuery: at most five fact tables at a time are supported.",
      );
    }

    // Index the caller-supplied entries by factTableId so source-ordering
    // (which is decided here by the SQL layer, not the caller) drives lookup.
    const sourceTableByFactTableId = new Map(
      params.metricSources.map((s) => [s.factTableId, s]),
    );
    // Bidirectional validation: every FT discovered from the metrics must
    // have a caller-supplied table name, and every caller-supplied entry
    // must correspond to a discovered FT (a stray entry would silently
    // never appear in any alias / CTE).
    for (const s of sources) {
      if (!sourceTableByFactTableId.has(s.factTable.id)) {
        throw new Error(
          `getIncrementalRefreshStatisticsQuery: metricSources is missing an entry for fact table "${s.factTable.id}".`,
        );
      }
    }
    const expectedFactTableIds = new Set(sources.map((s) => s.factTable.id));
    for (const s of params.metricSources) {
      if (!expectedFactTableIds.has(s.factTableId)) {
        throw new Error(
          `getIncrementalRefreshStatisticsQuery: metricSources has an entry for fact table "${s.factTableId}" that no metric references.`,
        );
      }
    }

    // Filter units whose conversion window is still open. Callers partition
    // by window so this is the longest cutoff in the slice.
    const maxHoursToConvert = Math.max(
      0,
      ...metricData.map((m) => m.maxHoursToConvert),
    );
    const unitsEndDate = getExperimentEndDate(
      params.settings,
      maxHoursToConvert,
      params.asOf,
    );
    const unitsWhereConditions: string[] = [];
    if (params.settings.skipPartialData) {
      unitsWhereConditions.push(
        `e.first_exposure_timestamp <= ${this.getSqlDialect().toTimestamp(unitsEndDate)}`,
      );
    }
    let unitsClusterConsistencyJoin = "";
    if (unitsClusterColumn) {
      // Drop sub-units that map to more than one cluster (marked '__multiple__'
      // at units build).
      unitsWhereConditions.push(
        getSingleClusterPerUnitCondition({
          clusterIdColumn: unitsClusterColumn,
          tableAlias: "e",
        }),
      );
      unitsClusterConsistencyJoin = getConsistentClusterJoin({
        sourceTable: params.unitsSourceTableFullName,
        clusterIdColumn: unitsClusterColumn,
        tableAlias: "e",
        partitionColumns: clusterConsistencyPartitionColumns,
      });
    }
    const unitsWhere = unitsWhereConditions.length
      ? `WHERE ${unitsWhereConditions.join(" AND ")}`
      : "";

    // Every FT that hosts at least one side of an RA metric must also have
    // a covariate cache. The metric-data layer unconditionally references
    // `c.<alias>_covariate_value` (and `_covariate_denominator` for ratio
    // metrics) for every RA metric, so a missing covariate cache would
    // generate SQL that references a column the source CTE never projects.
    if (regressionAdjustedMetrics.length > 0) {
      for (const s of sources) {
        const needsCovariateCache = regressionAdjustedMetrics.some(
          (data) =>
            data.metric.numerator?.factTableId === s.factTable.id ||
            compoundComponentsForSource(data, s.index).length > 0 ||
            (data.ratioMetric &&
              data.metric.denominator?.factTableId === s.factTable.id),
        );
        if (
          needsCovariateCache &&
          !sourceTableByFactTableId.get(s.factTable.id)?.covariateTableFullName
        ) {
          throw new Error(
            `getIncrementalRefreshStatisticsQuery: metricSources is missing a covariateTableFullName for fact table "${s.factTable.id}" which hosts regression-adjusted metrics.`,
          );
        }
      }
    }

    // `sources[i]` is the canonical source-i for this query — its
    // `factTable.id` resolves to a `tableFullName` (and optional covariate
    // cache) via the caller's array. All downstream loops iterate `sources`
    // (not the caller's array) so source order is purely an internal SQL
    // detail.
    const tableFullNameForSource = (i: number): string =>
      // Validated above that this entry exists.
      sourceTableByFactTableId.get(sources[i].factTable.id)!.tableFullName;
    // Each FT can have its own covariate cache (only the side(s) it hosts
    // get materialized in it). Cross-FT ratio CUPED is supported by pairing
    // the numerator FT's covariate cache for `_value` and the denominator
    // FT's for `_denominator_value`. Returns undefined when the caller did
    // not pass a covariate cache for this source — the covariate join for
    // source i is then skipped (and the validation above guarantees no RA
    // metric expects it).
    const covariateTableForSource = (i: number): string | undefined =>
      sourceTableByFactTableId.get(sources[i].factTable.id)
        ?.covariateTableFullName;

    const percentileTableIndices = new Set<number>(
      percentileData.map((p) => p.sourceIndex),
    );

    // exploratory dimensions
    const {
      experimentDimensions,
      unitDimensions,
      dateDimension,
      dateCutoffDimension,
      comboDimension,
    } = processDimensions(
      this.getSqlDialect(),
      params.dimensionsForAnalysis,
      params.settings,
      params.activationMetric,
    );

    // A dim keyed on the cluster joins through the units table's cluster column
    // rather than an identity join
    const getUnitDimensionJoinIdType = (
      d: (typeof unitDimensions)[number],
    ): string =>
      unitsClusterColumn !== null &&
      d.dimension.userIdType === unitsClusterColumn
        ? unitsClusterColumn
        : unitsIdType;

    const idTypeObjects = [
      [unitsIdType],
      ...unitDimensions
        .filter((d) => getUnitDimensionJoinIdType(d) === unitsIdType)
        .map((d) => [d.dimension.userIdType]),
    ];

    // Identity joins here only serve the dimension CTEs
    const { idJoinMap, idJoinSQL } = getIdentitiesCTE(
      this.getSqlDialect(),
      this.datasource.settings,
      {
        objects: idTypeObjects,
        from: params.settings.startDate,
        to: params.settings.endDate,
        forcedBaseIdType: unitsIdType,
        experimentId: params.settings.experimentId,
      },
    );
    const baseIdType = userIdType;

    // A cluster-level query resolves a dim keyed on the cluster once per
    // cluster, after the collapse, where the cluster's first exposure is known;
    // every other dim resolves per sub-unit before it
    const clusterUnitDimensions = unitDimensions.filter(
      (d) =>
        isClusterLevelQuery && getUnitDimensionJoinIdType(d) === baseIdType,
    );
    const subUnitDimensions = unitDimensions.filter(
      (d) => !clusterUnitDimensions.includes(d),
    );
    // Static dims join inside __experimentUnits. A timed dim's query returns
    // many rows per unit, so each one is reduced afterwards to the unit's
    // single value at first exposure, in its own CTE (see getUnitDimensionChain)
    const staticUnitDimensions = subUnitDimensions.filter(
      (d) => !isTimedDimension(d.dimension),
    );
    const timedUnitDimensions = subUnitDimensions.filter((d) =>
      isTimedDimension(d.dimension),
    );
    const unitDimensionCols = staticUnitDimensions.map((d) => ({
      // override value with an aggregate that will get one value per unit
      value: getDimensionValuePerUnit(this.getSqlDialect(), d),
      alias: getDimensionCol(this.getSqlDialect(), d).alias,
    }));
    const chainedUnitDimensionCols = [
      ...timedUnitDimensions,
      ...clusterUnitDimensions,
    ].map((d) => {
      const alias = getDimensionCol(this.getSqlDialect(), d).alias;
      return { value: alias, alias };
    });

    // Bucket a dimension by its saved values when it has any, as the units
    // query does
    const experimentDimensionCols = experimentDimensions.map((d) => {
      const col = getDimensionCol(this.getSqlDialect(), d);
      return d.specifiedSlices?.length
        ? {
            value: getDimensionInStatement(
              this.getSqlDialect(),
              col.alias,
              d.specifiedSlices,
            ),
            alias: col.alias,
          }
        : col;
    });
    const precomputedDimensionCols: DimensionColumnData[] =
      params.dimensionsForPrecomputation.map((d) => {
        const col = getDimensionCol(this.getSqlDialect(), d);
        // override value with case when statement for precomputed dimensions
        const value = getDimensionInStatement(
          this.getSqlDialect(),
          col.alias,
          d.specifiedSlices,
        );
        return {
          value,
          alias: col.alias,
        };
      });
    const dateDimensionCol = dateDimension
      ? getDimensionCol(this.getSqlDialect(), dateDimension)
      : undefined;
    const dateCutoffDimensionCol = dateCutoffDimension
      ? getDimensionCol(this.getSqlDialect(), dateCutoffDimension)
      : undefined;
    // References constituent aliases, so it must be computed in a wrapper CTE
    // on top of __experimentUnits rather than alongside them
    const comboDimensionCol = comboDimension
      ? getDimensionCol(this.getSqlDialect(), comboDimension)
      : undefined;

    const nonUnitDimensionCols = [
      ...experimentDimensionCols,
      ...(dateDimensionCol ? [dateDimensionCol] : []),
      ...(dateCutoffDimensionCol ? [dateCutoffDimensionCol] : []),
      ...precomputedDimensionCols,
    ];
    const allDimensionCols = [
      ...nonUnitDimensionCols,
      ...unitDimensionCols,
      ...chainedUnitDimensionCols,
    ];
    // When analyzing a combo, its constituents exist only to be materialized
    // in the units CTEs; the analysis groups by the combined column alone
    const analysisDimensionCols = comboDimensionCol
      ? [{ value: comboDimensionCol.alias, alias: comboDimensionCol.alias }]
      : allDimensionCols;

    const unitDimensionJoinsSQL = staticUnitDimensions
      .map((d) => {
        const joinIdType = getUnitDimensionJoinIdType(d);
        return `LEFT JOIN __dim_unit_${d.dimension.id} __dim_unit_${d.dimension.id} ON (
          ${this.getSqlDialect().castToString(`__dim_unit_${d.dimension.id}.${joinIdType}`)} = e.${joinIdType}
        )`;
      })
      .join("\n");

    // The stored units table keeps its ids as strings and its
    // first_exposure_timestamp as a native TIMESTAMP
    const unitsTableChain = {
      getJoinIdType: getUnitDimensionJoinIdType,
      stringIds: true,
      castExposure: true,
    };
    const subUnitTimedChain = getUnitDimensionChain(this.getSqlDialect(), {
      ...unitsTableChain,
      dimensions: timedUnitDimensions,
      sourceCte: "__experimentUnits",
      cteName: "__experimentUnitsTimed",
      stepPrefix: "__experimentUnitsTimed",
      rowIdType: unitsIdType,
      switchback: useSwitchbackPeriods,
      carriedColumns: [
        unitsIdType,
        ...(unitsClusterColumn ? [unitsClusterColumn] : []),
        ...(useSwitchbackPeriods ? ["period_index"] : []),
        "variation",
        "first_exposure_timestamp",
        ...nonUnitDimensionCols.map((c) => c.alias),
        ...unitDimensionCols.map((c) => c.alias),
      ],
    });
    const clusterDimensionAliases = new Set(
      clusterUnitDimensions.map(
        (d) => getDimensionCol(this.getSqlDialect(), d).alias,
      ),
    );
    const collapsedDimensionCols = allDimensionCols.filter(
      (c) => !clusterDimensionAliases.has(c.alias),
    );
    // Same collapse as a full refresh: a cluster whose sub-units disagree on a
    // dimension has no single value for it
    const clusterUnitsCte = isClusterLevelQuery
      ? `, __experimentUnitsCluster AS (
        SELECT
          u.${baseIdType} AS ${baseIdType}
          ${useSwitchbackPeriods ? `, u.period_index AS period_index` : ""}
          , ${this.getSqlDialect().ifElse(
            "COUNT(DISTINCT u.variation) > 1",
            "'__multiple__'",
            "MAX(u.variation)",
          )} AS variation
          ${
            includeClusterSubCount
              ? `, COUNT(DISTINCT u.${unitsIdType}) AS sub_count`
              : ""
          }
          , MIN(u.first_exposure_timestamp) AS first_exposure_timestamp
          ${collapsedDimensionCols
            .map(
              (d) =>
                `, ${this.getSqlDialect().ifElse(
                  `COUNT(DISTINCT u.${d.alias}) > 1`,
                  "'__multiple__'",
                  this.getSqlDialect().castToString(`MAX(u.${d.alias})`),
                )} AS ${d.alias}`,
            )
            .join("")}
        FROM ${subUnitTimedChain.cteName} u
        GROUP BY
          u.${baseIdType}${useSwitchbackPeriods ? `\n          , u.period_index` : ""}
      )`
      : "";
    const clusterDimensionChain = getUnitDimensionChain(this.getSqlDialect(), {
      ...unitsTableChain,
      dimensions: clusterUnitDimensions,
      sourceCte: "__experimentUnitsCluster",
      cteName: "__experimentUnitsClusterDims",
      stepPrefix: "__experimentUnitsClusterDims",
      rowIdType: baseIdType,
      carriedColumns: [
        baseIdType,
        ...(useSwitchbackPeriods ? ["period_index"] : []),
        ...(includeClusterSubCount ? ["sub_count"] : []),
        "variation",
        "first_exposure_timestamp",
        ...collapsedDimensionCols.map((c) => c.alias),
      ],
      switchback: useSwitchbackPeriods,
    });
    const resolvedUnitsCteName = isClusterLevelQuery
      ? clusterDimensionChain.cteName
      : subUnitTimedChain.cteName;
    const unitsCteName = comboDimensionCol
      ? "__experimentUnitsFinal"
      : resolvedUnitsCteName;

    // Source-index → alias suffix conventions: source 0 is "" (so its table
    // alias is `m` and CTE name is `__metricSourceData`/`__metricDataAggregated`),
    // sources ≥1 get the source index appended (`m1`, `m2`, ...). This
    // matches the convention used elsewhere by getMetricData.
    const sourceSuffix = (i: number) => (i === 0 ? "" : String(i));
    const tableAliasForSource = (i: number) => `m${sourceSuffix(i)}`;

    // For each metric anchored in this source, decide which columns this
    // source's aggregated CTE materializes. Source membership is read off
    // each metric's pre-baked `numeratorSourceIndex` / `denominatorSourceIndex`
    // — a cross-FT ratio metric contributes only one side per source;
    // same-FT metrics carry both sides in one source.
    const aggregateColumnsForSource = (i: number) =>
      metricData
        .filter(
          (data) =>
            data.numeratorSourceIndex === i ||
            // Only a ratio metric materializes a denominator cache column here.
            // A cluster-ratio conversion denominator is computed in
            // __clusterRollup.
            (data.ratioMetric && data.denominatorSourceIndex === i) ||
            data.funnelStepSourceIndices.includes(i) ||
            data.compoundComponentSourceIndices.includes(i),
        )
        .map((data) => {
          if (isFactCompoundMetric(data.metric)) {
            const prefix = encodeMetricIdForColumnName(data.metric.id);
            return compoundComponentsForSource(data, i)
              .map(
                (k) =>
                  `, SUM(umj.${compoundComponentColumn(prefix, k)}) AS ${compoundComponentColumn(prefix, k)}`,
              )
              .join("\n");
          }
          if (isFactFunnelMetric(data.metric)) {
            const prefix = encodeMetricIdForColumnName(data.metric.id);
            const alias = data.alias;
            return (data.metric.funnelSettings?.steps ?? [])
              .map((step, stepIndex) => {
                if (step.factTableId !== sources[i].factTable.id) return "";
                // Step 0 is a pre-resolved scalar (windowed or not) — merge
                // across days with MIN. Later steps stay candidate arrays.
                if (stepIndex === 0) {
                  return `, MIN(umj.${funnelStepResolvedTsColumn(prefix, 0)}) AS ${funnelStepResolvedTsColumn(alias, 0)}`;
                }
                return `, ${this.getSqlDialect().arrayConcatAgg(
                  `umj.${funnelStepArrayColumn(prefix, stepIndex)}`,
                )} AS ${funnelStepArrayColumn(alias, stepIndex)}`;
              })
              .join("\n");
          }
          const isNumeratorSide = data.numeratorSourceIndex === i;
          const isDenominatorSide =
            data.ratioMetric && data.denominatorSourceIndex === i;
          const reAggFunction = data.numeratorAggFns.reAggregationFunction;
          const denomReAggFunction =
            data.denominatorAggFns.reAggregationFunction;
          const numeratorCol = isNumeratorSide
            ? `, ${reAggFunction(`umj.${encodeMetricIdForColumnName(data.metric.id)}_value`)} AS ${encodeMetricIdForColumnName(data.metric.id)}_value`
            : "";
          const denominatorCol =
            isDenominatorSide && denomReAggFunction
              ? `, ${denomReAggFunction(`umj.${encodeMetricIdForColumnName(data.metric.id)}_denominator_value`)} AS ${encodeMetricIdForColumnName(data.metric.id)}_denominator_value`
              : "";
          const nEventsCol =
            isNumeratorSide && data.quantileMetric === "event"
              ? `, SUM(COALESCE(umj.${encodeMetricIdForColumnName(data.metric.id)}_n_events, 0)) AS ${encodeMetricIdForColumnName(data.metric.id)}_n_events`
              : "";
          return `${numeratorCol}${denominatorCol}${nEventsCol}`;
        })
        .join("\n");

    // TODO(incremental-refresh): Handle activation metric in dimensions
    // like in getExperimentFactMetricsQuery
    // TODO(incremental-refresh): Validate with existing columns
    return format(
      `
      WITH 
      ${idJoinSQL}
      ${sources
        .map(
          (_, i) =>
            `${i === 0 ? "" : ", "}__metricSourceData${sourceSuffix(i)} AS (
        SELECT * FROM ${tableFullNameForSource(i)}
      )`,
        )
        .join("\n")}
      ${unitDimensions
        .map(
          (d) =>
            `, __dim_unit_${d.dimension.id} AS (${getDimensionCTE(
              d.dimension,
              getUnitDimensionJoinIdType(d),
              idJoinMap,
              this.getSqlDialect(),
            )})`,
        )
        .join("\n")}
      , __experimentUnits AS (${
        staticUnitDimensions.length > 0
          ? `SELECT
            e.${unitsIdType} AS ${unitsIdType}
            ${unitsClusterColumn ? `, MAX(e.${unitsClusterColumn}) AS ${unitsClusterColumn}` : ""}
            ${useSwitchbackPeriods ? `, e.period_index AS period_index` : ""}
            , MIN(e.variation) AS variation
            , MIN(e.first_exposure_timestamp) AS first_exposure_timestamp
            ${unitDimensionCols.map((d) => `, ${d.value} AS ${d.alias}`).join("")}
            ${nonUnitDimensionCols.map((d) => `, MIN(${d.value}) AS ${d.alias}`).join("")}
          FROM ${params.unitsSourceTableFullName} e
          ${unitsClusterConsistencyJoin}
          ${unitDimensionJoinsSQL}
          ${unitsWhere}
          GROUP BY
            e.${unitsIdType}${useSwitchbackPeriods ? `\n            , e.period_index` : ""}
      `
          : `SELECT
          e.${unitsIdType} AS ${unitsIdType}
          ${unitsClusterColumn ? `, e.${unitsClusterColumn} AS ${unitsClusterColumn}` : ""}
          ${useSwitchbackPeriods ? `, e.period_index AS period_index` : ""}
          , e.variation AS variation
          , e.first_exposure_timestamp AS first_exposure_timestamp
          ${nonUnitDimensionCols.map((d) => `, ${d.value} AS ${d.alias}`).join("")}
        FROM ${params.unitsSourceTableFullName} e
        ${unitsClusterConsistencyJoin}
        ${unitsWhere}`
      })
      ${subUnitTimedChain.sql}
      ${clusterUnitsCte}
      ${clusterDimensionChain.sql}
      ${
        comboDimensionCol
          ? `, __experimentUnitsFinal AS (
        SELECT
          u.*
          , ${comboDimensionCol.value} AS ${comboDimensionCol.alias}
        FROM ${resolvedUnitsCteName} u
      )`
          : ""
      }
      ${sources
        .map(
          (_, i) => `, __metricDataAggregated${sourceSuffix(i)} AS (
        SELECT
          ${baseIdType}
          ${useSwitchbackPeriods ? `, period_index` : ""}
          ${aggregateColumnsForSource(i)}
        FROM __metricSourceData${sourceSuffix(i)} umj
        GROUP BY
          ${baseIdType}${useSwitchbackPeriods ? `\n          , period_index` : ""}
      )`,
        )
        .join("\n")}
      ${
        // __eventQuantileSketch: pass 1 of two-pass KLL rank recovery — merge
        // per-user sketches by variation+dimension. __eventQuantileMetric
        // below extracts the quantile grid (including q_hat) from these
        // merged sketches; __joinedData then uses q_hat as the threshold for
        // per-user rank recovery (pass 2).
        //
        // Cross-FT note: event quantile metrics cannot be cross-FT ratios
        // (an event quantile is a single-column metric), so every quantile
        // metric's KLL sketch lives in its numerator source's aggregated CTE.
        eventQuantileData.length > 0
          ? `
      , __eventQuantileSketch AS (
        SELECT
          u.variation AS variation
          ${analysisDimensionCols.map((c) => `, u.${c.alias} AS ${c.alias}`).join("")}
          ${metricData
            .filter((d) => d.quantileMetric === "event")
            .map(
              (d) =>
                `, ${this.getSqlDialect().quantileSketchMergePartial(`${tableAliasForSource(d.numeratorSourceIndex)}.${encodeMetricIdForColumnName(d.metric.id)}_value`)} AS ${d.alias}_sketch`,
            )
            .join("\n")}
        FROM ${unitsCteName} u
        ${sources
          .map(
            (_, i) =>
              `INNER JOIN __metricDataAggregated${sourceSuffix(i)} ${tableAliasForSource(i)} ON u.${baseIdType} = ${tableAliasForSource(i)}.${baseIdType}`,
          )
          .join("\n")}
        GROUP BY
          u.variation
          ${analysisDimensionCols.map((c) => `, u.${c.alias}`).join("")}
      )
      , __eventQuantileMetric AS (
        SELECT
          variation
          ${analysisDimensionCols.map((c) => `, ${c.alias}`).join("")}
          ${metricData
            .filter((d) => d.quantileMetric === "event")
            .map((d) =>
              this.getQuantileSketchGridColumns(
                d.metricQuantileSettings,
                `${d.alias}_sketch`,
                `${d.alias}_`,
              ),
            )
            .join("\n")}
        FROM __eventQuantileSketch
      )
      `
          : ""
      }
      ${sources
        .map((_, i) => {
          // Emit one __joinedData{i} CTE per source so the downstream stats
          // CTE can LEFT JOIN multiple `m`/`m1`/... aliases — mirroring the
          // inline experiment-fact-metrics-query path. Each CTE holds only
          // the columns the metric-data layer expects to read from that
          // source: numerator-side (`_value`, `_n_events`) when the metric's
          // numerator FT == source i, and denominator-side (`_denominator`)
          // when the metric's denominator FT == source i. Same-FT metrics
          // contribute both columns in one source; cross-FT metrics
          // contribute their numerator/denominator to different sources.
          const localAlias = tableAliasForSource(i);
          const aggregatedTable = `__metricDataAggregated${sourceSuffix(i)}`;
          const isSource0 = i === 0;
          const metricColumns = metricData
            .map((data) => {
              const numeratorHere = data.numeratorSourceIndex === i;
              const denominatorHere =
                data.ratioMetric && data.denominatorSourceIndex === i;
              const funnelStepHere = data.funnelStepSourceIndices.includes(i);
              const compoundComponentsHere = compoundComponentsForSource(
                data,
                i,
              );
              if (
                !numeratorHere &&
                !denominatorHere &&
                !funnelStepHere &&
                !compoundComponentsHere.length
              )
                return "";

              if (isFactCompoundMetric(data.metric)) {
                const prefix = encodeMetricIdForColumnName(data.metric.id);
                return compoundComponentsHere
                  .map(
                    (k) =>
                      `, ${localAlias}.${compoundComponentColumn(prefix, k)} AS ${compoundComponentColumn(data.alias, k)}`,
                  )
                  .join("\n");
              }

              if (isFactFunnelMetric(data.metric)) {
                const alias = data.alias;
                return (data.metric.funnelSettings?.steps ?? [])
                  .map((step, stepIndex) => {
                    if (step.factTableId !== sources[i].factTable.id) return "";
                    // Step 0 is a resolved-ts scalar; later steps are arrays.
                    const col =
                      stepIndex === 0
                        ? funnelStepResolvedTsColumn(alias, 0)
                        : funnelStepArrayColumn(alias, stepIndex);
                    return `, ${localAlias}.${col} AS ${col}`;
                  })
                  .join("\n");
              }

              // Event quantiles are non-ratio and always live entirely in a
              // single source — the kllRankApprox path needs `qm` (the
              // sketch threshold), which only the source 0 CTE joins in.
              if (data.quantileMetric === "event" && numeratorHere) {
                // Two-pass KLL rank recovery: __eventQuantileMetric provides
                // the global q_hat per variation+dimension (pass 1). Here we
                // extract a 100-point CDF from each user's merged sketch and
                // count the fraction below q_hat to recover a per-user
                // "count below threshold" with ±0.5% rank precision (pass 2).
                // This preserves per-user variance in both event volume and
                // fraction-below-threshold, so the cluster-adjusted variance
                // estimator in QuantileClusteredStatistic is correct.
                // Note: ignoreZeros for event quantiles is handled upstream
                // in addCaseWhenTimeFilter (zeros are filtered out of
                // __newMetricRows before sketching, so they never enter the
                // KLL sketch or n_events).
                const nEventsCol = `COALESCE(${localAlias}.${encodeMetricIdForColumnName(data.metric.id)}_n_events, 0)`;
                const sketchCol = `${localAlias}.${encodeMetricIdForColumnName(data.metric.id)}_value`;
                const thresholdCol = `qm.${data.alias}_quantile`;
                return `, ${this.getSqlDialect().quantileSketchRankApprox(sketchCol, thresholdCol, nEventsCol, 100)} AS ${data.alias}_value
                , ${nEventsCol} AS ${data.alias}_n_events`;
              }

              const parts: string[] = [];
              if (numeratorHere) {
                // Unit quantiles with ignoreZeros: reAggregationFunction
                // already returns NULLIF(..., 0) so _value is NULL for
                // zero-sum users. Preserve that NULL here (don't COALESCE)
                // so approxQuantile excludes them. For all other metrics
                // COALESCE is correct — a NULL from the LEFT JOIN means
                // zero events for that user.
                const nullIfZero =
                  data.quantileMetric === "unit" &&
                  data.metricQuantileSettings.ignoreZeros;
                const valueCol = nullIfZero
                  ? `${localAlias}.${encodeMetricIdForColumnName(data.metric.id)}_value`
                  : `COALESCE(${localAlias}.${encodeMetricIdForColumnName(data.metric.id)}_value, 0)`;
                parts.push(
                  `, ${data.aggregatedValueTransformation({
                    column: valueCol,
                    initialTimestampColumn: "u.first_exposure_timestamp",
                    analysisEndDate: params.settings.endDate,
                  })} AS ${data.alias}_value`,
                );
              }
              if (denominatorHere) {
                parts.push(
                  `, ${data.aggregatedValueTransformation({
                    column: `COALESCE(${localAlias}.${encodeMetricIdForColumnName(data.metric.id)}_denominator_value, 0)`,
                    initialTimestampColumn: "u.first_exposure_timestamp",
                    analysisEndDate: params.settings.endDate,
                  })} AS ${data.alias}_denominator`,
                );
              }
              return parts.join("\n");
            })
            .filter((s) => s.length > 0)
            .join("\n");

          // Each source's `__joinedData{i}` LEFT JOINs its own covariate
          // cache (when one exists) and projects only the side(s) that
          // cache materializes — numerator-side `_covariate_value` when
          // this source is the metric's numerator FT, denominator-side
          // `_covariate_denominator` when this source is the metric's
          // denominator FT. Same-FT RA metrics carry both sides in one
          // source; cross-FT RA metrics split across the two sources, and
          // the metric-data layer's column refs (`m{numeratorIdx}.`,
          // `m{denominatorIdx}.`) already point at the right alias.
          const covariateTable = covariateTableForSource(i);
          const sourceFactTableId = sources[i].factTable.id;
          const localCovariatePairs = regressionAdjustedMetrics
            .map((data) => {
              const numeratorHere =
                data.metric.numerator?.factTableId === sourceFactTableId;
              const denominatorHere =
                data.ratioMetric &&
                data.metric.denominator?.factTableId === sourceFactTableId;
              const compoundComponentsHere = compoundComponentsForSource(
                data,
                i,
              );
              return {
                data,
                numeratorHere,
                denominatorHere,
                compoundComponentsHere,
                hasAnything:
                  numeratorHere ||
                  denominatorHere ||
                  compoundComponentsHere.length > 0,
              };
            })
            .filter((p) => p.hasAnything);
          const covariateColumns = localCovariatePairs
            .map(
              ({
                data,
                numeratorHere,
                denominatorHere,
                compoundComponentsHere,
              }) => {
                const compoundCols = compoundComponentsHere
                  .map((k) => {
                    const col = compoundCovariateComponentColumn(data.alias, k);
                    return `, c.${col} AS ${col}`;
                  })
                  .join("");
                const numeratorCol = numeratorHere
                  ? `, c.${data.alias}_covariate_value AS ${data.alias}_covariate_value`
                  : "";
                const denominatorCol = denominatorHere
                  ? `, c.${data.alias}_covariate_denominator AS ${data.alias}_covariate_denominator`
                  : "";
                return `${compoundCols}${numeratorCol}${denominatorCol}`;
              },
            )
            .join("\n");
          const covariateInnerColumns = localCovariatePairs
            .map(
              ({
                data,
                numeratorHere,
                denominatorHere,
                compoundComponentsHere,
              }) => {
                const compoundCols = compoundComponentsHere
                  .map(
                    (k) =>
                      `, MAX(${compoundComponentColumn(encodeMetricIdForColumnName(data.id), k)}) AS ${compoundCovariateComponentColumn(data.alias, k)}`,
                  )
                  .join("");
                const numeratorCol = numeratorHere
                  ? `, MAX(${encodeMetricIdForColumnName(data.id)}_value) AS ${data.alias}_covariate_value`
                  : "";
                const denominatorCol = denominatorHere
                  ? `, MAX(${encodeMetricIdForColumnName(data.id)}_denominator_value) AS ${data.alias}_covariate_denominator`
                  : "";
                return `${compoundCols}${numeratorCol}${denominatorCol}`;
              },
            )
            .join("\n");
          const covariateJoin =
            covariateTable && localCovariatePairs.length > 0
              ? `LEFT JOIN (
                  SELECT
                    ${baseIdType}
                    ${covariateInnerColumns}
                  FROM ${covariateTable}
                  GROUP BY ${baseIdType}
                ) c ON u.${baseIdType} = c.${baseIdType}`
              : "";
          const eventQuantileJoin =
            isSource0 && eventQuantileData.length > 0
              ? `LEFT JOIN __eventQuantileMetric qm ON (
                    qm.variation = u.variation
                    ${analysisDimensionCols.map((c) => `AND qm.${c.alias} = u.${c.alias}`).join("\n")}
                  )`
              : "";

          // Single-FT funnels resolve per-source; multifact funnels are
          // resolved after flattening all sources (below the per-source loop).
          const funnelMetricsForSource: FunnelMetricForResolution[] =
            metricData.flatMap((data) => {
              if (
                !isFactFunnelMetric(data.metric) ||
                data.numeratorSourceIndex !== i
              )
                return [];
              const ftIds = [
                ...new Set(getFactMetricFactTableIds(data.metric)),
              ];
              if (ftIds.length > 1) return [];
              return [{ metric: data.metric, alias: data.alias }];
            });
          const hasFunnel = funnelMetricsForSource.length > 0;
          // Multi-FT funnels resolve after flattening, but source 0's
          // __joinedData still needs first_exposure_timestamp for the
          // resolution chain.
          const hasMultiFtFunnelStep =
            isSource0 &&
            metricData.some(
              (d) =>
                isFactFunnelMetric(d.metric) &&
                [...new Set(getFactMetricFactTableIds(d.metric))].length > 1,
            );
          const joinedTableName = hasFunnel
            ? `__joinedDataSteps${sourceSuffix(i)}`
            : `__joinedData${sourceSuffix(i)}`;
          const needsExposureCol = hasFunnel || hasMultiFtFunnelStep;
          const exposureCol = needsExposureCol
            ? `, ${this.getSqlDialect().castUserDateCol(
                "u.first_exposure_timestamp",
              )} AS first_exposure_timestamp`
            : "";

          const joinCte = `
        , ${joinedTableName} AS (
            SELECT
              u.${baseIdType}
              ${
                isSource0
                  ? `${analysisDimensionCols.map((d) => `, u.${d.alias} AS ${d.alias}`).join("")}
              , u.variation${
                useSwitchbackPeriods
                  ? `\n              , u.period_index AS period_index`
                  : ""
              }${
                // Carry the cluster id on source 0 so the cluster rollup (or the
                // switchback sandwich) can key on it.
                clusterIdColumn
                  ? `\n              , u.${clusterIdColumn} AS ${clusterIdColumn}`
                  : ""
              }${
                includeClusterSubCount
                  ? `\n              , u.sub_count AS sub_count`
                  : ""
              }`
                  : useSwitchbackPeriods
                    ? `\n              , u.period_index AS period_index`
                    : ""
              }
              ${exposureCol}
              ${metricColumns}
              ${covariateColumns}
            FROM ${unitsCteName} u
            LEFT JOIN ${aggregatedTable} ${localAlias} ON u.${baseIdType} = ${localAlias}.${baseIdType}${
              useSwitchbackPeriods
                ? ` AND u.period_index = ${localAlias}.period_index`
                : ""
            }
            ${covariateJoin}
            ${eventQuantileJoin}
        )`;

          if (!hasFunnel) return joinCte;

          const funnelWorkingCols = getFunnelWorkingColumns(
            funnelMetricsForSource,
            sources[i].factTable.id,
          );
          const funnelPassthroughCols = getFunnelPassthroughColumns({
            baseIdType,
            dimensionCols: analysisDimensionCols,
            includeVariationAndDimensions: isSource0,
            metricData,
            covariatePairs: localCovariatePairs.map((p) => ({
              data: p.data,
              includeNumerator: p.numeratorHere,
              includeDenominator: !!p.denominatorHere,
            })),
            sourceIndex: i,
          });

          return (
            joinCte +
            getFunnelResolutionCTEs(this.getSqlDialect(), {
              funnelMetrics: funnelMetricsForSource,
              sourceTableName: joinedTableName,
              terminalTableName: `__joinedData${sourceSuffix(i)}`,
              resolveTablePrefix: `__funnelResolveInc${sourceSuffix(i)}_`,
              exposureColumn: "first_exposure_timestamp",
              sourcePassthroughColumns: funnelPassthroughCols.filter(
                (c) => !funnelWorkingCols.has(c),
              ),
            })
          );
        })
        .join("\n")}
      ${(() => {
        // Multifact funnels: steps span multiple sources. Flatten all
        // per-source __joinedData CTEs into one row per user, then resolve.
        const multiFtFunnelMetrics: FunnelMetricForResolution[] =
          metricData.flatMap((data) => {
            if (!isFactFunnelMetric(data.metric)) return [];
            const ftIds = [...new Set(getFactMetricFactTableIds(data.metric))];
            if (ftIds.length <= 1) return [];
            return [{ metric: data.metric, alias: data.alias }];
          });
        if (multiFtFunnelMetrics.length === 0) return "";

        // Collect output columns from sources >0 for the flattened join.
        const sourceColumnsByIndex = new Map<number, string[]>();
        for (const data of metricData) {
          if (isFactCompoundMetric(data.metric)) {
            data.compoundComponentSourceIndices.forEach((sourceIdx, k) => {
              if (sourceIdx === 0) return; // source 0 comes via m.*
              const existing = sourceColumnsByIndex.get(sourceIdx) ?? [];
              existing.push(compoundComponentColumn(data.alias, k));
              if (data.regressionAdjusted) {
                existing.push(compoundCovariateComponentColumn(data.alias, k));
              }
              sourceColumnsByIndex.set(sourceIdx, existing);
            });
          } else if (!isFactFunnelMetric(data.metric)) {
            // Non-funnel metrics: value/denominator columns
            const addCol = (sourceIdx: number, col: string) => {
              const existing = sourceColumnsByIndex.get(sourceIdx) ?? [];
              existing.push(col);
              sourceColumnsByIndex.set(sourceIdx, existing);
            };
            if (data.numeratorSourceIndex !== 0) {
              addCol(data.numeratorSourceIndex, `${data.alias}_value`);
              if (data.quantileMetric === "event")
                addCol(data.numeratorSourceIndex, `${data.alias}_n_events`);
            }
            if (data.ratioMetric && data.denominatorSourceIndex !== 0) {
              addCol(data.denominatorSourceIndex, `${data.alias}_denominator`);
            }
          } else {
            // Funnel metrics: step columns
            const ftIds = [...new Set(getFactMetricFactTableIds(data.metric))];
            if (ftIds.length <= 1) continue;
            for (const step of data.metric.funnelSettings?.steps ?? []) {
              const sourceIdx = sources.findIndex(
                (s) => s.factTable.id === step.factTableId,
              );
              if (sourceIdx <= 0) continue; // source 0 comes via m.*
              const stepIndex = data.metric.funnelSettings!.steps.indexOf(step);
              const col =
                stepIndex === 0
                  ? funnelStepResolvedTsColumn(data.alias, 0)
                  : funnelStepArrayColumn(data.alias, stepIndex);
              const existing = sourceColumnsByIndex.get(sourceIdx) ?? [];
              existing.push(col);
              sourceColumnsByIndex.set(sourceIdx, existing);
            }
          }
        }
        const flattenedSourceColumns = sources
          .filter((s) => s.index !== 0 && sourceColumnsByIndex.has(s.index))
          .map((s) => ({
            index: s.index,
            columns: sourceColumnsByIndex.get(s.index) ?? [],
          }));

        const flattenCte = getFlattenedUnitMetricsCTE({
          tableName: "__unitMetricsBase",
          perUserAggTableName: "__joinedData",
          sourceColumns: flattenedSourceColumns,
          baseIdType,
        });

        const funnelWorkingCols = getFunnelWorkingColumns(multiFtFunnelMetrics);
        const funnelPassthroughCols = getFunnelPassthroughColumns({
          baseIdType,
          dimensionCols: analysisDimensionCols,
          includeVariationAndDimensions: true,
          metricData,
          sourceIndex: null,
        });

        const resolutionCtes = getFunnelResolutionCTEs(this.getSqlDialect(), {
          funnelMetrics: multiFtFunnelMetrics,
          sourceTableName: "__unitMetricsBase",
          terminalTableName: "__unitMetrics",
          resolveTablePrefix: "__funnelResolveIncMultiFt_",
          exposureColumn: "first_exposure_timestamp",
          sourcePassthroughColumns: funnelPassthroughCols.filter(
            (c) => !funnelWorkingCols.has(c),
          ),
        });

        return flattenCte + resolutionCtes;
      })()}
      ${sources
        .filter((s) => percentileTableIndices.has(s.index))
        .map(
          (s) => `
        , __capValue${sourceSuffix(s.index)} AS (
            ${this.getSqlDialect().percentileCapSelectClause(
              percentileData.filter((p) => p.sourceIndex === s.index),
              `__joinedData${sourceSuffix(s.index)}`,
            )}
        )
        `,
        )
        .join("")}
      ${
        // Cluster experiment (sub-unit metrics): cap each sub-unit's value and
        // sum up to one row per cluster. The statistics CTE then reads the
        // already-capped, already-rolled-up values directly. Switchbacks skip
        // the rollup — the sandwich covariance clusters on the region itself.
        clusterIdColumn && !useSwitchbackPeriods
          ? `, __clusterRollup AS (${getClusterRollupCTE({
              dimensionCols: analysisDimensionCols,
              metricData,
              baseIdType,
              clusterIdColumn,
              perUserAggTableName: "__joinedData",
              capValueTableName: "__capValue",
              factTablesWithIndices: sources.map((s) => ({
                factTable: s.factTable,
                index: s.index,
              })),
              percentileTableIndices,
            })})`
          : ""
      }
      ${
        useSwitchbackPeriods
          ? `${sources
              .map(
                (s) =>
                  `, __userMetricAgg${sourceSuffix(
                    s.index,
                  )} AS (SELECT * FROM __joinedData${sourceSuffix(s.index)})`,
              )
              .join("\n")}
          ${getSwitchbackStatisticsFactMetricCTE(this.getSqlDialect(), {
            baseIdType,
            metricData,
            dimensionCols: analysisDimensionCols,
            factTablesWithIndices: sources.map((s) => ({
              factTable: s.factTable,
              index: s.index,
            })),
            percentileTableIndices,
            controlVariationId: params.settings.variations[0]?.id ?? "0",
            treatmentVariationId: params.settings.variations[1]?.id ?? "1",
            scoreClusterColumn: switchbackScoreClusterColumn,
            includeSubCount: includeClusterSubCount,
          })}`
          : ""
      }
      ${(() => {
        if (useSwitchbackPeriods) return "";
        const hasMultiFtFunnels = metricData.some(
          (d) =>
            isFactFunnelMetric(d.metric) &&
            [...new Set(getFactMetricFactTableIds(d.metric))].length > 1,
        );
        const hasFunnels = metricData.some((d) => isFactFunnelMetric(d.metric));
        return getExperimentFactMetricStatisticsCTE(this.getSqlDialect(), {
          dimensionCols: analysisDimensionCols,
          metricData,
          eventQuantileData,
          baseIdType,
          joinedMetricTableName: "__joinedData",
          ...(useClusterRollup
            ? {
                // The rollup already merged every source into one per-cluster
                // row, so the statistics CTE must not re-join sources or re-cap.
                statisticsSourceTableName: "__clusterRollup",
                flattenedSources: true,
                funnelsResolvedOnSource: false,
              }
            : hasMultiFtFunnels
              ? {
                  statisticsSourceTableName: "__unitMetrics",
                  flattenedSources: true,
                  funnelsResolvedOnSource: true,
                }
              : {
                  funnelsResolvedOnSource: hasFunnels,
                }),
          eventQuantileTableName: "__eventQuantileMetric",
          capValueTableName: "__capValue",
          factTablesWithIndices: sources.map((s) => ({
            factTable: s.factTable,
            index: s.index,
          })),
          percentileTableIndices,
          useClusterRollup,
        });
      })()}
      `,
      this.getSqlDialect().formatDialect,
    );
  }

  async runIncrementalRefreshStatisticsQuery(
    sql: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentFactMetricsQueryResponse> {
    const { rows, statistics } = await this.runQuery(
      sql,
      setExternalId,
      queryMetadata,
    );
    return {
      rows: await this.processExperimentFactMetricsQueryRows(rows),
      statistics: statistics,
    };
  }

  getSampleUnitsCTE(): string {
    return getSampleUnitsCTE(this.getSqlDialect());
  }

  getProductAnalyticsQuery(
    config: ExplorationConfig,
    {
      factTableMap,
      metricMap,
      population,
    }: {
      factTableMap: FactTableMap;
      metricMap: Map<string, FactMetricInterface>;
      population: ResolvedExplorationPopulation | null;
    },
  ): {
    sql: string;
    orderedMetricIds: string[];
    startDate: Date;
    endDate: Date;
  } {
    const dialect = this.getSqlDialect();

    const dateRange = calculateProductAnalyticsDateRange(config.dateRange);

    if (config.dataset.type === "sql") {
      assertReadOnlySqlTemplate(config.dataset.sql, dateRange, dialect);
    }

    const resolvedFactTableMap = this.compileFactTableTemplates(
      factTableMap,
      dateRange,
    );

    const { sql, orderedMetricIds } = generateProductAnalyticsSQL(
      config,
      resolvedFactTableMap,
      metricMap,
      dialect,
      this.datasource,
      population,
    );

    return {
      sql: compileSqlTemplate(
        sql,
        {
          startDate: dateRange.startDate,
          endDate: dateRange.endDate,
        },
        this.getSqlDialect(),
      ),
      orderedMetricIds,
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
    };
  }

  async runProductAnalyticsQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ) {
    return this.runQuery(query, setExternalId, queryMetadata);
  }

  /** A Population's member ids over `dateRange`, in a `unit_id` column. */
  getPopulationMembersQuery(
    population: ResolvedExplorationPopulation,
    factTableMap: FactTableMap,
    dateRange: DateRange,
    limit: number,
  ): string {
    const sql = generatePopulationMembersSQL(
      population,
      this.compileFactTableTemplates(factTableMap, dateRange),
      this.getSqlDialect(),
      dateRange,
      limit,
    );
    return compileSqlTemplate(
      sql,
      { startDate: dateRange.startDate, endDate: dateRange.endDate },
      this.getSqlDialect(),
    );
  }

  private compileFactTableTemplates(
    factTableMap: FactTableMap,
    dateRange: DateRange,
  ): FactTableMap {
    return new Map(
      Array.from(factTableMap.entries()).map(([id, ft]) => {
        const templateVariables = getFactTableTemplateVariables(ft);
        const hasTemplateVars = Object.values(templateVariables).some(Boolean);
        if (!hasTemplateVars) return [id, ft];
        return [
          id,
          {
            ...ft,
            sql: compileSqlTemplate(
              ft.sql,
              {
                startDate: dateRange.startDate,
                endDate: dateRange.endDate,
                templateVariables,
              },
              this.getSqlDialect(),
            ),
          },
        ];
      }),
    );
  }
}
