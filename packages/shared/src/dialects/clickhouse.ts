import { createLikeMatchFns } from "shared/sql";
import type { DateTruncGranularity, SqlDialect } from "shared/types/sql";
import { defaultPercentileCapSelectClause } from "./clauses/percentile-cap-select-clause";
import { eligibleTopValueExpr } from "./clauses/approx-top-values";
import { baseDialect } from "./base";

const clickHouseEscapeStringLiteral = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/'/g, "''");

const SAFE_CH_IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

// Quote a native-JSON subcolumn key. The key is a single top-level JSON field
// (may contain spaces/dots/etc.), so backtick-quote it as one identifier when
// it isn't a safe bare identifier — `attributes.company id` is invalid SQL,
// `attributes.\`company id\`` is correct.
// Native JSON stores a literal `a.b` key and nested `a` → `b` as one path.
const quoteClickHouseJsonPath = (path: string): string =>
  SAFE_CH_IDENTIFIER.test(path) ? path : `\`${path.replace(/`/g, "``")}\``;

// A dotted path reads the literal key when present, else the nested keys
const clickHouseStringJsonExtract = (
  fn: "JSONExtractString" | "JSONExtractFloat",
  jsonCol: string,
  path: string,
): string => {
  const literalKey = `'${clickHouseEscapeStringLiteral(path)}'`;
  const literal = `${fn}(${jsonCol}, ${literalKey})`;
  if (!path.includes(".")) return literal;
  const nestedKeys = path
    .split(".")
    .map((key) => `'${clickHouseEscapeStringLiteral(key)}'`)
    .join(", ");
  return `if(JSONHas(${jsonCol}, ${literalKey}), ${literal}, ${fn}(${jsonCol}, ${nestedKeys}))`;
};

