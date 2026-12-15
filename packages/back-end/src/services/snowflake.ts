import { createPrivateKey } from "crypto";
import { z } from "zod";
import {
  Column,
  Connection,
  QueryStatus,
  RowStatement,
  createConnection,
} from "snowflake-sdk";
import { version as SNOWFLAKE_SDK_VERSION } from "snowflake-sdk/package.json";
import {
  ExternalIdCallback,
  QueryResponse,
  QueryResponseColumnData,
} from "shared/types/integrations";
import { SnowflakeConnectionParams } from "shared/types/integrations/snowflake";
import { FactTableColumnType } from "shared/types/fact-table";
import { QueryMetadata, QueryStatistics } from "shared/types/query";
import { TEST_QUERY_SQL } from "back-end/src/integrations/SqlIntegration";
import { IS_CLOUD, SNOWFLAKE_PROXY } from "back-end/src/util/secrets";
import { getEgressProxy, parseProxyUrl } from "back-end/src/util/egressGuard";
import { ExternalQueryStatus } from "back-end/src/types/Integration";
import { getQueryTagString } from "back-end/src/util/integration";
import { getErrorMessage } from "back-end/src/util/errors";
import { logger } from "back-end/src/util/logger";

type ProxyOptions = {
  proxyHost?: string;
  proxyPassword?: string;
  proxyUser?: string;
  proxyPort?: number;
  proxyProtocol?: string;
};
// Snowflake reports each column's type on the statement, so the output schema is
// available even when a query returns no rows. The SDK exposes type predicates
// rather than a stable type string, so use those.
function getColumnDataType(col: Column): FactTableColumnType {
  if (col.isNumber()) return "number";
  if (col.isBoolean()) return "boolean";
  if (col.isDate() || col.isTime() || col.isTimestamp()) return "date";
  if (col.isVariant() || col.isObject() || col.isMap()) return "json";
  if (col.isBinary()) return "binary";
  if (col.isString()) return "string";
  // ARRAY and anything the SDK doesn't classify
  return "other";
}

// The SDK only lets `account` name a Snowflake-owned host, so a custom access
// URL is the one way to aim it elsewhere. On Cloud those connections go through
// WEBHOOK_PROXY, the egress proxy that blocks internal addresses.
function getProxySettings(customAccessUrl: boolean): ProxyOptions {
  if (!SNOWFLAKE_PROXY && !(IS_CLOUD && customAccessUrl)) return {};

  const proxy = SNOWFLAKE_PROXY
    ? parseProxyUrl(SNOWFLAKE_PROXY)
    : getEgressProxy();
  return {
    proxyProtocol: proxy.protocol,
    proxyHost: proxy.host,
    proxyPort: proxy.port,
    proxyUser: proxy.username,
    proxyPassword: proxy.password,
  };
}

const SNOWFLAKE_QUERY_TAG_MAX_LENGTH = 2000;

export function buildSnowflakeConnection(
  conn: SnowflakeConnectionParams,
  queryMetadata?: QueryMetadata,
): Connection {
  // remove the .us-west-2 from the account name
  const account = conn.account.replace(/\.us-west-2$/, "");

  let authenticationDetails;
  if (conn.authMethod === "key-pair") {
    try {
      const privateKeyObject = createPrivateKey({
        key: conn.privateKey!,
        format: "pem",
        passphrase: conn.privateKeyPassword,
      });

      authenticationDetails = {
        authenticator: "SNOWFLAKE_JWT",
        privateKey: privateKeyObject
          .export({
            format: "pem",
            type: "pkcs8",
          })
          .toString(),
      };
    } catch (e) {
      throw new Error("Invalid private key or private key password");
    }
  } else if (conn.authMethod === "workload-identity") {
    // On Cloud the ambient identity would be GrowthBook's infrastructure, not the customer's.
    if (IS_CLOUD) {
      throw new Error(
        "Workload Identity authentication is only supported on self-hosted GrowthBook installations",
      );
    }
    // Fail before connecting; the SDK would also accept OIDC, which needs a token we don't plumb.
    if (
      conn.workloadIdentityProvider !== "AWS" &&
      conn.workloadIdentityProvider !== "AZURE" &&
      conn.workloadIdentityProvider !== "GCP"
    ) {
      throw new Error(
        "Workload Identity authentication requires a cloud provider (AWS, AZURE, or GCP)",
      );
    }
    authenticationDetails = {
      authenticator: "WORKLOAD_IDENTITY",
      workloadIdentityProvider: conn.workloadIdentityProvider,
    };
  } else {
    authenticationDetails = {
      password: conn.password,
    };
  }

  return createConnection({
    account,
    username: conn.username,
    ...authenticationDetails,

    database: conn.database,
    schema: conn.schema,
    warehouse: conn.warehouse,
    role: conn.role,
    ...getProxySettings(!!conn.accessUrl),
    application: "GrowthBook_GrowthBook",
    accessUrl: conn.accessUrl ? conn.accessUrl : undefined,
    queryTag: getQueryTagString(
      queryMetadata ?? {},
      SNOWFLAKE_QUERY_TAG_MAX_LENGTH,
    ),
  });
}

