import type { SqlDialect } from "shared/types/sql";
import { defaultPercentileCapSelectClause } from "./clauses/percentile-cap-select-clause";
import { quoteJsonPath } from "./clauses/json-path";
import { trinoJsonArray } from "./clauses/json-array";
import { baseDialect } from "./base";

export const athenaDialect: SqlDialect = {
  ...baseDialect,
  concatStrings: (parts: string[]) => parts.join(" || "),
  formatDialect: "trino",
  // Athena runs on Trino, which can't parse `IS TRUE` / `IS FALSE` before 482.
  evalBoolean: (col: string, value: boolean) =>
    `${col} = ${value ? "true" : "false"}`,
  toTimestamp: (date: Date) =>
    `from_iso8601_timestamp('${date.toISOString()}')`,
  addTime: (
    col: string,
    unit: "hour" | "minute",
    sign: "+" | "-",
    amount: number,
  ) => `${col} ${sign} INTERVAL '${amount}' ${unit}`,
  formatDate: (col: string) => `substr(to_iso8601(${col}),1,10)`,
  formatDateTimeString: (col: string) => `to_iso8601(${col})`,
  dateDiff: (startCol: string, endCol: string) =>
    // On timestamps date_diff counts elapsed 24-hour periods, not calendar days
    `date_diff('day', ${athenaDialect.castToDate(startCol)}, ${athenaDialect.castToDate(endCol)})`,
  castToFloat: (col: string) => `CAST(${col} AS double)`,
  jsonExtract: (jsonCol: string, path: string, isNumeric: boolean) => {
    const raw = `json_extract_scalar(${jsonCol}, '${athenaDialect.escapeStringLiteral(quoteJsonPath(path, "bracket"))}')`;
    return isNumeric ? athenaDialect.castToFloat(raw) : raw;
  },
  jsonArray: trinoJsonArray,
  hasCountDistinctHLL: () => true,
  hllAggregate: (col: string) => `APPROX_SET(${col})`,
  hllReaggregate: (col: string) => `MERGE(${col})`,
  hllCardinality: (col: string) => `CARDINALITY(${col})`,
  // Trino/Athena array helpers — leverages the functional array operators
  // (`filter` + `array_sort` + `array_min`) and the native `min_by`.
  arrayAggSorted: (col: string) =>
    `array_sort(filter(array_agg(${col}), x -> x IS NOT NULL))`,
  argMinByTimestamp: (valueCol: string, tsCol: string) =>
    `min_by(${valueCol}, ${tsCol})`,
  arrayMinInRange: (col, lowerBound, upperBound) => {
    const preds: string[] = [];
    if (lowerBound) preds.push(`x >= ${lowerBound}`);
    if (upperBound) preds.push(`x <= ${upperBound}`);
    const predicate = preds.length ? preds.join(" AND ") : "true";
    return `array_min(filter(${col}, x -> ${predicate}))`;
  },
  addIntervalSeconds: (col: string, sign: "+" | "-", amount: number) =>
    `date_add('second', ${sign === "-" ? "-" : ""}${amount}, ${col})`,
  dateDiffMs: (startCol: string, endCol: string) =>
    `date_diff('millisecond', ${startCol}, ${endCol})`,
  percentileCapSelectClause: (values, metricTable, where = "") =>
    defaultPercentileCapSelectClause(athenaDialect, values, metricTable, where),

  // Amazon Athena — same unpivot pattern as Presto. UNNEST with parallel
  // arrays (rather than ARRAY[ROW(...)]) works on both Athena engine v2
  // (Presto 0.217) and v3 (Trino), where the row-expansion behavior of
  // UNNEST(ARRAY[ROW(...)]) AS t(a, b) is not consistent.
  unpivotLabeledPairs: (pairs) => {
    const namesArr = pairs.map((p) => `'${p.keyLiteral}'`).join(", ");
    const valsArr = pairs.map((p) => p.valueSql).join(", ");
    return {
      fromContinuation: `CROSS JOIN UNNEST(
        ARRAY[${namesArr}],
        ARRAY[${valsArr}]
      ) AS __col(column_name, value)`,
      keyExpr: "__col.column_name",
      valueExpr: "__col.value",
    };
  },
};
