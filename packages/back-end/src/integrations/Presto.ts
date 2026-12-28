import { z } from "zod";
import { Client, ClientOptions, QueryOptions } from "presto-client";
import { format } from "shared/sql";
import { parseIntWithDefault } from "shared/util";
import { prestoCreateTablePartitions } from "shared/enterprise";
import {
  QueryResponse,
  QueryResponseColumnData,
  MaxTimestampIncrementalUnitsQueryParams,
  MaxTimestampMetricSourceQueryParams,
  ExternalIdCallback,
} from "shared/types/integrations";
import { QueryStatistics, RunQueryMetadata } from "shared/types/query";
import { PrestoConnectionParams } from "shared/types/integrations/presto";
import { decryptDataSourceParams } from "back-end/src/services/datasource";
import { ExternalQueryStatus } from "back-end/src/types/Integration";
import { getHttpOptions } from "back-end/src/util/http.util";
import { getKerberosHeader } from "back-end/src/util/kerberos.util";
import { IS_CLOUD, WEBHOOK_PROXY } from "back-end/src/util/secrets";
import {
  getQueryTagString,
  toOptionalNumber,
} from "back-end/src/util/integration";
import { logger } from "back-end/src/util/logger";
import { getFactTableTypeFromTrinoType } from "back-end/src/util/warehouseColumnTypes";
import SqlIntegration from "./SqlIntegration";

// eslint-disable-next-line
type Row = any;

// Unknown if there is an actual limit, using 2000 as this is the
// limit in Snowflake
const PRESTO_QUERY_TAG_MAX_LENGTH = 2000;

const DEFAULT_PRESTO_REQUEST_TIMEOUT_SEC = 3600;

// Query-info payload from GET /v1/query/{id}. Only the fields we read.
const prestoQueryInfoSchema = z.object({
  state: z.string().min(1),
  failureInfo: z.object({ message: z.string().nullish() }).nullish(),
  errorCode: z.object({ name: z.string().nullish() }).nullish(),
});

const prestoErrorDetailsSchema = z.object({
  message: z.string().nullish(),
  errorName: z.string().nullish(),
  code: z.union([z.number(), z.string()]).nullish(),
  // Node leaves message empty and fills errors when every address of a host fails to connect.
  errors: z.array(z.object({ message: z.string() })).nullish(),
});

// presto-client wraps first-request and cancellation failures but passes polling errors directly.
const prestoClientErrorSchema = prestoErrorDetailsSchema.extend({
  error: prestoErrorDetailsSchema.nullish(),
});

class PrestoQueryError extends Error {
  constructor(
    message: string,
    // Read by getWarehouseErrorCode for the query log.
    readonly errorName: string | undefined,
    readonly code: number | string | undefined,
  ) {
    super(message);
    this.name = "PrestoQueryError";
  }
}

function toPrestoQueryError(error: unknown): Error {
  if (error instanceof Error && error.message) return error;
  const parsed = prestoClientErrorSchema.safeParse(error);
  if (!parsed.success) return new Error("Query failed");
  const { error: cause, message, errorName, code, errors } = parsed.data;
  const name = cause?.errorName || errorName || undefined;
  const text =
    cause?.message ||
    cause?.errors?.[0]?.message ||
    message ||
    errors?.[0]?.message ||
    "Query failed";
  return new PrestoQueryError(
    name && !text.includes(name) ? `${text} (${name})` : text,
    name,
    cause?.code ?? code ?? undefined,
  );
}

// Only FINISHED and FAILED are terminal in Presto and Trino.
export function prestoStateToStatus(info: unknown): ExternalQueryStatus {
  const parsed = prestoQueryInfoSchema.safeParse(info);
  if (!parsed.success) return { state: "unknown", reason: "unrecognized" };
  const { state, failureInfo, errorCode } = parsed.data;
  if (state === "FINISHED") return { state: "succeeded" };
  if (state === "FAILED") {
    return {
      state: "failed",
      error: failureInfo?.message || errorCode?.name || "Query failed",
    };
  }
  return { state: "running" };
}

