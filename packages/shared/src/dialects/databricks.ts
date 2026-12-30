import { createLikeMatchFns } from "shared/sql";
import type { DataType } from "shared/types/integrations";
import type { SqlDialect } from "shared/types/sql";
import { defaultPercentileCapSelectClause } from "./clauses/percentile-cap-select-clause";
import {
  approxTopKCapacity,
  eligibleTopValueExpr,
} from "./clauses/approx-top-values";
import { JsonPathStep, parseJsonPath } from "./clauses/json-path";
import { baseDialect } from "./base";

const databricksEscapeStringLiteral = (value: string) =>
  value.replace(/(['\\])/g, "\\$1");

const isSafeDatabricksStep = (step: JsonPathStep) =>
  step.kind === "member"
    ? /^[A-Za-z_][A-Za-z0-9_]*$/.test(step.raw) ||
      (step.quote === "`" && /^[^`]*$/.test(step.name))
    : /^(\d+|\*|'[^'\\]*')$/.test(step.inner);

export const databricksDialect: SqlDialect = {
  ...baseDialect,
  concatStrings: (parts: string[]) => parts.join(" || "),
  identifierQuote: "`",
  rawStrings: true,
  formatDialect: "spark",
  toTimestamp: (date: Date) => `TIMESTAMP'${date.toISOString()}'`,
  addTime: (
    col: string,
    unit: "hour" | "minute",
    sign: "+" | "-",
    amount: number,
  ) => `timestampadd(${unit},${sign === "-" ? "-" : ""}${amount},${col})`,
  formatDate: (col: string) => `date_format(${col}, 'y-MM-dd')`,
  formatDateTimeString: (col: string) =>
    `date_format(${col}, 'y-MM-dd HH:mm:ss.SSS')`,
  castToString: (col: string) => `cast(${col} as string)`,
  castToFloat: (col: string) => `cast(${col} as double)`,
  ...createLikeMatchFns({
    escapeStringLiteral: databricksEscapeStringLiteral,
    emitEscapeClause: false,
  }),
  escapeStringLiteral: databricksEscapeStringLiteral,
  hasCountDistinctHLL: () => true,
  hllAggregate: (col: string) =>
    `HLL_SKETCH_AGG(${databricksDialect.castToString(col)})`,
  hllReaggregate: (col: string) => `HLL_UNION_AGG(${col})`,
  hllCardinality: (col: string) => `HLL_SKETCH_ESTIMATE(${col})`,
  // Databricks parses colon paths as SQL, while get_json_object takes a literal.
  jsonExtract: (jsonCol: string, path: string, isNumeric: boolean) => {
    const steps = parseJsonPath(path);
    const jsonPath =
      steps && path.startsWith("[")
        ? `$${steps
            .map(({ raw }) => (raw.includes("'") ? `["${raw}"]` : `['${raw}']`))
            .join("")}`
        : `$.${path}`;
    const raw = steps?.every(isSafeDatabricksStep)
      ? `${jsonCol}:${path}`
      : `get_json_object(${jsonCol}, '${databricksEscapeStringLiteral(jsonPath)}')`;
    return isNumeric ? databricksDialect.castToFloat(raw) : raw;
  },
  // from_json with an array<string> schema keeps each element as its raw
  // JSON text, which the `:` path operator then reads
  jsonArray: {
    unnest: (jsonColumn, itemAlias) =>
      `LATERAL VIEW explode(from_json(CAST(${jsonColumn} AS STRING), 'array<string>')) ${itemAlias}_t AS ${itemAlias}`,
    fieldText: (itemAlias, field) => `${itemAlias}:${field}`,
  },
  // Spark SQL (Databricks) — `collect_list` skips NULLs by default; we
  // then sort the resulting array ascending. `min_by` is native.
  arrayAggSorted: (col: string) => `array_sort(collect_list(${col}))`,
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
    `timestampadd(SECOND, ${sign === "-" ? "-" : ""}${amount}, ${col})`,
  dateDiff: (startCol: string, endCol: string) =>
    // On timestamps datediff(day, ...) counts elapsed 24-hour periods, not calendar days
    `datediff(day, ${databricksDialect.castToDate(startCol)}, ${databricksDialect.castToDate(endCol)})`,
  dateDiffMs: (startCol: string, endCol: string) =>
    `(unix_millis(${endCol}) - unix_millis(${startCol}))`,
  getDataType: (dataType: DataType): string => {
    switch (dataType) {
      case "string":
        return "STRING";
      case "integer":
        return "INT";
      case "float":
        return "DOUBLE";
      case "boolean":
        return "BOOLEAN";
      case "date":
        return "DATE";
      case "timestamp":
        return "TIMESTAMP";
      case "datetime":
        // Databricks isn't an incremental target today; defined for
        // exhaustiveness. Identity castUserDateCol → TIMESTAMP.
        return "TIMESTAMP";
      case "hll":
        return "BINARY";
      case "quantileSketch":
        return "BINARY";
      // Spark array type. Databricks isn't an incremental target today, so this
      // is defined for exhaustiveness/forward-compat rather than active use.
      case "arrayTimestamp":
        return "ARRAY<TIMESTAMP>";
      default: {
        const _: never = dataType;
        throw new Error(`Unsupported data type: ${dataType}`);
      }
    }
  },
  percentileCapSelectClause: (values, metricTable, where = "") =>
    defaultPercentileCapSelectClause(
      databricksDialect,
      values,
      metricTable,
      where,
    ),

  // Qualify the STACK outputs with the __col table alias so they don't become
  // ambiguous if the fact table also projects a column named `column_name` or
  // `value` (the latter is common for metric/event value columns).
  unpivotLabeledPairs: (pairs) => {
    const stackPairs = pairs
      .map((p) => `'${p.keyLiteral}', ${p.valueSql}`)
      .join(", ");
    return {
      fromContinuation: `LATERAL VIEW STACK(${pairs.length},
        ${stackPairs}
      ) __col AS column_name, value`,
      keyExpr: "__col.column_name",
      valueExpr: "__col.value",
    };
  },

  arrayElement: (arrayCol: string, index: number) => `${arrayCol}[${index}]`,

  // approx_top_k(expr, k, maxItemsTracked) returns ARRAY<STRUCT<item, count>>
  // per column; explode the array of per-column named_structs, then inline each
  // column's items.
  approxTopValuesCTEBody: ({
    pairs,
    fromTable,
    whereClause,
    limit,
    maxValueLength,
  }) => {
    const maxItemsTracked = approxTopKCapacity(limit);
    const structs = pairs
      .map(
        (p) =>
          `named_struct('column_name', '${p.keyLiteral}', 'items', approx_top_k(${eligibleTopValueExpr(
            databricksDialect,
            p.valueSql,
            maxValueLength,
          )}, ${limit}, ${maxItemsTracked}))`,
      )
      .join(",\n      ");
    return `
  SELECT __col.column_name AS column_name, __item.item AS value, __item.cnt AS count
  FROM (
    SELECT array(
      ${structs}
    ) AS cols
    FROM ${fromTable}
    WHERE ${whereClause}
  ) __agg
  LATERAL VIEW explode(__agg.cols) __t AS __col
  LATERAL VIEW inline(__col.items) __item AS item, cnt
  WHERE __item.item IS NOT NULL`;
  },
};
