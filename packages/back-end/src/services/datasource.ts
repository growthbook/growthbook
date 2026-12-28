import { AES, enc } from "crypto-js";
import uniqid from "uniqid";
import {
  assertSafeReadOnlySQL,
  getSqlStringRules,
  MAX_USER_SQL_LENGTH,
} from "shared/sql";
import { getDimensionRequiredColumns } from "shared/experiments";
import { DimensionInterface } from "shared/types/dimension";
import {
  SqlDialect,
  SqlIdentifierQuote,
  TemplateVariables,
} from "shared/types/sql";
import {
  ExperimentExposuresQueryParams,
  ExperimentExposuresQueryResponse,
  FeatureEvalDiagnosticsQueryResponseRows,
  QueryResponseColumnData,
  TestQueryResult,
  TestQueryRow,
  UserExperimentExposuresQueryResponseRows,
} from "shared/types/integrations";
import {
  DataSourceInterface,
  DataSourceParams,
  DataSourceType,
  ExposureQuery,
  FeatureUsageQuery,
} from "shared/types/datasource";
import { DetectedColumn, FactTableColumnType } from "shared/types/fact-table";
import { FeatureInterface } from "shared/types/feature";
import { QueryStatistics, QueryType, TestQueryType } from "shared/types/query";
import {
  formatQueryExecutionErrorForApi,
  DataSourceParamsForType,
  mergeDataSourceParams,
  redactSecretParams,
  getExposureQueryExperimentIdColumn,
  getExposureQueryExperimentNameColumn,
  getExposureQueryIdentifierColumn,
  getExposureQueryTimestampColumn,
  getExposureQueryVariationIdColumn,
  getExposureQueryVariationNameColumn,
  getFeatureUsageFeatureKeyColumn,
  getFeatureUsageRequiredColumns,
  getFeatureUsageTimestampColumn,
} from "shared/util";
import { columnNamesMatch, determineColumnTypes } from "back-end/src/util/sql";
import { detectColumnsFromQueryResult } from "back-end/src/util/factTable";
import { ENCRYPTION_KEY } from "back-end/src/util/secrets";
import GoogleAnalytics from "back-end/src/integrations/GoogleAnalytics";
import Athena from "back-end/src/integrations/Athena";
import Presto from "back-end/src/integrations/Presto";
import Databricks from "back-end/src/integrations/Databricks";
import Redshift from "back-end/src/integrations/Redshift";
import Snowflake from "back-end/src/integrations/Snowflake";
import Postgres from "back-end/src/integrations/Postgres";
import Vertica from "back-end/src/integrations/Vertica";
import AdobeExperiencePlatformQueryService from "back-end/src/integrations/AdobeExperiencePlatformQueryService";
import BigQuery from "back-end/src/integrations/BigQuery";
import ClickHouse from "back-end/src/integrations/ClickHouse";
import Mixpanel from "back-end/src/integrations/Mixpanel";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import Mysql from "back-end/src/integrations/Mysql";
import Mssql from "back-end/src/integrations/Mssql";
import SqlIntegration from "back-end/src/integrations/SqlIntegration";
import {
  getDataSourceById,
  recordServerCertVerification,
} from "back-end/src/models/DataSourceModel";
import {
  getNextVerifyServerCert,
  ServerCertCheck,
} from "back-end/src/services/postgres";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import { BadRequestError, SQLExecutionError } from "back-end/src/util/errors";
import { closeMssqlPool } from "back-end/src/util/mssqlPoolManager";
import { logger } from "back-end/src/util/logger";

// freeFormQuery runs user-authored SQL; we should only use it for this scenario
const FREE_FORM_QUERY_TYPE: QueryType = "freeFormQuery";

export function decryptDataSourceParams<T = DataSourceParams>(
  encrypted: string,
): T {
  return JSON.parse(AES.decrypt(encrypted, ENCRYPTION_KEY).toString(enc.Utf8));
}

export function encryptParams(params: DataSourceParams): string {
  return AES.encrypt(JSON.stringify(params), ENCRYPTION_KEY).toString();
}

export function getNonSensitiveParams<T extends DataSourceType>(
  integration: SourceIntegrationInterface<T>,
): DataSourceParamsForType<T> {
  return redactSecretParams<T>(integration.datasource.type, integration.params);
}

