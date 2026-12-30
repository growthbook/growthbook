import { createPrivateKey, X509Certificate } from "crypto";
import { readFile, stat } from "fs/promises";
import { subDays } from "date-fns";
import {
  ClickHouseClient,
  ClickHouseClientConfigOptions,
  ClickHouseError,
  ClickHouseLogLevel,
  createClient,
  isException,
  isProgressRow,
  isRow,
  parseError,
  ProgressRow,
  ResponseJSON,
} from "@clickhouse/client";
import {
  ExternalIdCallback,
  FeatureEvalDiagnosticsQueryParams,
  FeatureUsageAggregateRow,
  FeatureUsageLookback,
  QueryResponse,
  QueryRowStream,
} from "shared/types/integrations";
import { ClickHouseConnectionParams } from "shared/types/integrations/clickhouse";
import {
  isManagedWarehouse,
  isManagedWarehouseAwaitingProvisioning,
  ManagedWarehouseOutOfMemoryError,
  ManagedWarehousePendingError,
} from "shared/util";
import { QueryType, RunQueryMetadata } from "shared/types/query";
import { testQueryTypeValidator } from "shared/validators";
import { decryptDataSourceParams } from "back-end/src/services/datasource";
import { createGuardedAgent } from "back-end/src/util/egressGuard";
import { getHost } from "back-end/src/util/sql";
import { getFactTableTypeFromClickHouseType } from "back-end/src/util/warehouseColumnTypes";
import { logger } from "back-end/src/util/logger";
import { metrics } from "back-end/src/util/metrics";
import { getErrorMessage } from "back-end/src/util/errors";
import { IS_CLOUD, IS_MULTI_ORG } from "back-end/src/util/secrets";
import SqlIntegration from "./SqlIntegration";

// Matches ClickHouse DateTime/DateTime64 column types with no explicit
// timezone argument (e.g. "DateTime", "DateTime64(3)", "Nullable(DateTime64(3))").
// Types with an explicit timezone (e.g. "DateTime('UTC')") contain a quote
// and are intentionally excluded, since their naive-string rendering already
// reflects that declared zone rather than needing this override.
const NAIVE_CLICKHOUSE_DATETIME_TYPE =
  /^Nullable\(DateTime(64\(\d+\))?\)$|^DateTime(64\(\d+\))?$/;

/** ClickHouse MEMORY_LIMIT_EXCEEDED — the per-query and server-total caps both raise it. */
const CLICKHOUSE_MEMORY_LIMIT_EXCEEDED_CODE = "241";

// These run customer SQL only to inspect it, so one must not exhaust a replica other customers share.
const MEMORY_CAPPED_QUERY_TYPES: QueryType[] = [
  ...testQueryTypeValidator.options,
  "dimensionValidation",
  "exposureQueryValidation",
  "factTableValidation",
  "featureUsageQueryValidation",
  "columnTopValues",
];
const CAPPED_QUERY_MAX_MEMORY_BYTES = String(8 * 1024 ** 3);

// Managed warehouse DateTime/DateTime64 columns carry no explicit timezone,
// so ClickHouse renders them as bare "YYYY-MM-DD HH:mm:ss[.ffffff]" strings
// (no "Z"/offset) in UTC, GrowthBook's convention for that schema. JS's
// `new Date(...)` parses that shape as local time on whatever host runs the
// app server, silently shifting it. Append "Z" so it's parsed as UTC instead.
function normalizeManagedWarehouseDatetimes(
  // eslint-disable-next-line
  rows: Record<string, any>[],
  meta: Array<{ name: string; type: string }> | undefined,
): void {
  const dateCols = (meta ?? [])
    .filter((col) => NAIVE_CLICKHOUSE_DATETIME_TYPE.test(col.type))
    .map((col) => col.name);
  if (!dateCols.length) return;

  for (const row of rows) {
    for (const col of dateCols) {
      const value = row[col];
      if (typeof value === "string") {
        row[col] = value.replace(" ", "T") + "Z";
      }
    }
  }
}