function connectSnowflake(
  connection: Connection,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const promiseTimeout = setTimeout(() => {
      reject(new Error("Snowflake connection timeout"));
    }, timeoutMs);
    connection.connect((err) => {
      clearTimeout(promiseTimeout);
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    });
  });
}

// Per-query stats from the undocumented endpoint behind getQueryStatus; needs no warehouse
const snowflakeQueryMonitoringValidator = z.object({
  data: z.object({
    queries: z.array(
      z.object({
        // -1 when no warehouse ran the query (result cache or metadata only)
        clusterNumber: z.number().nullish(),
        stats: z.record(z.string(), z.unknown()).nullish(),
      }),
    ),
  }),
});

export function snowflakeMonitoringToStatistics(
  data: unknown,
): QueryStatistics | undefined {
  const parsed = snowflakeQueryMonitoringValidator.safeParse(data);
  const query = parsed.success ? parsed.data.data.queries[0] : undefined;
  if (!query) return undefined;

  const stats = query.stats ?? {};
  const read = (key: string) => {
    const value = stats[key];
    return typeof value === "number" ? value : undefined;
  };
  // Zero counters are omitted; only treat missing as 0 when the format is the one we verified
  const recognized =
    query.clusterNumber === -1 || read("xpExecTime") !== undefined;
  const count = (key: string) => (recognized ? (read(key) ?? 0) : undefined);

  return {
    executionDurationMs: count("xpExecTime"),
    bytesProcessed: count("scanBytes"),
    partitionsScanned: count("scanFiles"),
    partitionsTotal: count("scanOriginalFiles"),
  };
}

function getSnowflakeQueryStatistics(
  queryId: string,
  monitoringData: unknown,
): QueryStatistics | undefined {
  const statistics = snowflakeMonitoringToStatistics(monitoringData);
  if (statistics?.executionDurationMs === undefined) {
    logger.warn(
      `Snowflake: unrecognized monitoring response for query ${queryId}; no execution statistics recorded`,
    );
  }
  return statistics;
}

function destroySnowflakeConnection(connection: Connection): Promise<void> {
  return new Promise((resolve) => {
    if (!connection.isUp()) {
      resolve();
      return;
    }
    connection.destroy((err) => {
      if (err) {
        logger.debug(`Failed to destroy Snowflake connection: ${err.message}`);
      }
      resolve();
    });
  });
}

// Connects and submits the query, and returns its id without waiting for it to
// finish.
async function submitSnowflakeQuery(
  connection: Connection,
  sql: string,
  setExternalId?: ExternalIdCallback,
): Promise<string> {
  // promise with timeout to prevent hanging, esp. for test query
  const connectionTimeout = sql === TEST_QUERY_SQL ? 30000 : 600000;
  await connectSnowflake(connection, connectionTimeout);

  // Submit with asyncExec: true so Snowflake responds immediately with the
  // queryId before the query finishes executing to manage this query (e.g.
  // cancel it in flight)
  const queryId = await new Promise<string>((resolve, reject) => {
    connection.execute({
      sqlText: sql,
      asyncExec: true,
      complete: (err, stmt) => {
        if (err) {
          reject(err);
        } else {
          const id = stmt.getQueryId();
          if (!id) {
            // We submitted with `asyncExec: true`, in which case the SDK is
            // contractually required to populate a queryId on the statement
            // before invoking `complete`. Hitting this branch points at an
            // SDK regression or a Snowflake control-plane response shape
            // change — not anything the user did to their SQL.
            reject(
              new Error(
                `Snowflake did not return a query ID for an asynchronous ` +
                  `execution. This is almost certainly a bug in ` +
                  `snowflake-sdk@${SNOWFLAKE_SDK_VERSION} or a Snowflake ` +
                  `REST API change rather than a problem with your query; ` +
                  `please report it with the SDK version and any driver ` +
                  `logs.`,
              ),
            );
          } else {
            resolve(id);
          }
        }
      },
    });
  });

  // Persist the query ID immediately — this is what lets cancelQuery work
  // while the query is still running.
  if (setExternalId) {
    try {
      await setExternalId(queryId);
    } catch (e) {
      logger.debug(
        `Snowflake: failed to persist external id ${queryId}: ${getErrorMessage(e)}`,
      );
    }
  }
  return queryId;
}

// Waits for the query to finish. With streamResult, `rows` is empty and the
// caller reads them from the statement.
function getSnowflakeResult(
  connection: Connection,
  queryId: string,
  streamResult: boolean,
): Promise<{
  stmt: RowStatement;
  rows: Record<string, unknown>[];
  monitoringData: unknown;
}> {
  return new Promise((resolve, reject) => {
    connection
      .getResultsFromQueryId({
        queryId,
        streamResult,
        complete: (err, stmt, rows, monitoringData) => {
          if (err) {
            reject(err);
          } else {
            resolve({ stmt, rows: rows || [], monitoringData });
          }
        },
      })
      .catch(reject);
  });
}

// Annoyingly, Snowflake turns all column names into all caps
// Need to lowercase them here so they match other data sources
function lowercaseKeys(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k.toLowerCase(), v]),
  );
}

