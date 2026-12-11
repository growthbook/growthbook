import { z } from "zod";
import {
  queryPointerValidator,
  queryRunnerFailureCause,
  queryStatisticsValidator,
  queryStatusValidator,
  queryLogValidator,
  testQueryTypeValidator,
  sqlResultChunkValidator,
} from "shared/validators";
import type { PopulationDataInterface } from "shared/types/population-data";
import { QueryLanguage } from "./datasource";
import { SnapshotTriggeredBy, SnapshotType } from "./experiment-snapshot";

export type SqlResultChunkInterface = z.infer<typeof sqlResultChunkValidator>;

export type QueryRunnerFailureCause = z.infer<typeof queryRunnerFailureCause>;

export type QueryStatus = z.infer<typeof queryStatusValidator>;

export type QueryPointer = z.infer<typeof queryPointerValidator>;

export type Queries = QueryPointer[];

export type QueryStatistics = z.infer<typeof queryStatisticsValidator>;

export type QueryLogInterface = z.infer<typeof queryLogValidator>;

// Summed querylogs rows; stats a warehouse doesn't report sum to 0
export type QueryLogUsage = {
  queries: number;
  durationMs: number;
  executionDurationMs: number;
  bytesProcessed: number;
  bytesBilled: number;
  totalSlotMs: number;
};
// id is null for rows without the grouped field, e.g. scheduled runs have no user
export type QueryLogUsageGroup = QueryLogUsage & { id: string | null };
export type DataSourceUsage = {
  total: QueryLogUsage;
  factTables: QueryLogUsageGroup[];
  experiments: QueryLogUsageGroup[];
  users: QueryLogUsageGroup[];
  queryTypes: QueryLogUsageGroup[];
};

export type TestQueryType = z.infer<typeof testQueryTypeValidator>;

export type QueryType =
  // Internal fallback. Do not use this value.
  | "unknown"

  // ---
  // Metadata queries used to power various GrowthBook features
  // ---
  // Query that scans for past experiments for the purpose of importing existing experiments
  | "pastExperiment"
  // Query run to update pre-specified slices for experiment dimensions
  | "dimensionSlices"
  // Queries used by the power calculator
  | "populationMetric"
  | "populationMultiMetric"

  // ---
  // Experiment queries run for each experiment
  // ---

  // Standard experiment queries
  // Queries for legacy metrics in an experiment update
  | "experimentMetric"
  // Queries for fact metrics in an experiment update (may only actually have one metric)
  | "experimentMultiMetric"
  // Query run to update the experiment traffic data for the health tab
  | "experimentTraffic"

  // 2 additional queries associated with having pipeline mode "ephemeral" enabled
  | "experimentUnits"
  // Per-metric sufficient-statistics query for an interleaving experiment
  | "interleavingMetric"
  | "experimentDropUnitsTable"

  // Queries associated with an experiment update using incremental refresh
  | "experimentIncrementalRefreshCreateUnitsTable"
  | "experimentIncrementalRefreshDropUnitsTable"
  | "experimentIncrementalRefreshDropTempUnitsTable"
  | "experimentIncrementalRefreshUpdateUnitsTable"
  | "experimentIncrementalRefreshAlterUnitsTable"
  | "experimentIncrementalRefreshMaxTimestampUnitsTable"
  | "experimentIncrementalRefreshCreateMetricsSourceTable"
  | "experimentIncrementalRefreshInsertMetricsSourceData"
  | "experimentIncrementalRefreshMaxTimestampMetricsSource"
  | "experimentIncrementalRefreshDropMetricsCovariateTable"
  | "experimentIncrementalRefreshCreateMetricsCovariateTable"
  | "experimentIncrementalRefreshInsertMetricsCovariateData"
  | "experimentIncrementalRefreshInsertMetricsCovariateDataFromAggregated"
  | "experimentIncrementalRefreshStatistics"
  | "experimentIncrementalRefreshHealth"

  // Queries that maintain shared daily aggregated fact tables (materialization)
  | "aggregatedFactTableDrop"
  | "aggregatedFactTableCreate"
  | "aggregatedFactTableInsertData"
  | "aggregatedFactTableMaxTimestamp"

  // ---
  // Standalone analysis queries
  // ---
  // Standalone metric analysis query on legacy of fact metric page
  | "metricAnalysis"
  // Metric impact / idea estimation
  | "impactEstimate"
  // Query used by the product analytics tool
  | "productAnalyticsExploration"
  // Lists a Population's members to import into a remote Saved Group
  | "populationImport"

  // ---
  // Non-persisted / utility queries (for cost attribution tracking)
  // ---
  // User-provided SQL (SQL explorer ad-hoc queries)
  | "freeFormQuery"
  // "Test Query" button runs, one type per SQL editor
  | TestQueryType
  // Validates new or changed exposure queries when a data source is saved
  | "exposureQueryValidation"
  // Validates new or changed feature usage queries when a data source is saved
  | "featureUsageQueryValidation"
  // Validates dimension SQL columns when a dimension is saved
  | "dimensionValidation"
  // Datasource connectivity probe (SELECT 1)
  | "connectionTest"
  // Schema introspection: list tables + column counts
  | "informationSchema"
  // Schema introspection: a single table's column data types
  | "tableColumns"
  // Fact table column/SQL validation
  | "factTableValidation"
  // Pipeline write permission tests
  | "pipelineValidation"
  // User experiment exposures lookup
  | "userExposure"
  // Feature evaluation diagnostics
  | "featureEvalDiagnostics"
  // Live feature usage chart on the feature page (polled)
  | "featureUsage"
  // Fact table column top-values scan (auto-slices + column refresh)
  | "columnTopValues"
  // Auto fact table tracked-event discovery scan
  | "trackedEvents"
  // Session replay metadata queries
  | "sessionReplayList"
  | "sessionReplayDetail"
  // Experiment exposure log
  | "experimentExposures"
  // AI agent SQL queries (Ask Your Data)
  | "askDataAgentQuery"

  // ---
  // Legacy, should be deprecated
  // ---
  | "experimentResults";

