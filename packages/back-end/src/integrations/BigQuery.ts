import {
  BigQueryDate,
  BigQueryDatetime,
  BigQueryTimestamp,
  type Job,
  type QueryResultsOptions,
  type QueryRowsResponse,
  type TableField,
} from "@google-cloud/bigquery";
import { QueryResultsResponse } from "@google-cloud/bigquery/build/src/bigquery";
import {
  bigQueryCreateTableOptions,
  bigQueryCreateTablePartitions,
} from "shared/enterprise";
import { format } from "shared/sql";
import {
  ExternalIdCallback,
  InformationSchema,
  QueryResponse,
  RawInformationSchema,
  QueryResponseColumnData,
  MaxTimestampMetricSourceQueryParams,
  MaxTimestampIncrementalUnitsQueryParams,
} from "shared/types/integrations";
import { BigQueryConnectionParams } from "shared/types/integrations/bigquery";
import { QueryStatistics, RunQueryMetadata } from "shared/types/query";
import { decryptDataSourceParams } from "back-end/src/services/datasource";
import { ExternalQueryStatus } from "back-end/src/types/Integration";
import { formatInformationSchema } from "back-end/src/util/informationSchemas";
import { getErrorMessage } from "back-end/src/util/errors";
import { logger } from "back-end/src/util/logger";
import { promiseAllChunks } from "back-end/src/util/promise";
import { toOptionalNumber } from "back-end/src/util/integration";
import {
  BigQueryDataType,
  getFactTableTypeFromBigQueryType,
  sanitizeQueryMetadataForBigQueryLabels,
} from "back-end/src/services/bigquery";
import { createBigQueryClient } from "back-end/src/services/bigqueryClient";
import SqlIntegration from "./SqlIntegration";

const GA4_DATASET_RE = /^analytics_\d+$/;
const GA4_EVENTS_SHARD_RE = /^events_(intraday_)?\d{8}$/;
// Each dataset is one table-listing call. Cap how many a connection test
// checks, and list them a few at a time to stay under BigQuery rate limits.
const MAX_GA4_DATASETS = 25;
const GA4_DATASET_LIST_CONCURRENCY = 5;

export default class BigQuery extends SqlIntegration {
  params!: BigQueryConnectionParams;
  escapePathCharacter = "`";
  setParams(encryptedParams: string) {
    this.params =
      decryptDataSourceParams<BigQueryConnectionParams>(encryptedParams);
  }
  isWritingTablesSupported(): boolean {
    return true;
  }

  private getClient() {
    return createBigQueryClient(this.params);
  }

  async cancelQuery(
    externalId: string,
    metadata?: Record<string, string>,
  ): Promise<void> {
    const client = this.getClient();

    // Location is required for non-US/EU multi-region datasets — without it
    // BQ returns 404. Historical jobs without persisted location fall back
    // to the library default.
    const location = metadata?.location;
    const job = location
      ? client.job(externalId, { location })
      : client.job(externalId);

    // job.cancel() resolves when the cancel is accepted, not when the job
    // transitions to CANCELLED. statusAtCancel often still reads RUNNING.
    const [apiResult] = await job.cancel();
    logger.info(
      { externalId, location, statusAtCancel: apiResult.job?.status },
      "BigQuery cancel request accepted",
    );
  }

  async getExternalQueryStatus(
    externalId: string,
    metadata?: Record<string, string>,
  ): Promise<ExternalQueryStatus> {
    const client = this.getClient();

    const location = metadata?.location;
    const job = location
      ? client.job(externalId, { location })
      : client.job(externalId);

    try {
      const [md] = await job.getMetadata();
      const status = md.status;
      if (!status) return { state: "unknown", reason: "unrecognized" };
      switch (status.state) {
        case "PENDING":
        case "RUNNING":
          return { state: "running" };
        case "DONE":
          if (status.errorResult) {
            return {
              state: "failed",
              error: status.errorResult.message || "BigQuery job failed",
            };
          }
          return { state: "succeeded" };
        default:
          return { state: "unknown", reason: "unrecognized" };
      }
    } catch (e) {
      const code = (e as { code?: unknown })?.code;
      if (code === 404 || /not found/i.test(getErrorMessage(e))) {
        return { state: "unknown", reason: "expired" };
      }
      return { state: "unknown", reason: "unreachable" };
    }
  }

  private async createQueryJob(sql: string, queryMetadata: RunQueryMetadata) {
    const labels = sanitizeQueryMetadataForBigQueryLabels(queryMetadata);
    const [job] = await this.getClient().createQueryJob({
      labels: {
        ...labels,
        integration: "growthbook",
      },
      query: sql,
      useLegacySql: false,
      ...(this.params.reservation
        ? { reservation: this.params.reservation }
        : {}),
    });
    return job;
  }