export function mergeParams<T extends DataSourceType>(
  integration: SourceIntegrationInterface<T>,
  newParams: Partial<DataSourceParamsForType<T>>,
) {
  const prevParams = integration.params ?? {};
  integration.params = mergeDataSourceParams<T>(
    integration.datasource.type,
    integration.params,
    newParams,
  );
  // So a connection test is as strict as the saved data source will be
  const verifyServerCert = getNextVerifyServerCert(
    integration.datasource.type,
    prevParams,
    integration.params,
    integration.datasource.verifyServerCert,
  );
  if (verifyServerCert !== undefined) {
    // A copy: callers still compare against the stored data source. The fresh
    // ciphertext keeps a test of this draft from being recorded on the saved one.
    integration.datasource = Object.assign({}, integration.datasource, {
      verifyServerCert,
      params: encryptParams(integration.params),
    });
  }
}

export function getServerCertCheck(
  datasource: DataSourceInterface,
): ServerCertCheck {
  const verify = datasource.verifyServerCert ?? null;
  if (verify === true) return { lenient: false };
  if (verify === false) return { lenient: true };
  return {
    lenient: true,
    onChecked: (authorized, error) => {
      if (!authorized) {
        logger.warn(
          { datasource: datasource.id, organization: datasource.organization },
          `Server certificate failed verification against the CA cert: ${error}`,
        );
      }
      recordServerCertVerification(datasource, authorized).catch((e) =>
        logger.warn(e, "Failed to record server certificate verification"),
      );
    },
  };
}

function getIntegrationObj(
  context: ReqContext,
  datasource: DataSourceInterface,
): SourceIntegrationInterface {
  switch (datasource.type) {
    case "growthbook_clickhouse":
      return new ClickHouse(context, datasource);
    case "athena":
      return new Athena(context, datasource);
    case "redshift":
      return new Redshift(context, datasource);
    case "google_analytics":
      return new GoogleAnalytics(context, datasource);
    case "snowflake":
      return new Snowflake(context, datasource);
    case "postgres":
      return new Postgres(context, datasource);
    case "vertica":
      return new Vertica(context, datasource);
    case "adobe_experience_platform_query_service":
      return new AdobeExperiencePlatformQueryService(context, datasource);
    case "mysql":
      return new Mysql(context, datasource);
    case "mssql":
      return new Mssql(context, datasource);
    case "bigquery":
      return new BigQuery(context, datasource);
    case "clickhouse":
      return new ClickHouse(context, datasource);
    case "mixpanel":
      return new Mixpanel(context, datasource);
    case "presto":
      return new Presto(context, datasource);
    case "databricks":
      return new Databricks(context, datasource);
  }
}

export async function getIntegrationFromDatasourceId(
  context: ReqContext | ApiReqContext,
  id: string,
  throwOnDecryptionError: boolean = false,
) {
  const datasource = await getDataSourceById(context, id);
  if (!datasource) {
    throw new Error("Could not load data source");
  }
  return getSourceIntegrationObject(
    context,
    datasource,
    throwOnDecryptionError,
  );
}

export function getSourceIntegrationObject<D extends DataSourceInterface>(
  context: ReqContext | ApiReqContext,
  datasource: D,
  throwOnDecryptionError?: boolean,
): SourceIntegrationInterface<D["type"]>;
export function getSourceIntegrationObject(
  context: ReqContext | ApiReqContext,
  datasource: DataSourceInterface,
  throwOnDecryptionError: boolean = false,
) {
  const obj = getIntegrationObj(context, datasource);

  // Sanity check, this should never happen
  if (!obj) {
    throw new Error("Unknown data source type: " + datasource.type);
  }

  if (throwOnDecryptionError && obj.decryptionError) {
    throw new Error(
      "Could not decrypt data source credentials. View the data source settings for more info.",
    );
  }

  return obj;
}

export function assertSqlDataSource(
  context: ReqContext | ApiReqContext,
  datasource: DataSourceInterface,
) {
  const { queryLanguage } = getSourceIntegrationObject(
    context,
    datasource,
  ).getSourceProperties();
  if (queryLanguage !== "sql") {
    throw new BadRequestError(
      `Fact Tables need a SQL Data Source. ${datasource.name} doesn't use SQL.`,
    );
  }
}

// The identifier-quote character (`"` or backtick) for an integration's SQL
// dialect. This is the authoritative source — each dialect declares its own
// `identifierQuote` — used off the query path (virtual-column dependency scans,
// test-query building) to expand/detect quoted column identifiers correctly.
// Non-SQL sources (e.g. Mixpanel) cannot back a fact table, so the standard
// double quote is a safe fallback.
export function getIntegrationIdentifierQuote(
  integration: SourceIntegrationInterface,
): SqlIdentifierQuote {
  return getIntegrationSqlDialect(integration)?.identifierQuote ?? '"';
}