// @clickhouse/client only applies `tls` to https URLs, so a scheme-less URL
// defaults to https when SSL is required.
export function getClickHouseUrl(
  params: Pick<ClickHouseConnectionParams, "url" | "port" | "ssl">,
): string | undefined {
  const url =
    params.ssl && params.url && !/^https?:\/\//i.test(params.url)
      ? `https://${params.url}`
      : params.url;
  const host = getHost(url, params.port);
  if (params.ssl && host?.startsWith("http://")) {
    throw new Error(
      "SSL is required, but the ClickHouse URL uses http://. Use an https:// URL instead.",
    );
  }
  return host;
}

// ClickHouse runs this domain, so its names can't point at an internal address,
// and the client follows no redirects. These hosts, the managed warehouse among
// them, keep the client's own connection handling.
function isClickHouseCloud(url: string | undefined): boolean {
  return !!url && new URL(url).hostname.endsWith(".clickhouse.cloud");
}

// The client applies `tls` only to the agent it builds itself, so with our own
// agent the certificates are set here, and so are the headers the client sends
// credentials in over HTTPS with `tls` set.
function getGuardedClientOptions(
  url: string | undefined,
  tls: ClickHouseClientConfigOptions["tls"],
  username: string | undefined,
  password: string | undefined,
): ClickHouseClientConfigOptions {
  const clientCert = tls && "cert" in tls ? tls : undefined;
  return {
    // With no URL the client connects to its default, http://localhost:8123
    http_agent: createGuardedAgent(new URL(url ?? "http://localhost:8123"), {
      keepAlive: true,
      ca: tls?.ca_cert,
      cert: clientCert?.cert,
      key: clientCert?.key,
    }),
    // `tls` is only set with SSL on, which getClickHouseUrl only allows over HTTPS
    ...(tls && {
      set_basic_auth_header: false,
      http_headers: {
        "X-ClickHouse-User": username ?? "default",
        "X-ClickHouse-Key": password ?? "",
        ...(clientCert && { "X-ClickHouse-SSL-Certificate-Auth": "on" }),
      },
    }),
  };
}

const MAX_PEM_FILE_BYTES = 1024 * 1024;

// Files that don't parse (e.g. an encrypted key) are left for the TLS handshake to report
function certMatchesKey(cert: Buffer, key: Buffer): boolean {
  try {
    return new X509Certificate(cert).checkPrivateKey(createPrivateKey(key));
  } catch {
    return true;
  }
}

// Files are read on every call, so certificates rotated on disk are picked up without a restart
async function readPem(
  value: string | undefined,
  path: string | undefined,
  description: string,
): Promise<Buffer | undefined> {
  if (value && path) {
    throw new Error(
      `Set either the ClickHouse ${description} or its file path, not both.`,
    );
  }
  if (!path) return value ? Buffer.from(value) : undefined;
  // Any org that can edit a data source could otherwise read files mounted for another org
  if (IS_CLOUD || IS_MULTI_ORG) {
    throw new Error(
      "ClickHouse certificate file paths are only supported on self-hosted GrowthBook with a single organization.",
    );
  }
  let contents: Buffer;
  try {
    // A device or pipe (e.g. /dev/zero) would otherwise be read without end
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_PEM_FILE_BYTES) {
      throw new Error("expected a regular file of at most 1 MB");
    }
    contents = await readFile(path);
  } catch (e) {
    throw new Error(
      `Unable to read the ClickHouse ${description} file: ${getErrorMessage(e)}`,
    );
  }
  if (!contents.includes("-----BEGIN ")) {
    throw new Error(
      `The ClickHouse ${description} file ${path} is empty or not PEM-encoded.`,
    );
  }
  return contents;
}

