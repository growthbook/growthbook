import { createLikeMatchFns } from "shared/sql";
import type { DateTruncGranularity, SqlDialect } from "shared/types/sql";
import { defaultPercentileCapSelectClause } from "./clauses/percentile-cap-select-clause";
import { quoteJsonPath } from "./clauses/json-path";
import { baseDialect } from "./base";

export const mssqlDialect: SqlDialect = {
  ...baseDialect,
  bracketIdentifiers: true,
  formatDialect: "tsql",
  selectStarLimit: (
    from: string,
    limit: number,
    additionalClauses: string = "",
  ) => `SELECT TOP ${limit} * FROM ${from} ${additionalClauses}`,
  addTime: (
    col: string,
    unit: "hour" | "minute",
    sign: "+" | "-",
    amount: number,
  ) => `DATEADD(${unit}, ${sign === "-" ? "-" : ""}${amount}, ${col})`,
  dateTrunc: (col: string, granularity: DateTruncGranularity = "day") => {
    if (granularity === "day") {
      return `cast(${col} as DATE)`;
    }
    // `week` starts on Sunday by default; `iso_week` starts on Monday, like
    // the other dialects.
    return `DATETRUNC(${granularity === "week" ? "iso_week" : granularity}, ${col})`;
  },
  dateDiffMs: (startCol: string, endCol: string) =>
    `DATEDIFF_BIG(millisecond, ${startCol}, ${endCol})`,
  addIntervalSeconds: (col: string, sign: "+" | "-", amount: number) =>
    `DATEADD(second, ${sign === "-" ? "-" : ""}${amount}, ${col})`,
  castToFloat: (col: string) => `CAST(${col} as FLOAT)`,
  formatDate: (col: string) => `FORMAT(${col}, 'yyyy-MM-dd')`,
  castToString: (col: string) => `cast(${col} as varchar(256))`,
  castToFilterString: (col: string) => `cast(${col} as varchar(8000))`,
  formatDateTimeString: (col: string) => `CONVERT(VARCHAR(25), ${col}, 121)`,
  percentileApprox: (value: string, quantile: string | number) =>
    `APPROX_PERCENTILE_CONT(${quantile}) WITHIN GROUP (ORDER BY ${value})`,
  jsonExtract: (jsonCol: string, path: string, isNumeric: boolean) => {
    const raw = `JSON_VALUE(${jsonCol}, '${mssqlDialect.escapeStringLiteral(quoteJsonPath(path, "dot"))}')`;
    return isNumeric ? mssqlDialect.castToFloat(raw) : raw;
  },
  // OPENJSON without a WITH clause yields (key, value, type) rows; the
  // element's JSON text is in [value]
  jsonArray: {
    unnest: (jsonColumn, itemAlias) =>
      `CROSS APPLY OPENJSON(${jsonColumn}) AS ${itemAlias}`,
    fieldText: (itemAlias, field) =>
      `JSON_VALUE(${itemAlias}.[value], '$.${field}')`,
  },
  evalBoolean: (col: string, value: boolean) => `${col} = ${value ? "1" : "0"}`,
  percentileCapSelectClause: (values, metricTable, where = "") =>
    defaultPercentileCapSelectClause(mssqlDialect, values, metricTable, where),

  unpivotLabeledPairs: (pairs) => {
    const rows = pairs
      .map((p) => `('${p.keyLiteral}', ${p.valueSql})`)
      .join(", ");
    return {
      fromContinuation: `CROSS APPLY (VALUES
        ${rows}
      ) AS __col (column_name, value)`,
      keyExpr: "__col.column_name",
      valueExpr: "__col.value",
    };
  },

  stringLength: (column: string) => `LEN(${column})`,

  arrayElement: (arrayCol: string, index: number) =>
    mssqlDialect.castToFloat(`JSON_VALUE(${arrayCol}, '$[${index}]')`),

  ...createLikeMatchFns({
    escapeStringLiteral: baseDialect.escapeStringLiteral,
    escapeWildcards: (value: string) => value.replace(/([%_[])/g, "[$1]"),
    emitEscapeClause: false,
  }),
};
