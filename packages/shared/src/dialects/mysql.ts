import { createLikeMatchFns } from "shared/sql";
import type { DateTruncGranularity, SqlDialect } from "shared/types/sql";
import { baseDialect } from "./base";

const mysqlEscapeStringLiteral = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/'/g, "''");

export const mysqlDialect: SqlDialect = {
  ...baseDialect,
  identifierQuote: "`",
  formatDialect: "mysql",
  dateDiff: (startCol: string, endCol: string) =>
    `DATEDIFF(${endCol}, ${startCol})`,
  dateDiffMs: (startCol: string, endCol: string) =>
    `(TIMESTAMPDIFF(MICROSECOND, ${startCol}, ${endCol}) / 1000)`,
  addIntervalSeconds: (col: string, sign: "+" | "-", amount: number) =>
    `DATE_${sign === "+" ? "ADD" : "SUB"}(${col}, INTERVAL ${amount} SECOND)`,
  addTime: (
    col: string,
    unit: "hour" | "minute",
    sign: "+" | "-",
    amount: number,
  ) =>
    `DATE_${
      sign === "+" ? "ADD" : "SUB"
    }(${col}, INTERVAL ${amount} ${unit.toUpperCase()})`,
  dateTrunc: (col: string, granularity: DateTruncGranularity = "day") => {
    const formatMap: Record<DateTruncGranularity, string> = {
      hour: `DATE_FORMAT(${col}, '%Y-%m-%d %H:00:00')`,
      day: `DATE(${col})`,
      week: `DATE(DATE_SUB(${col}, INTERVAL WEEKDAY(${col}) DAY))`,
      month: `DATE_FORMAT(${col}, '%Y-%m-01')`,
      year: `DATE_FORMAT(${col}, '%Y-01-01')`,
    };
    return formatMap[granularity];
  },
  formatDate: (col: string) => `DATE_FORMAT(${col}, "%Y-%m-%d")`,
  formatDateTimeString: (col: string) =>
    `DATE_FORMAT(${col}, "%Y-%m-%d %H:%i:%S")`,
  castToString: (col: string) => `cast(${col} as char)`,
  castToFloat: (col: string) => `CAST(${col} AS DOUBLE)`,
  castToTimestamp: (col: string) => `CAST(${col} AS DATETIME)`,
  // MySQL's JSON_ARRAYAGG does not support ORDER BY or filtering out NULLs,
  // so it cannot satisfy the arrayAggSorted contract. Do not override the
  // base implementation until MySQL can produce the required array safely.
  // arrayAggSorted: (col: string) => `JSON_ARRAYAGG(${col})`,
  argMinByTimestamp: (valueCol: string, tsCol: string) =>
    `CAST(FROM_BASE64(SUBSTRING_INDEX(GROUP_CONCAT(IF(${tsCol} IS NULL, NULL, TO_BASE64(CAST(${valueCol} AS BINARY))) ORDER BY ${tsCol}), ',', 1)) AS CHAR)`,
  arrayMinInRange: (col, lowerBound, upperBound) => {
    const conditions: string[] = [];
    if (lowerBound) conditions.push(`t.value >= ${lowerBound}`);
    if (upperBound) conditions.push(`t.value <= ${upperBound}`);
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    return `(SELECT MIN(t.value) FROM JSON_TABLE(${col}, '$[*]' COLUMNS (value DATETIME(6) PATH '$')) AS t ${where})`;
  },
  percentileCapSelectClause: (
    values: {
      valueCol: string;
      outputCol: string;
      percentile: number;
      ignoreZeros: boolean;
      sourceIndex: number;
    }[],
    metricTable: string,
    where: string = "",
  ) => {
    if (values.length > 1) {
      throw new Error(
        "MySQL only supports one percentile capped metric at a time",
      );
    }

    // PERCENT_RANK ranks NULLs lowest, where the percentile functions of the
    // other dialects skip them.
    const condition = `${values[0].valueCol} IS NOT NULL${
      values[0].ignoreZeros ? ` AND ${values[0].valueCol} != 0` : ""
    }`;
    const whereClause = where
      ? `${where} AND ${condition}`
      : `WHERE ${condition}`;

    // MAX keeps this to one row, a NULL cap, when the filter leaves no values:
    // the statistics cross join the cap, so no row would drop all their rows.
    return `
    SELECT MAX(${values[0].outputCol}) AS ${values[0].outputCol}
    FROM (
      SELECT DISTINCT FIRST_VALUE(${values[0].valueCol}) OVER (
        ORDER BY CASE WHEN p <= ${values[0].percentile} THEN p END DESC
      ) AS ${values[0].outputCol}
      FROM (
        SELECT
          ${values[0].valueCol},
          PERCENT_RANK() OVER (ORDER BY ${values[0].valueCol}) p
        FROM ${metricTable}
        ${whereClause}
      ) t
    ) c`;
  },
  jsonExtract: (jsonCol: string, path: string, isNumeric: boolean) => {
    const raw = `JSON_EXTRACT(${jsonCol}, '$.${path}')`;
    // JSON_EXTRACT keeps a string's JSON quotes; unquote so values and filters see plain text
    return isNumeric ? mysqlDialect.castToFloat(raw) : `JSON_UNQUOTE(${raw})`;
  },
  // JSON_TABLE (MySQL 8.0 / MariaDB 10.6) exposes each element as a JSON
  // column named `itemAlias`; the table alias is only there to satisfy syntax
  jsonArray: {
    unnest: (jsonColumn, itemAlias) =>
      `CROSS JOIN JSON_TABLE(${jsonColumn}, '$[*]' COLUMNS (${itemAlias} JSON PATH '$')) AS ${itemAlias}_t`,
    fieldText: (itemAlias, field) =>
      `JSON_UNQUOTE(JSON_EXTRACT(${itemAlias}, '$.${field}'))`,
  },
  // MySQL 8.0.14+ LATERAL derived table; requires MySQL 8 for window functions in top-N ranking.
  unpivotLabeledPairs: (pairs) => {
    const first = `SELECT '${pairs[0].keyLiteral}' AS column_name, ${pairs[0].valueSql} AS value`;
    const rest = pairs
      .slice(1)
      .map((p) => `UNION ALL SELECT '${p.keyLiteral}', ${p.valueSql}`)
      .join(" ");
    return {
      fromContinuation: `CROSS JOIN LATERAL (
        ${first}
        ${pairs.length > 1 ? `\n${rest}` : ""}
      ) AS __col`,
      keyExpr: "__col.column_name",
      valueExpr: "__col.value",
    };
  },

  stringLength: (column: string) => `CHAR_LENGTH(${column})`,

  ...createLikeMatchFns({
    escapeStringLiteral: mysqlEscapeStringLiteral,
    emitEscapeClause: false,
  }),

  escapeStringLiteral: mysqlEscapeStringLiteral,

  arrayElement: (arrayCol: string, index: number) =>
    mysqlDialect.castToFloat(`JSON_EXTRACT(${arrayCol}, '$[${index}]')`),
};