export async function getClickHouseTLSOptions(
  params: Pick<
    ClickHouseConnectionParams,
    | "ssl"
    | "caCert"
    | "clientCert"
    | "clientKey"
    | "caCertPath"
    | "clientCertPath"
    | "clientKeyPath"
    | "clientCertChainPath"
  >,
): Promise<ClickHouseClientConfigOptions["tls"]> {
  if (!params.ssl) return undefined;

  const read = () =>
    Promise.all([
      readPem(params.caCert, params.caCertPath, "CA cert"),
      readPem(params.clientCert, params.clientCertPath, "client cert"),
      readPem(undefined, params.clientCertChainPath, "client cert chain"),
      readPem(params.clientKey, params.clientKeyPath, "client key"),
    ]);
  let [caCert, leafCert, chain, clientKey] = await read();
  // A Secret rotated between the two reads can pair the old cert with the new key
  if (
    params.clientCertPath &&
    params.clientKeyPath &&
    leafCert &&
    clientKey &&
    !certMatchesKey(leafCert, clientKey)
  ) {
    [caCert, leafCert, chain, clientKey] = await read();
  }
  if (!!leafCert !== !!clientKey) {
    throw new Error("Client cert and client key must be provided together.");
  }
  if (chain && !leafCert) {
    throw new Error("A client cert chain requires a client cert.");
  }
  // Node expects the leaf first, followed by its intermediates
  const clientCert =
    leafCert && chain
      ? Buffer.concat([leafCert, Buffer.from("\n"), chain])
      : leafCert;
  const ca = caCert ? { ca_cert: caCert } : undefined;
  if (clientCert && clientKey) {
    // The client's type requires ca_cert, but without one Node falls back to its default CAs
    return {
      ...ca,
      cert: clientCert,
      key: clientKey,
    } as ClickHouseClientConfigOptions["tls"];
  }
  return ca;
}

async function closeClient(client: ClickHouseClient): Promise<void> {
  try {
    await client.close();
  } catch (e) {
    logger.warn(e, "Failed to close ClickHouse client");
  }
}

export default class ClickHouse extends SqlIntegration {
  params!: ClickHouseConnectionParams;
  requiresDatabase = false;
  requiresSchema = false;
  columnNamesAreCaseSensitive = true;
  setParams(encryptedParams: string) {
    this.params =
      decryptDataSourceParams<ClickHouseConnectionParams>(encryptedParams);

    if (this.params.user) {
      this.params.username = this.params.user;
      delete this.params.user;
    }
    if (this.params.host) {
      this.params.url = this.params.host;
      delete this.params.host;
    }
  }

  async testConnection(): Promise<boolean> {
    if (isManagedWarehouseAwaitingProvisioning(this.datasource)) {
      return true;
    }
    return super.testConnection();
  }

  async runQuery(
    sql: string,
    setExternalId: ExternalIdCallback | undefined,
    metadata: RunQueryMetadata,
  ): Promise<QueryResponse> {
    const client = await this.createQueryClient(metadata.queryType);
    try {
      const results = await client.query({ query: sql, format: "JSON" });
      // eslint-disable-next-line
      const data: ResponseJSON<Record<string, any>[]> = await results.json();
      const rows = data.data ? data.data : [];
      if (isManagedWarehouse(this.datasource)) {
        normalizeManagedWarehouseDatetimes(rows, data.meta);
      }
      return {
        rows,
        columns: data.meta?.map((col) => {
          const dataType = getFactTableTypeFromClickHouseType(col.type);
          return { name: col.name, ...(dataType && { dataType }) };
        }),
        statistics: data.statistics
          ? {
              // ClickHouse reports elapsed in seconds
              executionDurationMs: data.statistics.elapsed * 1000,
              rowsProcessed: data.statistics.rows_read,
              bytesProcessed: data.statistics.bytes_read,
            }
          : undefined,
      };
    } catch (e) {
      throw this.toQueryError(e, metadata);
    } finally {
      await closeClient(client);
    }
  }