export const clickHouseDialect: SqlDialect = {
  ...baseDialect,
  lineComments: ["# ", "#!"],
  escapedIdentifierQuotes: ["`", '"'],
  concatStrings: (parts: string[]) => parts.join(" || "),
  formatDialect: "clickhouse",
  escapeStringLiteral: clickHouseEscapeStringLiteral,
  ...createLikeMatchFns({
    escapeStringLiteral: clickHouseEscapeStringLiteral,
    emitEscapeClause: false,
  }),
  toTimestamp: (date: Date) =>
    `toDateTime('${date
      .toISOString()
      .substr(0, 19)
      .replace("T", " ")}', 'UTC')`,
  getCurrentTimestamp: () => `now()`,
  addTime: (
    col: string,
    unit: "hour" | "minute",
    sign: "+" | "-",
    amount: number,
  ) => `date${sign === "+" ? "Add" : "Sub"}(${unit}, ${amount}, ${col})`,
  dateTrunc: (col: string, granularity: DateTruncGranularity = "day") =>
    `dateTrunc('${granularity}', ${col})`,
  dateDiff: (startCol: string, endCol: string) =>
    `dateDiff('day', ${startCol}, ${endCol})`,
  dateDiffMs: (startCol: string, endCol: string) =>
    `dateDiff('millisecond', ${startCol}, ${endCol})`,
  addIntervalSeconds: (col: string, sign: "+" | "-", amount: number) =>
    `date${sign === "+" ? "Add" : "Sub"}(second, ${amount}, ${col})`,
  formatDate: (col: string) => `formatDateTime(${col}, '%F')`,
  formatDateTimeString: (col: string) =>
    `formatDateTime(${col}, '%Y-%m-%d %H:%i:%S.%f')`,
  ifElse: (condition: string, ifTrue: string, ifFalse: string) =>
    `if(${condition}, ${ifTrue}, ${ifFalse})`,
  castToDate: (col: string) => {
    const columnType = col === "NULL" ? "Nullable(DATE)" : "DATE";
    return `CAST(${col} AS ${columnType})`;
  },
  castToTimestamp: (col: string) => {
    // CH demands `Nullable(...)` to hold NULL; `DateTime` alone rejects it.
    const colType = col === "NULL" ? "Nullable(DateTime)" : "DateTime";
    return `CAST(${col} AS ${colType})`;
  },

  // ClickHouse uses functional array operators (no `unnest`-style relational
  // expansion). These match the funnel SQL's array-based step resolution.
  arrayAggSorted: (col: string) =>
    // groupArrayIf skips NULLs entirely; we then sort ascending.
    `arraySort(groupArrayIf(${col}, isNotNull(${col})))`,

  argMinByTimestamp: (valueCol: string, tsCol: string) =>
    `argMinIf(${valueCol}, ${tsCol}, isNotNull(${tsCol}))`,

  arrayMinInRange: (col, lowerBound, upperBound) => {
    const preds: string[] = [];
    if (lowerBound) preds.push(`x >= ${lowerBound}`);
    if (upperBound) preds.push(`x <= ${upperBound}`);
    const predicate = preds.length ? preds.join(" AND ") : "1";
    // `arrayMin([])` returned 0/epoch in older CH versions, which would
    // pollute downstream DateTime math; guard with a length check so the
    // result is properly NULL when no element falls in the window.
    const filtered = `arrayFilter(x -> ${predicate}, ${col})`;
    return `if(length(${filtered}) > 0, arrayMin(${filtered}), NULL)`;
  },
  castToString: (col: string) => `toString(${col})`,
  lowerString: (col: string) => `lowerUTF8(${col})`,
  castToFloat: (col: string) => `toFloat64(${col})`,
  hasCountDistinctHLL: () => true,
  hllAggregate: (col: string) => `uniqState(${col})`,
  hllReaggregate: (col: string) => `uniqMergeState(${col})`,
  hllCardinality: (col: string) => `finalizeAggregation(${col})`,
  percentileApprox: (value: string, quantile: string | number) =>
    `quantile(${quantile})(${value})`,
  jsonExtract: (jsonCol: string, path: string, isNumeric: boolean) => {
    if (isNumeric) {
      // ::Nullable(String) + toFloat64OrNull so a native-JSON path with
      // mixed/off-type values (e.g. an attribute retyped string<->number) yields
      // NULL instead of throwing at query time. toFloat64 alone errors on any
      // non-numeric value, and a plain ::String cast throws on a missing path
      // (can't cast NULL to non-Nullable String) — Nullable(String) keeps NULL.
      return `
if(
  toTypeName(${jsonCol}) = 'JSON',
  toFloat64OrNull(${jsonCol}.${quoteClickHouseJsonPath(path)}::Nullable(String)),
  ${clickHouseStringJsonExtract("JSONExtractFloat", jsonCol, path)}
)
      `;
    }
    // ::Nullable(String) (not .:String): coerce bool/date/array/number values to
    // their string form instead of NULLing them out, while keeping NULL for missing
    // paths (.:String only surfaces String-typed values; IS NULL stays correct).
    return `
if(
  toTypeName(${jsonCol}) = 'JSON',
  ${jsonCol}.${quoteClickHouseJsonPath(path)}::Nullable(String),
  ${clickHouseStringJsonExtract("JSONExtractString", jsonCol, path)}
)
      `;
  },
  // toString so a native JSON column is unnested via its text form like a
  // String column; JSON_VALUE returns scalars (incl. bools) unquoted
  jsonArray: {
    unnest: (jsonColumn, itemAlias) =>
      `ARRAY JOIN JSONExtractArrayRaw(toString(${jsonColumn})) AS ${itemAlias}`,
    fieldText: (itemAlias, field) => `JSON_VALUE(${itemAlias}, '$.${field}')`,
  },
  evalBoolean: (col: string, value: boolean) =>
    `${col} = ${value ? "true" : "false"}`,
  percentileCapSelectClause: (values, metricTable, where = "") =>
    defaultPercentileCapSelectClause(
      clickHouseDialect,
      values,
      metricTable,
      where,
    ),
  // Use binding names distinct from the outer SELECT aliases (column_name,
  // value) to avoid ClickHouse's "Duplicate alias in ARRAY JOIN" error.
  unpivotLabeledPairs: (pairs) => {
    const namesArr = pairs.map((p) => `'${p.keyLiteral}'`).join(", ");
    const valsArr = pairs.map((p) => p.valueSql).join(", ");
    return {
      fromContinuation: `ARRAY JOIN
        [${namesArr}] AS __col_name,
        [${valsArr}] AS __col_value`,
      keyExpr: "__col_name",
      valueExpr: "__col_value",
    };
  },

  // ClickHouse's LENGTH returns bytes (not characters); that's stricter
  // than JS .length but fine for the document-size guard.
  stringLength: (column: string) => `length(${column})`,

  // Plain LEAD over a non-Nullable column (e.g. DateTime) returns the type
  // default (epoch) past the end of the partition, not NULL. Wrap the value in
  // toNullable and use leadInFrame with an explicit full-partition frame so the
  // last row is genuinely NULL — matching standard LEAD on other engines.
  leadNullable: (
    valueCol: string,
    partitionCols: string[],
    orderCols: string[],
  ) =>
    `leadInFrame(toNullable(${valueCol})) OVER (PARTITION BY ${partitionCols.join(
      ", ",
    )} ORDER BY ${orderCols.join(
      ", ",
    )} ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)`,

  // topK(k, 3, 'counts')(expr) returns the k most frequent values as
  // (value, approximate count, error) tuples, in descending-count order.
  // The 'counts' argument needs ClickHouse 24.3+; 3 is topK's default
  // load_factor.
  //
  // One aggregation row holds an array of (column_name, topK-array) tuples;
  // aggregation and ARRAY JOIN live in separate query levels so the aggregate
  // runs once before unnesting. topK skips NULLs.
  approxTopValuesCTEBody: ({
    pairs,
    fromTable,
    whereClause,
    limit,
    maxValueLength,
  }) => {
    const tuples = pairs
      .map(
        (p) =>
          `('${p.keyLiteral}', topK(${limit}, 3, 'counts')(${eligibleTopValueExpr(
            clickHouseDialect,
            p.valueSql,
            maxValueLength,
          )}))`,
      )
      .join(",\n        ");
    return `
  SELECT
    column_name,
    tupleElement(__item, 1) AS value,
    toInt64(tupleElement(__item, 2)) AS count
  FROM (
    SELECT
      tupleElement(__col, 1) AS column_name,
      tupleElement(__col, 2) AS __values
    FROM (
      SELECT [
        ${tuples}
      ] AS __cols
      FROM ${fromTable}
      WHERE ${whereClause}
    )
    ARRAY JOIN __cols AS __col
  )
  ARRAY JOIN __values AS __item
  WHERE value IS NOT NULL`;
  },
};
