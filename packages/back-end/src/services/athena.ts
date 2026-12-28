import { STSClient, AssumeRoleCommand } from "@aws-sdk/client-sts";
import {
  Athena,
  ResultSet,
  StartQueryExecutionCommandInput,
} from "@aws-sdk/client-athena";
import { ExternalIdCallback, QueryResponse } from "shared/types/integrations";
import { QueryStatistics } from "shared/types/query";
import { AthenaConnectionParams } from "shared/types/integrations/athena";
import { parseEnvInt, parseOptionalInt } from "shared/util";
import { ExternalQueryStatus } from "back-end/src/types/Integration";
import { getErrorMessage } from "back-end/src/util/errors";
import { logger } from "back-end/src/util/logger";
import { getFactTableTypeFromTrinoType } from "back-end/src/util/warehouseColumnTypes";
import { IS_CLOUD } from "back-end/src/util/secrets";

async function assumeRole(params: AthenaConnectionParams) {
  // build sts client
  const client = new STSClient();
  const command = new AssumeRoleCommand({
    RoleArn: params.assumeRoleARN,
    RoleSessionName: params.roleSessionName,
    ExternalId: params.externalId,
    DurationSeconds: params.durationSeconds,
  });

  return await client.send(command);
}

async function getAthenaInstance(params: AthenaConnectionParams) {
  // handle the instance profile
  if (!IS_CLOUD && params.authType === "auto") {
    return new Athena({
      region: params.region,
    });
  }

  // handle assuming a role first
  if (!IS_CLOUD && params.authType === "assumeRole") {
    // use client to assume another role
    const credentials = await assumeRole(params);

    return new Athena({
      credentials: {
        accessKeyId: credentials?.Credentials?.AccessKeyId || "",
        secretAccessKey: credentials?.Credentials?.SecretAccessKey || "",
        sessionToken: credentials?.Credentials?.SessionToken || "",
      },
      region: params.region,
    });
  }

  // handle access key + secret key
  return new Athena({
    credentials: {
      accessKeyId: params.accessKeyId || "",
      secretAccessKey: params.secretAccessKey || "",
    },
    region: params.region,
  });
}

// Athena pages hold at most 1,000 rows; only the first has the header row
export async function getAllQueryResults(
  athena: Pick<Athena, "getQueryResults">,
  QueryExecutionId: string,
): Promise<ResultSet | undefined> {
  let resultSet: ResultSet | undefined;
  let NextToken: string | undefined;
  do {
    const page = await athena.getQueryResults({ QueryExecutionId, NextToken });
    if (!page.ResultSet) break;
    if (!resultSet) {
      resultSet = { ...page.ResultSet, Rows: [...(page.ResultSet.Rows ?? [])] };
    } else {
      resultSet.Rows?.push(...(page.ResultSet.Rows ?? []));
    }
    NextToken = page.NextToken;
  } while (NextToken);
  return resultSet;
}

export async function cancelAthenaQuery(
  conn: AthenaConnectionParams,
  id: string,
) {
  const athena = await getAthenaInstance(conn);
  await athena.stopQueryExecution({
    QueryExecutionId: id,
  });
}

export function athenaStateToStatus(
  state: string | undefined,
  stateChangeReason: string | undefined,
): ExternalQueryStatus {
  switch (state) {
    case "QUEUED":
    case "RUNNING":
      return { state: "running" };
    case "SUCCEEDED":
      return { state: "succeeded" };
    case "FAILED":
      return { state: "failed", error: stateChangeReason || "Query failed" };
    case "CANCELLED":
      return {
        state: "failed",
        error: stateChangeReason || "Query was cancelled",
      };
    case undefined:
    default:
      return { state: "unknown", reason: "unrecognized" };
  }
}

export async function getAthenaQueryStatus(
  conn: AthenaConnectionParams,
  id: string,
): Promise<ExternalQueryStatus> {
  try {
    const athena = await getAthenaInstance(conn);
    const resp = await athena.getQueryExecution({ QueryExecutionId: id });
    return athenaStateToStatus(
      resp.QueryExecution?.Status?.State,
      resp.QueryExecution?.Status?.StateChangeReason,
    );
  } catch (e) {
    // Athena throws InvalidRequestException when the execution id is
    // unknown/purged.
    if (/was not found|not found|does not exist/i.test(getErrorMessage(e))) {
      return { state: "unknown", reason: "expired" };
    }
    return { state: "unknown", reason: "unreachable" };
  }
}

