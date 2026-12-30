import type { SqlDialect } from "shared/types/sql";
import { defaultPercentileCapSelectClause } from "./clauses/percentile-cap-select-clause";
import {
  approxTopKCapacity,
  eligibleTopValueExpr,
} from "./clauses/approx-top-values";
import { quoteJsonPath } from "./clauses/json-path";
import { trinoJsonArray } from "./clauses/json-array";
import { baseDialect } from "./base";

export const prestoDialect: SqlDialect = {
  ...baseDialect,
  concatStrings: (parts: string[]) => parts.join(" || "),
  formatDialect: "trino",
  // PrestoDB and Trino < 482 can't parse `IS TRUE` / `IS FALSE`.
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
  // Casting preserves the precision of TIMESTAMP(p); date_format truncates it.
  formatTimestampExact: (col: string) => prestoDialect.castToString(col),
  // A typed literal takes its precision from the string, so a timestamp(6)
  // watermark compares exactly with a timestamp(6) column. `CAST(... AS
  // TIMESTAMP)` is timestamp(3) on Trino and rounds the value first. A bare
  // string is a type error against a timestamp on Trino/Presto.
  exactTimestampLiteral: (quoted: string) => `TIMESTAMP ${quoted}`,
  dateDiff: (startCol: string, endCol: string) =>
    // On timestamps date_diff counts elapsed 24-hour periods, not calendar days
    `date_diff('day', ${prestoDialect.castToDate(startCol)}, ${prestoDialect.castToDate(endCol)})`,
  castToFloat: (col: string) => `CAST(${col} AS DOUBLE)`,
  jsonExtract: (jsonCol: string, path: string, isNumeric: boolean) => {
    const raw = `json_extract_scalar(${jsonCol}, '${prestoDialect.escapeStringLiteral(quoteJsonPath(path, "bracket"))}')`;
    return isNumeric ? prestoDialect.castToFloat(raw) : raw;
  },
  jsonArray: trinoJsonArray,
  hasCountDistinctHLL: () => true,
  hllAggregate: (col: string) => `APPROX_SET(${col})`,
  hllReaggregate: (col: string) => `MERGE(CAST(${col} AS HyperLogLog))`,
  hllCardinality: (col: string) => `CARDINALITY(${col})`,
  // Same Presto/Trino engine as Athena — array helpers use the functional
  // operators and the native `min_by` aggregate.
  arrayAggSorted: (col: string) =>
    `array_sort(filter(array_agg(${col}), x -> x IS NOT NULL))`,
  // Collect each row's array into an array-of-arrays (array_agg) then flatten
  // → the group's concatenated array. Incremental funnel read-step merge.
  arrayConcatAgg: (col: string) => `flatten(array_agg(${col}))`,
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
    defaultPercentileCapSelectClause(prestoDialect, values, metricTable, where),

  // UNNEST with parallel arrays (rather than ARRAY[ROW(...)]) works on both
  // older Presto and newer Trino, where the row-expansion behavior of
  // UNNEST(ARRAY[ROW(...)]) AS t(a, b) is not consistent across versions.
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

  approxTopValuesCTEBody: ({
    pairs,
    fromTable,
    whereClause,
    limit,
    maxValueLength,
  }) => {
    const capacity = approxTopKCapacity(limit);
    const names = pairs.map((p) => `'${p.keyLiteral}'`).join(", ");
    const maps = pairs
      .map(
        (p) =>
          `approx_most_frequent(${limit}, ${eligibleTopValueExpr(
            prestoDialect,
            p.valueSql,
            maxValueLength,
          )}, ${capacity})`,
      )
      .join(",\n        ");

    return `
    SELECT __col.column_name AS column_name, __item.value AS value, __item.count AS count
    FROM (
      SELECT
        ARRAY[${names}] AS col_names,
        ARRAY[
          ${maps}
        ] AS col_maps
      FROM ${fromTable}
      WHERE ${whereClause}
    ) __agg
    CROSS JOIN UNNEST(__agg.col_names, __agg.col_maps) AS __col (column_name, items)
    CROSS JOIN UNNEST(__col.items) AS __item (value, count)
    WHERE __item.value IS NOT NULL`;
  },
};