// The identifier-quote character for a datasource ID, falling back to `"` when
// the datasource isn't found.
export async function getDatasourceIdentifierQuote(
  context: ReqContext | ApiReqContext,
  datasourceId: string,
): Promise<SqlIdentifierQuote> {
  const datasource = await getDataSourceById(context, datasourceId);
  return datasource
    ? getIntegrationIdentifierQuote(
        getSourceIntegrationObject(context, datasource),
      )
    : '"';
}

// The SQL dialect backing an integration, or null for non-SQL sources
// (e.g. Mixpanel), which have no dialect to generate SQL with.
export function getIntegrationSqlDialect(
  integration: SourceIntegrationInterface,
): SqlDialect | null {
  return integration instanceof SqlIntegration
    ? integration.getSqlDialect()
    : null;
}

export async function testDataSourceConnection(
  context: ReqContext,
  datasource: DataSourceInterface,
) {
  const integration = getSourceIntegrationObject(context, datasource);
  await integration.testConnection();
}

// Test Connection waits on this, so a slow lookup gives up rather than hold
// up the result.
const GA4_LOOKUP_TIMEOUT_MS = 5000;

// Never throws: a missing permission, an API error, or a timeout just means
// there's nothing to offer.
export async function findGoogleAnalytics4Exports(
  context: ReqContext,
  datasource: DataSourceInterface,
): Promise<string[]> {
  if (datasource.type !== "bigquery") return [];
  const integration = getSourceIntegrationObject(context, datasource);
  if (!(integration instanceof BigQuery)) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string[]>((resolve) => {
    timer = setTimeout(() => {
      logger.warn("Timed out looking for Google Analytics 4 exports");
      resolve([]);
    }, GA4_LOOKUP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      integration.listGoogleAnalytics4Exports(),
      timeout,
    ]);
  } catch (e) {
    logger.warn(e, "Could not look for Google Analytics 4 exports");
    return [];
  } finally {
    clearTimeout(timer);
  }
}

// MSSQL caches connection pools by Data Source id. An unsaved test uses a
// throwaway id so it does not replace a saved Data Source's pool, then closes
// that pool. Other engines open a connection for the test and drop it.
export async function testUnsavedDataSourceConnection(
  context: ReqContext,
  datasource: DataSourceInterface,
) {
  if (datasource.type !== "mssql") {
    await testDataSourceConnection(context, datasource);
    return;
  }

  const id = uniqid("ds_connection_test_");
  try {
    await testDataSourceConnection(context, { ...datasource, id });
  } finally {
    await closeMssqlPool(id);
  }
}

export async function runFreeFormQuery(
  context: ReqContext,
  datasource: DataSourceInterface,
  query: string,
  limit?: number,
): Promise<{
  results?: TestQueryRow[];
  duration?: number;
  error?: string;
  sql?: string;
  limit?: number;
  columns?: QueryResponseColumnData[];
}> {
  if (!context.permissions.canRunSqlExplorerQueries(datasource)) {
    throw new Error("Permission denied");
  }

  const integration = getSourceIntegrationObject(context, datasource);
  const dialect = getIntegrationSqlDialect(integration);

  // The Mixpanel integration does not support test queries
  if (!dialect || !integration.getFreeFormQuery || !integration.runTestQuery) {
    throw new Error("Unable to test query.");
  }

  const sql = integration.getFreeFormQuery(query, limit);
  try {
    // Check the query as written and as sent: limiting and formatting it
    // rewrites the text
    for (const text of [query, sql]) {
      assertSafeReadOnlySQL(text, getSqlStringRules(dialect), {
        allowMetadataStatements: true,
        maxLength: MAX_USER_SQL_LENGTH,
      });
    }
    const { results, duration, columns } = await integration.runTestQuery(
      sql,
      ["timestamp"],
      FREE_FORM_QUERY_TYPE,
      null,
    );

    // Build a type map from SQL engine metadata
    const typeMap = new Map<string, FactTableColumnType>();
    columns?.forEach((col) => {
      if (col.dataType !== undefined && col.dataType !== "json") {
        typeMap.set(col.name, col.dataType);
      }
    });

    // Enhance with inferred types from actual data
    const detectedColumns = determineColumnTypes(results, typeMap);
    detectedColumns.forEach((col) => {
      typeMap.set(col.column, col.datatype);
    });

    // Build final columns array
    const finalColumns: QueryResponseColumnData[] = Array.from(
      typeMap.entries(),
    ).map(([name, dataType]) => ({ name, dataType }));

    return {
      results,
      duration,
      sql,
      columns: finalColumns,
    };
  } catch (e) {
    return {
      error: formatQueryExecutionErrorForApi(e),
      sql,
    };
  }
}