export type ExperimentQueryMetadata = {
  experimentId?: string;
  experimentProject?: string;
  experimentOwner?: string;
  experimentTags?: string[];
  snapshotTriggeredBy?: SnapshotTriggeredBy;
  snapshotType?: SnapshotType;
};

export type AdditionalQueryMetadata = ExperimentQueryMetadata;

export type QueryDocMetadata = {
  queryType?: QueryType;
  queryId?: string;
};

export type QueryMetadata = AdditionalQueryMetadata &
  QueryDocMetadata & {
    userName?: string;
    userId?: string;
    // Fact tables the query reads, for warehouse usage attribution
    factTableIds?: string[];
  };

// queryType is required to ensure visibility into query costs at the data warehouse
export type RunQueryMetadata = QueryMetadata & { queryType: QueryType };

export interface QueryInterface {
  id: string;
  displayTitle?: string;
  organization: string;
  datasource: string;
  language: QueryLanguage;
  query: string;
  status: QueryStatus;
  createdAt: Date;
  startedAt?: Date;
  finishedAt?: Date;
  heartbeat: Date;
  // eslint-disable-next-line
  result?: Record<string, any>;
  queryType?: QueryType;
  // eslint-disable-next-line
  rawResult?: Record<string, any>[];
  error?: string;
  dependencies?: string[]; // must succeed before running query
  runAtEnd?: boolean; // only run when all other queries in model finish
  cachedQueryUsed?: string;
  cacheKey?: string;
  resolvedWindow?: { startDate: Date; endDate: Date };
  statistics?: QueryStatistics;
  externalId?: string;
  // Integration-specific side-data for managing the external job (e.g.
  // BigQuery job location). Passed back to cancelQuery.
  externalIdMetadata?: Record<string, string>;
  hasChunkedResults?: boolean;
}
export type PopulationDataQuerySettings = Pick<
  PopulationDataInterface,
  | "startDate"
  | "endDate"
  | "sourceId"
  | "sourceType"
  | "userIdType"
  | "rowFilters"
  | "trackingKey"
  // Set when the row filters come from a saved Population, whose author was
  // allowed to write SQL; a request's filters are not.
  | "populationId"
>;
