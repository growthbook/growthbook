import { format } from "shared/sql";
import {
  getActiveFeatureUsageQuery,
  getFeatureUsageColumnType,
  getFeatureUsageFeatureKeyColumn,
  getFeatureUsageReturnedColumn,
  getFeatureUsageTimestampColumn,
} from "shared/util";
import type { DataSourceInterface } from "shared/types/datasource";
import type { SqlDialect } from "shared/types/sql";
import { compileSqlTemplate } from "back-end/src/util/sql";
import { getEnvironmentFilterSql } from "./feature-eval-diagnostics-query";

/** The value shown for every evaluation when the query has no value column. */
export const FEATURE_USAGE_ALL_VALUES = "All evaluations";

/** Values past this many are counted together, with `is_other` set. */
export const FEATURE_USAGE_MAX_VALUES = 19;

export type FeatureUsageGraphQueryParams = {
  feature: string;
  environments: string[];
  start: Date;
  end: Date;
  bucket: "hour" | "day";
};

type CountsSource = {
  /** SQL for the rows to count, used as a CTE */
  sql: string;
  timestampColumn: string;
  featureKeyColumn: string;
  /** A column or SQL expression, already a string; null when there's none */
  valueExpr: string | null;
  environmentColumn: string;
  environments: string[];
};

/**
 * Counts evaluations by bucket and value, keeping the most common values and
 * counting the rest as one `is_other` row per bucket. Follows Product
 * Analytics' date filter, `dateTrunc` buckets and top-values CTE.
 */
function getCountsSql(
  dialect: SqlDialect,
  source: CountsSource,
  params: FeatureUsageGraphQueryParams,
): string {
  const t = dialect.dateTrunc(source.timestampColumn, params.bucket);
  const filtered = `__filtered AS (
      SELECT
        ${t} AS t,
        ${
          // Typed, since Redshift can't group by an untyped literal from a CTE
          source.valueExpr ??
          dialect.castToString(`'${FEATURE_USAGE_ALL_VALUES}'`)
        } AS v
      FROM __source
      WHERE ${source.featureKeyColumn} = '${dialect.escapeStringLiteral(params.feature)}'
        AND ${source.timestampColumn} >= ${dialect.toTimestamp(params.start)}
        AND ${source.timestampColumn} <= ${dialect.toTimestamp(params.end)}${getEnvironmentFilterSql(dialect, source.environmentColumn, source.environments)}
    )`;

  if (!source.valueExpr) {
    return `WITH __source AS (
        ${source.sql}
      ),
      ${filtered}
      SELECT t, v AS value, 0 AS is_other, COUNT(*) AS evaluations
      FROM __filtered
      GROUP BY t, v`;
  }

  // Named `v` until the end: ClickHouse would read `value` inside the CASE
  // as the output alias instead of the column. The CASEs are in their own CTE
  // because SQL Server can't group by an expression with a subquery.
  const isTop = `v IN (SELECT v FROM __topValues)`;
  return `WITH __source AS (
      ${source.sql}
    ),
    ${filtered},
    __valueTotals AS (
      SELECT v, COUNT(*) AS evaluations
      FROM __filtered
      GROUP BY v
    ),
    __topValues AS (
      ${dialect.selectStarLimit("__valueTotals", FEATURE_USAGE_MAX_VALUES, "ORDER BY evaluations DESC")}
    ),
    __bucketed AS (
      SELECT
        t,
        CASE WHEN ${isTop} THEN v ELSE NULL END AS value,
        -- NULL never matches IN, so it's kept as its own value
        CASE WHEN v IS NULL OR ${isTop} THEN 0 ELSE 1 END AS is_other
      FROM __filtered
    )
    SELECT t, value, is_other, COUNT(*) AS evaluations
    FROM __bucketed
    GROUP BY t, value, is_other`;
}

/** Evaluations of one Feature Flag, counted by value per hour or day. */
export function getFeatureUsageGraphQuery(
  dialect: SqlDialect,
  datasource: DataSourceInterface,
  params: FeatureUsageGraphQueryParams,
): string {
  const featureUsageQuery = getActiveFeatureUsageQuery(
    datasource.settings?.queries?.featureUsage,
  );
  if (!featureUsageQuery) {
    throw new Error("This Data Source has no feature usage query.");
  }
  const rawValueColumn = getFeatureUsageReturnedColumn(
    featureUsageQuery,
    "value",
    dialect,
  );
  const environmentColumn = getFeatureUsageReturnedColumn(
    featureUsageQuery,
    "environment",
    dialect,
  );
  const valueType = rawValueColumn
    ? // Looked up by the stored name, before any quoting
      getFeatureUsageColumnType(
        featureUsageQuery,
        getFeatureUsageReturnedColumn(featureUsageQuery, "value") ?? "",
      )
    : undefined;
  const valueExpr = !rawValueColumn
    ? null
    : valueType === "json" && dialect.jsonToString
      ? dialect.jsonToString(rawValueColumn)
      : valueType && valueType !== "string" && valueType !== "boolean"
        ? dialect.castToString(rawValueColumn)
        : rawValueColumn;

  return format(
    `-- Feature Usage Graph Query
    ${getCountsSql(
      dialect,
      {
        sql: compileSqlTemplate(
          featureUsageQuery.query,
          { startDate: params.start },
          dialect,
        ),
        // Mapped names are checked on save to need no quoting
        timestampColumn: getFeatureUsageTimestampColumn(featureUsageQuery),
        featureKeyColumn: getFeatureUsageFeatureKeyColumn(featureUsageQuery),
        valueExpr,
        environmentColumn: environmentColumn ?? "environment",
        environments: environmentColumn ? params.environments : [],
      },
      params,
    )}`,
    dialect.formatDialect,
  );
}

/** The same counts from the Managed Warehouse's own feature_usage table. */
export function getManagedWarehouseFeatureUsageGraphQuery(
  dialect: SqlDialect,
  params: FeatureUsageGraphQueryParams,
): string {
  return getCountsSql(
    dialect,
    {
      sql: "SELECT * FROM feature_usage",
      timestampColumn: "timestamp",
      featureKeyColumn: "feature",
      valueExpr: "value",
      environmentColumn: "environment",
      environments: params.environments,
    },
    params,
  );
}