export async function runUserExposureQuery(
  context: ReqContext,
  datasource: DataSourceInterface,
  unitId: string,
  userIdType: string,
  lookbackDays: number,
): Promise<{
  rows?: UserExperimentExposuresQueryResponseRows;
  statistics?: QueryStatistics;
  error?: string;
  sql?: string;
}> {
  if (!context.permissions.canRunExperimentQueries(datasource)) {
    throw new Error("Permission denied");
  }

  const integration = getSourceIntegrationObject(context, datasource);

  // The Mixpanel and GA integrations do not support user exposures queries
  if (
    !integration.getUserExperimentExposuresQuery ||
    !integration.runUserExperimentExposuresQuery
  ) {
    throw new Error("Unable to run user exposures query.");
  }

  const sql = integration.getUserExperimentExposuresQuery({
    unitId,
    userIdType,
    lookbackDays,
  });

  try {
    const { rows, statistics } =
      await integration.runUserExperimentExposuresQuery(sql);
    return {
      rows,
      statistics,
      sql,
    };
  } catch (e) {
    return {
      error: formatQueryExecutionErrorForApi(e),
      sql,
    };
  }
}

export async function runFeatureEvalDiagnosticsQuery(
  context: ReqContext,
  datasource: DataSourceInterface,
  feature: Pick<FeatureInterface, "id" | "project">,
  environments?: string[],
): Promise<{
  rows?: FeatureEvalDiagnosticsQueryResponseRows;
  statistics?: QueryStatistics;
  error?: string;
  sql?: string;
}> {
  if (
    !context.permissions.canRunFeatureDiagnosticsQueries(feature, datasource)
  ) {
    context.permissions.throwPermissionError();
  }

  const integration = getSourceIntegrationObject(context, datasource);

  // The Mixpanel and GA integrations do not support feature usage queries
  if (
    !integration.getFeatureEvalDiagnosticsQuery ||
    !integration.runFeatureEvalDiagnosticsQuery
  ) {
    throw new Error(
      "Datasource does not support feature evaluation diagnostics queries.",
    );
  }

  const sql = integration.getFeatureEvalDiagnosticsQuery({
    feature: feature.id,
    environments,
  });

  try {
    const { rows, statistics } =
      await integration.runFeatureEvalDiagnosticsQuery(sql);
    return {
      rows,
      statistics,
      sql,
    };
  } catch (e) {
    throw new SQLExecutionError(formatQueryExecutionErrorForApi(e), sql);
  }
}

export async function runExperimentExposuresQuery(
  integration: SourceIntegrationInterface,
  params: ExperimentExposuresQueryParams,
): Promise<ExperimentExposuresQueryResponse & { sql: string }> {
  if (
    !integration.getExperimentExposuresQuery ||
    !integration.runExperimentExposuresQuery
  ) {
    throw new Error(
      "Exposure logs are not supported for this Data Source type.",
    );
  }

  const sql = integration.getExperimentExposuresQuery(params);
  const { rows, statistics } =
    await integration.runExperimentExposuresQuery(sql);
  return { rows, statistics, sql };
}

export async function testQuery(
  context: ReqContext,
  datasource: DataSourceInterface,
  query: string,
  queryType: TestQueryType,
  templateVariables?: TemplateVariables,
  limit?: number,
  timestampColumn?: string,
  // Return detected output columns along with sampled rows.
  detectColumns?: boolean,
): Promise<{
  results?: TestQueryRow[];
  duration?: number;
  error?: string;
  sql?: string;
  columns?: DetectedColumn[];
}> {
  if (!context.permissions.canRunTestQueries(datasource)) {
    throw new Error("Permission denied");
  }

  const integration = getSourceIntegrationObject(context, datasource);

  // The Mixpanel integration does not support test queries
  if (!integration.getTestQuery || !integration.runTestQuery) {
    throw new Error("Unable to test query.");
  }

  const timestampCols = timestampColumn ? [timestampColumn] : ["timestamp"];

  const sql = integration.getTestQuery({
    query,
    templateVariables,
    testDays: context.org.settings?.testQueryDays,
    limit,
    timestampColumn,
  });
  try {
    const result = await integration.runTestQuery(
      sql,
      timestampCols,
      queryType,
      null,
    );

    return {
      results: result.results,
      duration: result.duration,
      sql,
      ...(detectColumns
        ? { columns: detectColumnsFromQueryResult(result) }
        : {}),
    };
  } catch (e) {
    return {
      error: formatQueryExecutionErrorForApi(e),
      sql,
    };
  }
}