export default class Presto extends SqlIntegration {
  params!: PrestoConnectionParams;
  requiresSchema = false;
  protected backslashIsLiteralInStrings = true;
  setParams(encryptedParams: string) {
    this.params =
      decryptDataSourceParams<PrestoConnectionParams>(encryptedParams);
  }
  isWritingTablesSupported(): boolean {
    return true;
  }

  private createClient(): Client {
    const configOptions: ClientOptions = {
      engine: this.params.engine,
      host: this.params.host,
      port: this.params.port,
      source: this.params?.source || "growthbook",
      schema: this.params.schema,
      catalog: this.params.catalog,
      timeout: parseIntWithDefault(
        this.params.requestTimeout,
        DEFAULT_PRESTO_REQUEST_TIMEOUT_SEC,
      ),
      checkInterval: 500,
    };
    // On Cloud, WEBHOOK_PROXY is an egress proxy that blocks internal addresses.
    // Routing through it lets the client follow nextUri to another host, as some
    // managed services need. Self-hosted coordinators are often internal, so they
    // keep connecting directly.
    if (IS_CLOUD && WEBHOOK_PROXY) {
      configOptions.agent = getHttpOptions().agent;
      configOptions.followNextUriHost = true;
    }
    if (this.params.engine === "trino") {
      if (this.params.trinoUser) {
        configOptions.user = this.params.trinoUser;
      }
    } else {
      configOptions.user = this.params.user || "growthbook";
    }
    if (!this.params?.authType || this.params?.authType === "basicAuth") {
      configOptions.basic_auth = {
        user: this.params.username || "",
        password: this.params.password || "",
      };
    }
    if (this.params?.authType === "customAuth") {
      configOptions.custom_auth = this.params.customAuth || "";
    }
    if (this.params?.authType === "kerberos") {
      const servicePrincipal = this.params.kerberosServicePrincipal;
      const clientPrincipal = this.params.kerberosClientPrincipal;
      if (!servicePrincipal) {
        throw new Error(
          "Kerberos service principal is required for Kerberos authentication",
        );
      }

      if (this.params.kerberosUser) {
        configOptions.user = this.params.kerberosUser;
      }

      // Use a function to generate fresh Kerberos tokens for each request
      configOptions.custom_auth = () =>
        getKerberosHeader(servicePrincipal, clientPrincipal);
    }
    if (this.params?.ssl) {
      configOptions.ssl = {
        ca: this.params?.caCert,
        cert: this.params?.clientCert || "",
        key: this.params?.clientKey,
        secureProtocol: "SSLv23_method",
      };
    }
    return new Client(configOptions);
  }

  async cancelQuery(externalId: string): Promise<void> {
    const client = this.createClient();
    return new Promise<void>((resolve, reject) => {
      client.kill(externalId, (error) => {
        if (error) {
          reject(toPrestoQueryError(error));
        } else {
          logger.debug(`Cancelled Presto/Trino query ${externalId}`);
          resolve();
        }
      });
    });
  }

  async getExternalQueryStatus(
    externalId: string,
  ): Promise<ExternalQueryStatus> {
    const client = this.createClient();
    return new Promise<ExternalQueryStatus>((resolve) => {
      client.query(externalId, (error, data) => {
        if (error) {
          // Trino returns 404/410 once a query id has aged out of the
          // coordinator's memory.
          const code = error.code;
          resolve(
            code === 404 || code === 410
              ? { state: "unknown", reason: "expired" }
              : { state: "unknown", reason: "unreachable" },
          );
          return;
        }
        resolve(prestoStateToStatus(data));
      });
    });
  }

