import type { FeatureUsageResultRow } from "shared/validators";
import { ExperimentMetricInterface } from "shared/experiments";
import { TemplateVariables } from "shared/types/sql";
import {
  AlterNewIncrementalUnitsQueryParams,
  AutoMetricTrackedEvent,
  ColumnTopValuesParams,
  ColumnTopValuesResponse,
  CreateExperimentIncrementalUnitsQueryParams,
  CreateMetricSourceCovariateTableQueryParams,
  CreateMetricSourceTableQueryParams,
  CreateAggregatedFactTableQueryParams,
  InsertAggregatedFactTableDataQueryParams,
  AggregatedFactTableMaxTimestampQueryParams,
  DropAggregatedFactTableQueryParams,
  DimensionSlicesQueryParams,
  DimensionSlicesQueryResponse,
  DropMetricSourceCovariateTableQueryParams,
  DropOldIncrementalUnitsQueryParams,
  DropTableQueryParams,
  DropTableQueryResponse,
  ContextualBanditSrmQueryParams,
  ContextualBanditSrmQueryResponse,
  InterleavingMetricQueryParams,
  InterleavingMetricQueryResponse,
  ExperimentAggregateUnitsQueryParams,
  ExperimentAggregateUnitsQueryResponse,
  ExperimentClusterHealthQueryResponse,
  ExperimentFactMetricsQueryParams,
  ExperimentFactMetricsQueryResponse,
  ExperimentMetricQueryParams,
  ExperimentMetricQueryResponse,
  ExperimentQueryResponses,
  ExperimentUnitsQueryParams,
  ExperimentUnitsQueryResponse,
  ExternalIdCallback,
  ExperimentExposuresQueryParams,
  ExperimentExposuresQueryResponse,
  FeatureEvalDiagnosticsQueryParams,
  FeatureEvalDiagnosticsQueryResponse,
  FeatureUsageAggregateRow,
  FeatureUsageLookback,
  IncrementalRefreshStatisticsQueryParams,
  IncrementalWithNoOutputQueryResponse,
  InformationSchema,
  InsertMetricSourceCovariateDataQueryParams,
  InsertMetricSourceCovariateFromAggregatedFactTableQueryParams,
  InsertMetricSourceDataQueryParams,
  MaxTimestampIncrementalUnitsQueryParams,
  MaxTimestampMetricSourceQueryParams,
  MaxTimestampQueryResponse,
  MetricAnalysisParams,
  MetricAnalysisQueryResponse,
  MetricValueParams,
  MetricValueQueryResponse,
  PastExperimentQueryParams,
  PastExperimentQueryResponse,
  PopulationFactMetricsQueryParams,
  PopulationMetricQueryParams,
  TestQueryParams,
  TestQueryResult,
  TrackedEventData,
  UpdateExperimentIncrementalUnitsQueryParams,
  UserExperimentExposuresQueryParams,
  UserExperimentExposuresQueryResponse,
} from "shared/types/integrations";
import {
  AutoFactTableSchemas,
  DataSourceInterface,
  DataSourceType,
  DataSourceProperties,
  SchemaFormat,
} from "shared/types/datasource";
import type { DataSourceParamsForType } from "shared/util";
import {
  AdditionalQueryMetadata,
  QueryType,
  RunQueryMetadata,
} from "shared/types/query";
import { ExperimentSnapshotSettings } from "shared/types/experiment-snapshot";
import { DimensionInterface } from "shared/types/dimension";
import { FactMetricInterface } from "shared/types/fact-table";
import { MetricInterface, MetricType } from "shared/types/metric";
import type { FeatureUsageGraphQueryParams } from "back-end/src/integrations/sql/queries/feature-usage-graph-query";
import { ReqContext } from "back-end/types/request";

export type { MetricAnalysisParams };

export type ExternalQueryStatus =
  | { state: "running" }
  | { state: "succeeded" }
  | { state: "failed"; error: string }
  // expired: the warehouse no longer knows the id. unreachable: the status
  // call itself failed. unrecognized: the warehouse answered with a payload or
  // state we cannot classify.
  | { state: "unknown"; reason: "expired" | "unreachable" | "unrecognized" };

type DataSourceByType = {
  [DataSource in DataSourceInterface as DataSource["type"]]: DataSource;
};

export interface SourceIntegrationInterface<
  T extends DataSourceType = DataSourceType,