function findMissingRequiredColumns(
  results: TestQueryResult,
  requiredColumns: Set<string>,
  caseSensitive: boolean,
): string | undefined {
  let present: string[];

  // For datasources where the result includes columns, use column metadata
  if (results.columns) {
    present = results.columns.map((c) => c.name);
    if (present.length === 0) {
      return "Unable to determine columns from query";
    }
  } else {
    // For other datasources, extract from first row (requires LIMIT 1+)
    if (results.results.length === 0) {
      return "No rows returned";
    }
    present = Object.keys(results.results[0]);
  }

  const missingColumns = [...requiredColumns].filter(
    (col) =>
      !present.some((name) => columnNamesMatch(name, col, caseSensitive)),
  );

  if (missingColumns.length > 0) {
    return `Missing required columns in response: ${missingColumns.join(", ")}`;
  }

  return undefined;
}

// Return any errors that result when running the query otherwise return undefined
export async function testQueryValidity(
  integration: SourceIntegrationInterface,
  query: ExposureQuery,
  testDays?: number,
): Promise<string | undefined> {
  // The Mixpanel integration does not support test queries
  if (!integration.getTestValidityQuery || !integration.runTestQuery) {
    return undefined;
  }

  // Dimensions aren't remappable, so they stay canonical
  const requiredColumns = new Set([
    getExposureQueryExperimentIdColumn(query),
    getExposureQueryVariationIdColumn(query),
    getExposureQueryTimestampColumn(query),
    ...query.userIdTypes.map((idType) =>
      getExposureQueryIdentifierColumn(query, idType),
    ),
    ...query.dimensions,
    ...(query.hasNameCol
      ? [
          getExposureQueryExperimentNameColumn(query),
          getExposureQueryVariationNameColumn(query),
        ]
      : []),
  ]);

  const sql = integration.getTestValidityQuery(
    query.query,
    testDays,
    undefined,
    getExposureQueryTimestampColumn(query),
  );
  try {
    const results = await integration.runTestQuery(
      sql,
      undefined,
      "exposureQueryValidation",
      null,
    );
    return findMissingRequiredColumns(
      results,
      requiredColumns,
      integration.columnNamesAreCaseSensitive,
    );
  } catch (e) {
    return e.message;
  }
}

export async function testDimensionQueryValidity(
  integration: SourceIntegrationInterface,
  dimension: Pick<DimensionInterface, "sql" | "userIdType" | "timing">,
  testDays?: number,
): Promise<string | undefined> {
  if (!integration.getTestValidityQuery || !integration.runTestQuery) {
    return undefined;
  }

  const requiredColumns = new Set(getDimensionRequiredColumns(dimension));

  const sql = integration.getTestValidityQuery(dimension.sql, testDays);
  try {
    const results = await integration.runTestQuery(
      sql,
      undefined,
      "dimensionValidation",
      null,
    );
    return findMissingRequiredColumns(
      results,
      requiredColumns,
      integration.columnNamesAreCaseSensitive,
    );
  } catch (e) {
    return e.message;
  }
}

export async function testFeatureUsageQueryValidity(
  integration: SourceIntegrationInterface,
  query: FeatureUsageQuery,
  testDays?: number,
): Promise<string | undefined> {
  if (!integration.getTestQuery || !integration.runTestQuery) {
    return undefined;
  }

  const requiredColumns = new Set(getFeatureUsageRequiredColumns(query));

  // Filters on both columns the way Diagnostics does, so a name the warehouse
  // can't read unquoted (a reserved word like "group") fails here on save.
  // No rows are read.
  const sql = integration.getTestQuery({
    query: query.query,
    testDays,
    limit: 0,
    timestampColumn: getFeatureUsageTimestampColumn(query),
    notNullColumn: getFeatureUsageFeatureKeyColumn(query),
  });
  try {
    const results = await integration.runTestQuery(
      sql,
      undefined,
      "featureUsageQueryValidation",
      null,
    );
    return findMissingRequiredColumns(
      results,
      requiredColumns,
      integration.columnNamesAreCaseSensitive,
    );
  } catch (e) {
    return e.message;
  }
}