  private async getJobStatistics(job: Job): Promise<QueryStatistics> {
    const [metadata] = await job.getMetadata();

    const rowsInserted =
      metadata?.statistics?.query?.statementType === "INSERT"
        ? toOptionalNumber(metadata?.statistics?.query?.numDmlAffectedRows)
        : undefined;
    const partitionsScanned = toOptionalNumber(
      metadata?.statistics?.query?.totalPartitionsProcessed,
    );
    return {
      executionDurationMs: toOptionalNumber(
        metadata?.statistics?.finalExecutionDurationMs,
      ),
      totalSlotMs: toOptionalNumber(metadata?.statistics?.totalSlotMs),
      bytesProcessed: toOptionalNumber(
        metadata?.statistics?.totalBytesProcessed,
      ),
      bytesBilled: toOptionalNumber(
        metadata?.statistics?.query?.totalBytesBilled,
      ),
      warehouseCachedResult: metadata?.statistics?.query?.cacheHit,
      partitionsUsed:
        partitionsScanned !== undefined ? partitionsScanned > 0 : undefined,
      partitionsScanned,
      ...(rowsInserted !== undefined && { rowsInserted }),
    };
  }

  // Persists the location too, so cancelQuery can target the right region.
  private async registerJob(
    job: Job,
    setExternalId: ExternalIdCallback | undefined,
  ) {
    if (setExternalId && job.id) {
      await setExternalId(
        job.id,
        job.location ? { location: job.location } : undefined,
      );
    }
  }

  async runQuery(
    sql: string,
    setExternalId: ExternalIdCallback | undefined,
    queryMetadata: RunQueryMetadata,
  ): Promise<QueryResponse> {
    const job = await this.createQueryJob(sql, queryMetadata);
    await this.registerJob(job, setExternalId);

    const [rows, _, queryResultsResponse] = await job.getQueryResults();
    const statistics = await this.getJobStatistics(job);

    const columns = queryResultsResponse
      ? this.getQueryResultResponseColumns(queryResultsResponse)
      : undefined;

    // BigQuery dates are stored nested in an object, so need to extract the value
    for (const row of rows) {
      for (const key in row) {
        const value = row[key];
        if (value instanceof BigQueryDatetime) {
          row[key] = value.value + "Z"; // Convert to ISO date
        } else if (
          value instanceof BigQueryTimestamp ||
          value instanceof BigQueryDate
        ) {
          row[key] = value.value; // Already in ISO format
        }
      }
    }

    return {
      rows,
      columns,
      statistics,
    };
  }

  async *streamQuery(
    sql: string,
    queryMetadata: RunQueryMetadata,
    setExternalId?: ExternalIdCallback,
  ): AsyncGenerator<Record<string, unknown>[], QueryStatistics | undefined> {
    const job = await this.createQueryJob(sql, queryMetadata);
    // Registered so a cancel can stop the job while it runs.
    await this.registerJob(job, setExternalId);
    // One page of the job's stored result per request. The first request
    // waits for the job to finish, so a caller stopping early only stops
    // paging; the job itself has already completed.
    let next: QueryResultsOptions | null = { autoPaginate: false };
    while (next) {
      const [rows, nextQuery]: QueryRowsResponse =
        await job.getQueryResults(next);
      if (rows.length) yield rows;
      next = nextQuery ?? null;
    }
    return this.getJobStatistics(job);
  }

  createUnitsTableOptions() {
    if (!this.datasource.settings.pipelineSettings) {
      throw new Error("Pipeline settings are required to create a units table");
    }
    return bigQueryCreateTableOptions(
      this.datasource.settings.pipelineSettings,
    );
  }

  hasQuantileSketch(): boolean {
    return true;
  }
  getDefaultDatabase() {
    return this.params.projectId || "";
  }
  getInformationSchemaTable(schema?: string, database?: string): string {
    return this.generateTablePath(
      "INFORMATION_SCHEMA.COLUMNS",
      schema,
      database,
    );
  }
  getPartitionColumnCondition(): string {
    return "is_partitioning_column = 'YES'";
  }

  async listDatasets(): Promise<string[]> {
    const [datasets] = await this.getClient().getDatasets();

    const datasetNames: string[] = [];
    for (let i = 0; i < datasets.length; i++) {
      const dataset = datasets[i];
      if (dataset.id) {
        datasetNames.push(dataset.id);
      }
    }

    return datasetNames;
  }