  runQuery(
    sql: string,
    setExternalId: ExternalIdCallback | undefined,
    queryMetadata: RunQueryMetadata,
  ): Promise<QueryResponse> {
    const engineHeaderName =
      this.params.engine === "presto" ? "Presto" : "Trino";
    const client = this.createClient();

    return new Promise<QueryResponse>((resolve, reject) => {
      let columns: QueryResponseColumnData[] = [];
      const rows: Row[] = [];
      const statistics: QueryStatistics = {};

      const executeOptions: QueryOptions = {
        query: sql,
        catalog: this.params.catalog,
        schema: this.params.schema,
        headers: {
          [`X-${engineHeaderName}-Client-Info`]: getQueryTagString(
            queryMetadata,
            PRESTO_QUERY_TAG_MAX_LENGTH,
          ),
        },
        state: (_error, queryId) => {
          if (queryId && setExternalId) {
            setExternalId(queryId);
          }
        },
        columns: (error, data) => {
          if (error) return;
          columns = data.map((d) => {
            const dataType = d.type
              ? getFactTableTypeFromTrinoType(d.type)
              : undefined;
            return { name: d.name, ...(dataType && { dataType }) };
          });
        },
        error: reject,
        data: (error, data, _, stats) => {
          if (error) return;

          data.forEach((d) => {
            const row: Row = {};
            d.forEach((v, i) => {
              row[columns[i].name] = v;
            });
            rows.push(row);
          });

          if (stats) {
            statistics.executionDurationMs = toOptionalNumber(
              stats.wallTimeMillis,
            );
            statistics.bytesProcessed = toOptionalNumber(stats.processedBytes);
            statistics.rowsProcessed = toOptionalNumber(stats.processedRows);
            statistics.physicalWrittenBytes = toOptionalNumber(
              // @ts-expect-error - From our testing this does exist but types are not happy
              stats.physicalWrittenBytes,
            );
          }
        },
        success: () => {
          resolve({
            rows,
            columns,
            statistics,
          });
        },
      };

      client.execute(executeOptions);
    }).catch((error: unknown) => {
      throw toPrestoQueryError(error);
    });
  }
  getDefaultDatabase() {
    return this.params.catalog || "";
  }

  createTablePartitions(
    columns: string[],
    _opts?: { partitionByDate?: boolean; partitionExpirationDays?: number },
  ) {
    return prestoCreateTablePartitions(columns);
  }

  // FIXME(incremental-refresh): Consider using 2 separate queries to create table and insert data instead of ignored cteSql
  // NB: CREATE AS CTE does not work when inserting data because of a bug with timestamp columns with Hive
  getExperimentUnitsTableQueryFromCte(
    unitsTableFullName: string,
    _cteSql: string,
  ): string {
    return format(
      `CREATE TABLE ${unitsTableFullName} (
        user_id ${this.getSqlDialect().getDataType("string")},
        variation ${this.getSqlDialect().getDataType("string")},
        first_exposure_timestamp ${this.getSqlDialect().getDataType("timestamp")}
    )
      ${this.createUnitsTableOptions()}
    `,
      this.getSqlDialect().formatDialect,
    );
  }

  getTablePartitionsTableName(fullTableName: string) {
    const lastDotIndex = fullTableName.lastIndexOf(".");
    return lastDotIndex >= 0
      ? fullTableName.substring(0, lastDotIndex + 1) +
          `"${fullTableName.substring(lastDotIndex + 1)}$partitions"`
      : `"${fullTableName}$partitions"`;
  }

  getMaxTimestampIncrementalUnitsQuery(
    params: MaxTimestampIncrementalUnitsQueryParams,
  ): string {
    return format(
      `
      SELECT
        MAX(max_timestamp) AS max_timestamp
        , ${this.getSqlDialect().formatTimestampExact("MAX(max_timestamp)")} AS max_timestamp_raw
      FROM ${this.getTablePartitionsTableName(params.unitsTableFullName)}
      `,
      this.getSqlDialect().formatDialect,
    );
  }

  getMaxTimestampMetricSourceQuery(
    params: MaxTimestampMetricSourceQueryParams,
  ): string {
    return format(
      `
      SELECT
        MAX(max_timestamp) AS max_timestamp
        , ${this.getSqlDialect().formatTimestampExact("MAX(max_timestamp)")} AS max_timestamp_raw
      FROM ${this.getTablePartitionsTableName(params.metricSourceTableFullName)}
      `,
      this.getSqlDialect().formatDialect,
    );
  }
}