  async *streamQuery(
    sql: string,
    setExternalId: ExternalIdCallback | undefined,
    metadata: RunQueryMetadata,
  ): QueryRowStream {
    const client = await this.createQueryClient(metadata.queryType);
    const startedAt = Date.now();
    let progress: ProgressRow["progress"] | undefined;
    try {
      // One JSON object per line: a row, running progress totals, or an error.
      // Closing this generator closes the client, which aborts the HTTP query
      // when the caller stops early.
      const results = await client.query({
        query: sql,
        format: "JSONEachRowWithProgress",
      });
      for await (const lines of results.stream<Record<string, unknown>>()) {
        const rows: Record<string, unknown>[] = [];
        for (const line of lines) {
          const event: unknown = line.json();
          // An error raised after rows were sent arrives as an
          // {"exception": ...} line in an otherwise normal response, which
          // servers before 25.1 wrap as a row. Parsed as a ClickHouseError
          // so toQueryError sees its code.
          const error = isRow(event) ? event.row : event;
          if (isException(error)) throw parseError(error.exception);
          if (isRow<Record<string, unknown>>(event)) rows.push(event.row);
          // The last one, sent after the last row, is the query's total.
          else if (isProgressRow(event)) progress = event.progress;
        }
        if (rows.length) yield rows;
      }
      return progress
        ? {
            // Servers before 25.1 report elapsed_ns as 0.
            executionDurationMs:
              Number(progress.elapsed_ns) / 1e6 || Date.now() - startedAt,
            rowsProcessed: Number(progress.read_rows),
            bytesProcessed: Number(progress.read_bytes),
          }
        : undefined;
    } catch (e) {
      throw this.toQueryError(e, metadata);
    } finally {
      await closeClient(client);
    }
  }

  private async createQueryClient(queryType: QueryType) {
    // Block queries until provisioned; the pending error makes existing UI
    // surfaces show the managed-warehouse callout.
    if (isManagedWarehouseAwaitingProvisioning(this.datasource)) {
      throw new ManagedWarehousePendingError();
    }
    const tls = await getClickHouseTLSOptions(this.params);
    const url = getClickHouseUrl(this.params);
    // ClickHouse rejects a password sent alongside certificate auth
    const password = tls && "cert" in tls ? undefined : this.params.password;
    return createClient({
      url,
      ...(tls ? { tls } : {}),
      ...(IS_CLOUD &&
        !isClickHouseCloud(url) &&
        getGuardedClientOptions(url, tls, this.params.username, password)),
      username: this.params.username,
      password,
      database: this.params.database,
      application: "GrowthBook",
      request_timeout: 3620_000,
      // The client warns per instance when request_timeout > 60s without progress headers; we create one per query.
      log: { level: ClickHouseLogLevel.ERROR },
      clickhouse_settings: {
        max_execution_time: Math.min(
          this.params.maxExecutionTime ?? 1800,
          3600,
        ),
        // Managed warehouse only: allow bare Dynamic JSON paths
        // (`attributes.x` / `properties.x`) in GROUP BY / ORDER BY. Generated
        // SQL always casts, so this only affects hand-written queries; gated to
        // managed warehouses because customer ClickHouse versions may not know
        // these settings.
        ...(isManagedWarehouse(this.datasource)
          ? {
              allow_suspicious_types_in_group_by: 1,
              allow_suspicious_types_in_order_by: 1,
              // Switch off the in-RAM hash join when memory runs short instead of failing the query.
              join_algorithm: "auto",
              // Bucket size after that switch; the 1GB default is itself too large an allocation under pressure.
              max_bytes_in_join: "268435456",
              ...(MEMORY_CAPPED_QUERY_TYPES.includes(queryType) && {
                max_memory_usage: CAPPED_QUERY_MAX_MEMORY_BYTES,
              }),
            }
          : {}),
      },
    });
  }

  /** Records a managed warehouse failure and returns the error to throw. */
  private toQueryError(e: unknown, metadata: RunQueryMetadata): unknown {
    // QueryRunner only logs failures at debug level (suppressed in prod), so this is
    // the only place Managed Warehouse failure rate/detail is visible in prod logs.
    if (!isManagedWarehouse(this.datasource)) return e;
    // Network failures (ECONNRESET etc.) aren't ClickHouseErrors but carry a Node errno code.
    const code =
      e instanceof ClickHouseError
        ? e.code
        : (e as NodeJS.ErrnoException)?.code || "unknown";
    try {
      logger.error(
        {
          err: e,
          orgId: this.datasource.organization,
          datasourceId: this.datasource.id,
          queryId: metadata.queryId,
        },
        `Managed Warehouse query failed (code ${code})`,
      );
      metrics
        .getCounter("clickhouse.managed_warehouse_errors")
        .increment({ code });
    } catch (telemetryError) {
      // Don't let a metrics/logging failure replace the query error below.
      logger.warn(
        telemetryError,
        "Failed to record Managed Warehouse query failure telemetry",
      );
    }

    if (code === CLICKHOUSE_MEMORY_LIMIT_EXCEEDED_CODE) {
      return new ManagedWarehouseOutOfMemoryError();
    }
    return e;
  }