export async function runAthenaQuery(
  conn: AthenaConnectionParams,
  sql: string,
  setExternalId: ExternalIdCallback,
): Promise<QueryResponse> {
  // AWS Athena has a hard limit of 262,144 characters for the QueryString parameter
  // Fail early to avoid CPU and memory issues on the server
  const MAX_QUERY_LENGTH = 262144;
  if (sql.length > MAX_QUERY_LENGTH) {
    throw new Error(
      `Query string length (${sql.length} characters) exceeds Athena's maximum allowed length of ${MAX_QUERY_LENGTH} characters. Please simplify your query.`,
    );
  }

  const athena = await getAthenaInstance(conn);

  const { database, bucketUri, workGroup, catalog } = conn;

  const retryWaitTime =
    parseEnvInt(process.env.ATHENA_RETRY_WAIT_TIME, 60, {
      min: 1,
      name: "ATHENA_RETRY_WAIT_TIME",
    }) * 1000;

  const startQueryExecutionArgs: StartQueryExecutionCommandInput = {
    QueryString: sql,
    QueryExecutionContext: {
      Database: database || undefined,
      Catalog: catalog || undefined,
    },
    ResultConfiguration: {
      EncryptionConfiguration: {
        EncryptionOption: "SSE_S3",
      },
      OutputLocation: bucketUri,
    },
    WorkGroup: workGroup || "primary",
  };

  const resultReuseMaxAgeInMinutes = parseOptionalInt(
    conn.resultReuseMaxAgeInMinutes,
  );

  // Skipped when parsed setting is 0, NaN, or not present
  if (resultReuseMaxAgeInMinutes) {
    startQueryExecutionArgs.ResultReuseConfiguration = {
      ResultReuseByAgeConfiguration: {
        Enabled: true,
        MaxAgeInMinutes: resultReuseMaxAgeInMinutes,
      },
    };
  }

  const { QueryExecutionId } = await athena.startQueryExecution(
    startQueryExecutionArgs,
  );

  if (!QueryExecutionId) {
    throw new Error("Failed to start query");
  }

  if (setExternalId) {
    await setExternalId(QueryExecutionId);
  }

  let timeWaitingForFailure = 0;
  let statistics: QueryStatistics | undefined;
  const waitAndCheck = (delay: number) => {
    return new Promise<false | ResultSet>((resolve, reject) => {
      setTimeout(() => {
        athena
          .getQueryExecution({ QueryExecutionId })
          .then((resp) => {
            const State = resp.QueryExecution?.Status?.State;
            const StateChangeReason =
              resp.QueryExecution?.Status?.StateChangeReason;
            // Keep Athena's error type so failures can be grouped by code
            const failure = (message: string) =>
              Object.assign(new Error(message), {
                code: resp.QueryExecution?.Status?.AthenaError?.ErrorType,
              });

            if (State === "RUNNING" || State === "QUEUED") {
              if (timeWaitingForFailure > 0) {
                logger.debug(
                  `Athena query (${QueryExecutionId}) recovered from SlowDown error in ${
                    timeWaitingForFailure + delay
                  }ms`,
                );
              }
              timeWaitingForFailure = 0;
              resolve(false);
            } else if (State === "FAILED") {
              // If the query failed because of throttling, continue waiting for a bit
              // Sometimes the query will transition back to a running state
              if (StateChangeReason?.includes("SlowDown")) {
                if (timeWaitingForFailure === 0) {
                  logger.debug(
                    `Athena query (${QueryExecutionId}) received SlowDown error, waiting up to ${retryWaitTime}ms for transition back to running`,
                  );
                }

                timeWaitingForFailure += delay;

                if (timeWaitingForFailure >= retryWaitTime) {
                  logger.debug(
                    `Athena query (${QueryExecutionId}) received SlowDown error, has not recovered within ${timeWaitingForFailure}ms, failing query`,
                  );
                  reject(failure(StateChangeReason));
                } else {
                  resolve(false);
                }
              } else {
                reject(failure(StateChangeReason || "Query failed"));
              }
            } else if (State === "CANCELLED") {
              reject(new Error("Query was cancelled"));
            } else {
              const stats = resp.QueryExecution?.Statistics;
              statistics = stats && {
                executionDurationMs: stats.EngineExecutionTimeInMillis,
                bytesProcessed: stats.DataScannedInBytes,
                warehouseCachedResult:
                  stats.ResultReuseInformation?.ReusedPreviousResult,
              };
              getAllQueryResults(athena, QueryExecutionId)
                .then((ResultSet) => {
                  if (ResultSet) {
                    resolve(ResultSet);
                  } else {
                    reject("Query did not return results");
                  }
                })
                .catch((e) => {
                  logger.warn(e, "Athena query failed");
                  reject(e);
                });
            }
          })
          .catch((e) => {
            logger.warn(e, "Athena query failed");
            reject(e);
          });
      }, delay);
    });
  };

  // Check for results with an exponential back-off
  // Max time waiting = ~30 minutes
  for (let i = 0; i < 62; i++) {
    const result = await waitAndCheck(500 * Math.pow(1.1, i));
    if (result && result.Rows && result.ResultSetMetadata?.ColumnInfo) {
      const columnInfo = result.ResultSetMetadata.ColumnInfo;
      const keys = columnInfo.map((info) => info.Name);
      return {
        rows: result.Rows.slice(1).map((row) => {
          // eslint-disable-next-line
          const obj: any = {};
          if (row.Data) {
            row.Data.forEach((value, i) => {
              obj[keys[i] as string] = value.VarCharValue || null;
            });
          }
          return obj;
        }),
        // Athena returns every value as a string, so use its declared types.
        columns: columnInfo
          .filter((info) => info.Name !== undefined)
          .map((info) => {
            const dataType = info.Type
              ? getFactTableTypeFromTrinoType(info.Type)
              : undefined;
            return {
              name: info.Name as string,
              ...(dataType && { dataType }),
            };
          }),
        statistics,
      };
    }
  }

  // Cancel the query if it reaches this point
  await athena.stopQueryExecution({ QueryExecutionId });
  throw new Error("Query timed out after 30 minutes");
}