// eslint-disable-next-line
export async function runSnowflakeQuery<T extends Record<string, any>>(
  conn: SnowflakeConnectionParams,
  sql: string,
  setExternalId?: ExternalIdCallback,
  queryMetadata?: QueryMetadata,
): Promise<QueryResponse<T[]>> {
  const connection = buildSnowflakeConnection(conn, queryMetadata);

  // The connection holds an HTTP keep-alive session and an SDK heartbeat
  // timer; both leak if we don't explicitly destroy the connection on every
  // exit path. Wrap everything from here on (including connect, so any OS
  // resources allocated mid-handshake are released) in try/finally.
  try {
    const queryId = await submitSnowflakeQuery(connection, sql, setExternalId);
    const res = await getSnowflakeResult(connection, queryId, false);

    const columns: QueryResponseColumnData[] = (
      res.stmt.getColumns() ?? []
    ).map((col) => ({
      name: col.getName().toLowerCase(),
      dataType: getColumnDataType(col),
    }));
    const statistics = getSnowflakeQueryStatistics(queryId, res.monitoringData);

    return { rows: res.rows.map(lowercaseKeys) as T[], columns, statistics };
  } finally {
    await destroySnowflakeConnection(connection);
  }
}

// The SDK streams single rows; callers handle each chunk as one write.
const STREAM_CHUNK_ROWS = 1000;

export async function* streamSnowflakeQuery(
  conn: SnowflakeConnectionParams,
  sql: string,
  queryMetadata: QueryMetadata,
  setExternalId?: ExternalIdCallback,
): AsyncGenerator<Record<string, unknown>[], QueryStatistics | undefined> {
  const connection = buildSnowflakeConnection(conn, queryMetadata);
  try {
    const queryId = await submitSnowflakeQuery(connection, sql, setExternalId);
    // The query has finished once this resolves, so a caller stopping early
    // only stops the download of its stored result.
    const { stmt, monitoringData } = await getSnowflakeResult(
      connection,
      queryId,
      true,
    );
    let rows: Record<string, unknown>[] = [];
    for await (const row of stmt.streamRows()) {
      rows.push(lowercaseKeys(row));
      if (rows.length === STREAM_CHUNK_ROWS) {
        yield rows;
        rows = [];
      }
    }
    if (rows.length) yield rows;
    return getSnowflakeQueryStatistics(queryId, monitoringData);
  } finally {
    await destroySnowflakeConnection(connection);
  }
}

// Cancels a running Snowflake query by issuing a direct abort against the
// REST API. We construct a Statement bound to the existing query id via
// `connection.fetchResult` and call `.cancel()` on it — that posts to
// `/queries/<queryId>/abort-request`, which is the same control-plane
// endpoint Snowflake's Web UI uses for "Cancel Query".
export async function cancelSnowflakeQuery(
  conn: SnowflakeConnectionParams,
  queryId: string,
): Promise<void> {
  const connection = buildSnowflakeConnection(conn);
  try {
    await connectSnowflake(connection, 30000);

    await new Promise<void>((resolve, reject) => {
      // `fetchResult` requires `sqlText` per the TS types but doesn't use
      // it on the cancel path today — only the queryId on the statement
      // context matters for the abort URL. Pass a non-empty sentinel so we
      // don't silently break if a future SDK version starts validating
      // sqlText (e.g. rejecting empty strings).
      const statement = connection.fetchResult({
        queryId,
        sqlText: "-- growthbook cancel",
        // Side effect of fetchResult is a result-fetch request, which we
        // don't care about. Swallow whatever it returns.
        complete: () => {},
      });

      statement.cancel((err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });

    logger.debug(`Cancelled Snowflake query ${queryId}`);
  } finally {
    await destroySnowflakeConnection(connection);
  }
}

export function snowflakeStatusToExternalStatus(
  status: string,
  { isRunning, isError }: { isRunning: boolean; isError: boolean },
): ExternalQueryStatus {
  if (isRunning) return { state: "running" };
  if (isError) return { state: "failed", error: status };
  if (status === "SUCCESS") return { state: "succeeded" };
  // NO_QUERY_DATA means the query id is no longer in Snowflake's monitoring
  // history (expired), not that the query is still running.
  if (status === "NO_QUERY_DATA")
    return { state: "unknown", reason: "expired" };
  return { state: "unknown", reason: "unrecognized" };
}

export async function getSnowflakeQueryStatus(
  conn: SnowflakeConnectionParams,
  queryId: string,
): Promise<ExternalQueryStatus> {
  const connection = buildSnowflakeConnection(conn);
  try {
    await connectSnowflake(connection, 30000);
    const status = await connection.getQueryStatus(queryId);
    return snowflakeStatusToExternalStatus(status, {
      isRunning: connection.isStillRunning(status as QueryStatus),
      isError: connection.isAnError(status),
    });
  } catch (e) {
    logger.debug(
      `Failed to get Snowflake query status ${queryId}: ${getErrorMessage(e)}`,
    );
    return { state: "unknown", reason: "unreachable" };
  } finally {
    await destroySnowflakeConnection(connection);
  }
}