> {
  datasource: DataSourceByType[T] & { type: T };
  context: ReqContext;
  additionalQueryMetadata?: AdditionalQueryMetadata;
  decryptionError: boolean;
  columnNamesAreCaseSensitive: boolean;
  params: DataSourceParamsForType<T>;
  setAdditionalQueryMetadata?(
    additionalQueryMetadata: AdditionalQueryMetadata,
  ): void;
  getExperimentResultsQuery(
    snapshotSettings: ExperimentSnapshotSettings,
    metricDocs: ExperimentMetricInterface[],
    activationMetricDoc: ExperimentMetricInterface | null,
    dimension: DimensionInterface | null,
  ): string;
  getExperimentResults(
    snapshotSettings: ExperimentSnapshotSettings,
    metrics: ExperimentMetricInterface[],
    activationMetric: ExperimentMetricInterface | null,
    dimension: DimensionInterface | null,
  ): Promise<ExperimentQueryResponses>;
  getSourceProperties(): DataSourceProperties;
  testConnection(): Promise<boolean>;
  getTableData?(
    databaseName: string,
    tableSchema: string,
    tableName: string,
  ): Promise<{ tableData: null | unknown[] }>;
  getInformationSchema?(): Promise<InformationSchema[]>;
  estimateQueryCost?(
    sql: string,
  ): Promise<{ bytesProcessed: number; costEstimateUsd?: number }>;
  supportsLimitZeroColumnValidation?(): boolean;
  getTestValidityQuery?(
    query: string,
    testDays?: number,
    templateVariables?: TemplateVariables,
    timestampColumn?: string,
  ): string;
  getTestQuery?(params: TestQueryParams): string;
  getFreeFormQuery?(query: string, limit?: number): string;
  runTestQuery?(
    sql: string,
    timestampCols: string[] | undefined,
    queryType: QueryType,
    factTableId: string | null,
  ): Promise<TestQueryResult>;
  getMetricAnalysisQuery(
    metric: FactMetricInterface,
    params: Omit<MetricAnalysisParams, "metric">,
  ): string;
  runMetricAnalysisQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<MetricAnalysisQueryResponse>;
  getDropUnitsTableQuery(params: DropTableQueryParams): string;
  runDropTableQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<DropTableQueryResponse>;
  getMetricValueQuery(params: MetricValueParams): string;
  getPopulationMetricQuery?(params: PopulationMetricQueryParams): string;
  getPopulationFactMetricsQuery?(
    params: PopulationFactMetricsQueryParams,
  ): string;
  getExperimentFactMetricsQuery?(
    params: ExperimentFactMetricsQueryParams,
  ): string;
  getSnapshotMetricQuery(params: ExperimentMetricQueryParams): string;
  getExperimentAggregateUnitsQuery(
    params: ExperimentAggregateUnitsQueryParams,
  ): string;
  getExperimentClusterHealthQuery(
    params: ExperimentAggregateUnitsQueryParams,
  ): string;
  getContextualBanditSrmQuery?(params: ContextualBanditSrmQueryParams): string;
  getInterleavingMetricQuery?(params: InterleavingMetricQueryParams): string;
  getExperimentUnitsTableQuery(params: ExperimentUnitsQueryParams): string;
  getCreateExperimentIncrementalUnitsQuery(
    params: CreateExperimentIncrementalUnitsQueryParams,
  ): string;
  getUpdateExperimentIncrementalUnitsQuery(
    params: UpdateExperimentIncrementalUnitsQueryParams,
  ): string;
  getDropOldIncrementalUnitsQuery(
    params: DropOldIncrementalUnitsQueryParams,
  ): string;
  getAlterNewIncrementalUnitsQuery(
    params: AlterNewIncrementalUnitsQueryParams,
  ): string;
  getMaxTimestampIncrementalUnitsQuery(
    params: MaxTimestampIncrementalUnitsQueryParams,
  ): string;
  getMaxTimestampMetricSourceQuery(
    params: MaxTimestampMetricSourceQueryParams,
  ): string;
  getCreateMetricSourceTableQuery(
    params: CreateMetricSourceTableQueryParams,
  ): string;
  getInsertMetricSourceDataQuery(
    params: InsertMetricSourceDataQueryParams,
  ): string;
  getDropMetricSourceCovariateTableQuery(
    params: DropMetricSourceCovariateTableQueryParams,
  ): string;
  getCreateAggregatedFactTableQuery(
    params: CreateAggregatedFactTableQueryParams,
  ): string;
  getInsertAggregatedFactTableDataQuery(
    params: InsertAggregatedFactTableDataQueryParams,
  ): string;
  getAggregatedFactTableMaxTimestampQuery(
    params: AggregatedFactTableMaxTimestampQueryParams,
  ): string;
  getDropAggregatedFactTableQuery(
    params: DropAggregatedFactTableQueryParams,
  ): string;
  getCreateMetricSourceCovariateTableQuery(
    params: CreateMetricSourceCovariateTableQueryParams,
  ): string;
  getInsertMetricSourceCovariateDataQuery(
    params: InsertMetricSourceCovariateDataQueryParams,
  ): string;
  getInsertMetricSourceCovariateFromAggregatedFactTableQuery(
    params: InsertMetricSourceCovariateFromAggregatedFactTableQueryParams,
  ): string;
  getIncrementalRefreshStatisticsQuery(
    params: IncrementalRefreshStatisticsQueryParams,
  ): string;
  runIncrementalWithNoOutputQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<IncrementalWithNoOutputQueryResponse>;
  runMaxTimestampQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<MaxTimestampQueryResponse>;
  runIncrementalRefreshStatisticsQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentFactMetricsQueryResponse>;
  // Pipeline validation helpers
  getPipelineValidationInsertQuery?(params: { tableFullName: string }): string;
  getCurrentTimestamp(): string;
  getPastExperimentQuery(params: PastExperimentQueryParams): string;
  getUserExperimentExposuresQuery(
    params: UserExperimentExposuresQueryParams,
  ): string;
  runUserExperimentExposuresQuery(
    query: string,
  ): Promise<UserExperimentExposuresQueryResponse>;
  getFeatureEvalDiagnosticsQuery(
    params: FeatureEvalDiagnosticsQueryParams,
  ): string;
  runFeatureEvalDiagnosticsQuery(
    query: string,
  ): Promise<FeatureEvalDiagnosticsQueryResponse>;
  getExperimentExposuresQuery?(params: ExperimentExposuresQueryParams): string;
  runExperimentExposuresQuery?(
    query: string,
  ): Promise<ExperimentExposuresQueryResponse>;
  getDimensionSlicesQuery(params: DimensionSlicesQueryParams): string;
  runDimensionSlicesQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<DimensionSlicesQueryResponse>;
  runMetricValueQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<MetricValueQueryResponse>;
  runPopulationMetricQuery?(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentMetricQueryResponse>;
  runPopulationFactMetricsQuery?(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentFactMetricsQueryResponse>;
  runSnapshotMetricQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentMetricQueryResponse>;
  runExperimentFactMetricsQuery?(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentFactMetricsQueryResponse>;
  runExperimentAggregateUnitsQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentAggregateUnitsQueryResponse>;
  runExperimentClusterHealthQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentClusterHealthQueryResponse>;
  runContextualBanditSrmQuery?(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ContextualBanditSrmQueryResponse>;
  runInterleavingMetricQuery?(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<InterleavingMetricQueryResponse>;
  runExperimentUnitsQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<ExperimentUnitsQueryResponse>;
  runPastExperimentQuery(
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<PastExperimentQueryResponse>;
  runColumnsTopValuesQuery?(
    sql: string,
    factTableId: string | null,
  ): Promise<ColumnTopValuesResponse>;
  getColumnsTopValuesQuery?: (params: ColumnTopValuesParams) => string;
  getEventsTrackedByDatasource?: (
    schemaFormat: AutoFactTableSchemas,
    schema?: string,
  ) => Promise<TrackedEventData[]>;
  getAutoMetricsToCreate?: (
    existingMetrics: MetricInterface[],
    schema: string,
  ) => Promise<AutoMetricTrackedEvent[]>;
  getAutoGeneratedMetricSqlQuery?(
    event: string,
    hasUserId: boolean,
    schemaFormat: SchemaFormat,
    type: MetricType,
  ): string;
  generateTablePath?(
    tableName: string,
    schema?: string,
    database?: string,
    requireSchema?: boolean,
  ): string;
  cancelQuery?(
    externalId: string,
    metadata?: Record<string, string>,
  ): Promise<void>;
  getExternalQueryStatus?(
    externalId: string,
    metadata?: Record<string, string>,
  ): Promise<ExternalQueryStatus>;
  getFeatureUsageGraphQuery?(params: FeatureUsageGraphQueryParams): string;
  runFeatureUsageGraphQuery?(query: string): Promise<FeatureUsageResultRow[]>;
  /**
   * The old usage sparkline's query, on the Managed Warehouse only.
   * @deprecated The old usage sparkline, replaced by the Evaluations graph when
   * Feature Diagnostics is on. Remove once Feature Diagnostics is on for every
   * org.
   */
  getFeatureUsage?(
    feature: string,
    lookback: FeatureUsageLookback,
  ): Promise<{ start: number; rows: FeatureUsageAggregateRow[] }>;
}