  getInformationSchemaWhereClause(): string {
    if (!this.params.database)
      throw new Error(
        "No database name provided in ClickHouse connection. Please add a database by editing the connection settings.",
      );

    // For Managed Warehouse, filter out materialized views
    const extraWhere =
      this.datasource.type === "growthbook_clickhouse"
        ? " AND table_name NOT LIKE '%_mv'"
        : "";

    return `table_schema IN ('${this.params.database}')${extraWhere}`;
  }

  getFeatureEvalDiagnosticsQuery(
    params: FeatureEvalDiagnosticsQueryParams,
  ): string {
    if (this.datasource.type === "growthbook_clickhouse") {
      const featureKey = this.getSqlDialect().escapeStringLiteral(
        params.feature,
      );
      const oneWeekAgo = subDays(new Date(), 7);
      return `SELECT
        timestamp,
        feature AS feature_key,
        environment,
        value,
        source,
        ruleId,
        variationId
      FROM feature_usage
      WHERE feature = '${featureKey}'
        AND timestamp >= ${this.getSqlDialect().toTimestamp(oneWeekAgo)}
      ORDER BY timestamp DESC
      LIMIT 100`;
    }
    return super.getFeatureEvalDiagnosticsQuery(params);
  }

  async getFeatureUsage(
    feature: string,
    lookback: FeatureUsageLookback,
  ): Promise<{ start: number; rows: FeatureUsageAggregateRow[] }> {
    logger.info(
      `Getting feature usage for ${feature} with lookback ${lookback}`,
    );
    const start = new Date();
    start.setSeconds(0, 0);
    let roundedTimestamp = "";
    if (lookback === "15minute") {
      roundedTimestamp = "toStartOfMinute(timestamp)";
      start.setMinutes(start.getMinutes() - 15);
    } else if (lookback === "hour") {
      start.setHours(start.getHours() - 1);
      start.setMinutes(0);
      roundedTimestamp = "toStartOfFiveMinutes(timestamp)";
    } else if (lookback === "day") {
      start.setHours(start.getHours() - 24);
      start.setMinutes(0);
      roundedTimestamp = "toStartOfHour(timestamp)";
    } else if (lookback === "week") {
      start.setDate(start.getDate() - 7);
      start.setHours(0);
      start.setMinutes(0);
      roundedTimestamp = "toStartOfInterval(timestamp, INTERVAL 6 HOUR)";
    } else {
      throw new Error(`Invalid lookback: ${lookback}`);
    }

    const res = await this.runQuery(
      `
WITH _data as (
	SELECT
	  ${this.getSqlDialect().formatDateTimeString(roundedTimestamp)} as ts,
    environment,
    value,
    source,
    ruleId,
    variationId
  FROM feature_usage
	WHERE
	  timestamp > ${this.getSqlDialect().toTimestamp(start)}
	  AND feature = '${this.getSqlDialect().escapeStringLiteral(feature)}'
)
  SELECT
    ts,
    environment,
    value,
    source,
    ruleId,
    variationId,
    COUNT(*) as evaluations
  FROM _data
  GROUP BY
    ts,
    environment,
    value,
    source,
    ruleId,
    variationId
  ORDER BY evaluations DESC
  LIMIT 200
      `,
      undefined,
      { queryType: "featureUsage" },
    );

    return {
      start: start.getTime(),
      rows: res.rows.map((row) => ({
        timestamp: new Date(row.ts.includes("T") ? row.ts : row.ts + "Z"),
        environment: "" + row.environment,
        value: "" + row.value,
        source: "" + row.source,
        revision: "" + row.revision,
        ruleId: "" + row.ruleId,
        variationId: "" + row.variationId,
        evaluations: parseFloat(row.evaluations),
      })),
    };
  }
}