  // GA4's BigQuery export: an analytics_<property id> dataset of daily
  // events_YYYYMMDD shards. Table metadata isn't billed and doesn't wait on
  // the information schema, so this is quick enough for a connection test.
  async listGoogleAnalytics4Exports(): Promise<string[]> {
    // The project GrowthBook queries, which can differ from the service
    // account's own project. Auto-discovery only has this one.
    const projectId = this.params.defaultProject || this.params.projectId;
    const [datasets] = await this.getClient().getDatasets({ projectId });
    const paths = await promiseAllChunks(
      datasets
        .filter((dataset) => dataset.id && GA4_DATASET_RE.test(dataset.id))
        .slice(0, MAX_GA4_DATASETS)
        .map((dataset) => async () => {
          // Catch inside: promiseAllChunks skips later chunks after a rejection.
          try {
            // Tables list by name, so any events_ shards are on the first page.
            const [tables] = await dataset.getTables({
              maxResults: 100,
              autoPaginate: false,
            });
            if (!tables.some((t) => t.id && GA4_EVENTS_SHARD_RE.test(t.id))) {
              return null;
            }
            return `\`${projectId}.${dataset.id}.events_*\``;
          } catch (e) {
            logger.warn(e, `Could not list tables in ${dataset.id}`);
            return null;
          }
        }),
      GA4_DATASET_LIST_CONCURRENCY,
    );
    return paths.filter((path): path is string => path !== null);
  }

  async getInformationSchema(): Promise<InformationSchema[]> {
    const datasetNames = await this.listDatasets();

    if (!datasetNames.length) {
      throw new Error(`No datasets found.`);
    }

    // eslint-disable-next-line
    const results: Record<string, any>[] = [];

    for (const datasetName of datasetNames) {
      const query = `SELECT
        table_name as table_name,
        table_catalog as table_catalog,
        table_schema as table_schema,
        count(column_name) as column_count
      FROM
        ${this.getInformationSchemaTable(`${datasetName}`)}
        WHERE ${this.getInformationSchemaWhereClause()}
      GROUP BY table_name, table_schema, table_catalog
      ORDER BY table_name;`;

      try {
        const { rows: datasetResults } = await this.runQuery(
          format(query, this.getSqlDialect().formatDialect),
          undefined,
          { queryType: "informationSchema" },
        );

        if (datasetResults.length > 0) {
          results.push(...datasetResults);
        }
      } catch (e) {
        logger.error(
          e,
          `Error fetching information schema data for dataset: ${datasetName}`,
        );
      }
    }

    if (!results.length) {
      throw new Error(`No tables found.`);
    }

    return formatInformationSchema(results as RawInformationSchema[]);
  }

  async estimateQueryCost(
    sql: string,
  ): Promise<{ bytesProcessed: number; costEstimateUsd?: number }> {
    const client = this.getClient();
    const [job] = await client.createQueryJob({
      query: sql,
      useLegacySql: false,
      dryRun: true,
    });
    const metadata = job.metadata;
    const bytes = Number(metadata?.statistics?.totalBytesProcessed ?? 0);
    const TIB = 1024 ** 4;
    return {
      bytesProcessed: bytes,
      costEstimateUsd: (bytes / TIB) * 6.25,
    };
  }

  getQueryResultResponseColumns(
    bqQueryResultsResponse: QueryResultsResponse,
  ): QueryResponseColumnData[] | undefined {
    const mapField = (field: TableField): QueryResponseColumnData => {
      let childFields: QueryResponseColumnData[] | undefined = undefined;
      if (field.type === "RECORD" || field.type === "STRUCT") {
        childFields = field.fields
          ?.filter((f) => f.name !== undefined)
          .map((f) => mapField(f));
      }

      const dataType = field.type
        ? getFactTableTypeFromBigQueryType(field.type as BigQueryDataType)
        : undefined;

      return {
        name: field.name!,
        ...(dataType && { dataType }),
        ...(childFields && { fields: childFields }),
      };
    };

    return bqQueryResultsResponse.schema?.fields
      ?.filter((field) => field.name !== undefined)
      .map((field) => mapField(field));
  }

  createTablePartitions(
    columns: string[],
    opts?: { partitionByDate?: boolean; partitionExpirationDays?: number },
  ): string {
    return bigQueryCreateTablePartitions(columns, opts);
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
        ${params.lastMaxTimestamp ? `WHERE max_timestamp >= ${this.getSqlDialect().toTimestamp(params.lastMaxTimestamp)}` : ""}
      `,
      this.getSqlDialect().formatDialect,
    );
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
        ${params.lastMaxTimestamp ? `WHERE max_timestamp >= ${this.getSqlDialect().toTimestamp(params.lastMaxTimestamp)}` : ""}
      `,
      this.getSqlDialect().formatDialect,
    );
  }
}
