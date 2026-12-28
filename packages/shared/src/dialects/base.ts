import { createLikeMatchFns } from "shared/sql";
import type { DataType } from "shared/types/integrations";
import type { DateTruncGranularity, SqlDialect } from "shared/types/sql";
import { defaultPercentileCapSelectClause } from "./clauses/percentile-cap-select-clause";

const baseEscapeStringLiteral = (value: string) => value.replace(/'/g, `''`);

export const baseDialect: Omit<SqlDialect, "unpivotLabeledPairs"> = {
  // Standard SQL quotes identifiers with double quotes. MySQL and BigQuery
  // override this with a backtick.
  identifierQuote: '"',
  bracketIdentifiers: false,
  eStrings: false,

  escapeStringLiteral: baseEscapeStringLiteral,

  ...createLikeMatchFns({
    escapeStringLiteral: baseEscapeStringLiteral,
    emitEscapeClause: true,
  }),

  jsonExtract: (jsonCol: string, path: string, isNumeric: boolean) => {
    const raw = `json_extract_scalar(${jsonCol}, '$.${path}')`;
    return isNumeric ? baseDialect.castToFloat(raw) : raw;
  },

  evalBoolean: (col: string, value: boolean) =>
    `${col} IS ${value ? "TRUE" : "FALSE"}`,

  dateTrunc: (col: string, granularity: DateTruncGranularity = "day") =>
    `date_trunc('${granularity}', ${col})`,

  dateDiff: (startCol: string, endCol: string) =>
    `datediff(day, ${startCol}, ${endCol})`,

  dateDiffMs: () => {
    throw new Error(
      "Millisecond date differences are not supported by this data source.",
    );
  },

  concatStrings: () => {
    throw new Error(
      "String concatenation is not supported by this data source.",
    );
  },

  addIntervalSeconds: () => {
    throw new Error(
      "Adding timestamp intervals is not supported by this data source.",
    );
  },

  percentileApprox: (column: string, percentile: number | string) =>
    `APPROX_PERCENTILE(${column}, ${percentile})`,

  toTimestamp: (date: Date) =>
    `'${date.toISOString().substr(0, 19).replace("T", " ")}'`,

  // Important: If overriding `castToFloat` in a dialect, you must also override
  // `jsonExtract` since it references this method
  castToFloat: (col: string) => col,

  castToString: (col: string) => `cast(${col} as varchar)`,

  lowerString: (col: string) => `LOWER(${col})`,

  castToDate: (col: string) => `CAST(${col} AS DATE)`,

  castToTimestamp: (col: string) => `CAST(${col} AS TIMESTAMP)`,

  castUserDateCol: (column: string) => column,

  arrayAggSorted: () => {
    throw new Error("Array aggregation is not supported by this data source.");
  },

  argMinByTimestamp: () => {
    throw new Error(
      "Finding a value at the minimum timestamp is not supported by this data source.",
    );
  },

  arrayMinInRange: () => {
    throw new Error(
      "Finding a minimum array value is not supported by this data source.",
    );
  },

  arrayConcatAgg: () => {
    throw new Error(
      "Merging arrays across rows is not supported by this data source.",
    );
  },

  leadNullable: (
    valueCol: string,
    partitionCols: string[],
    orderCols: string[],
  ) =>
    `LEAD(${valueCol}) OVER (PARTITION BY ${partitionCols.join(
      ", ",
    )} ORDER BY ${orderCols.join(", ")})`,

  getCurrentTimestamp: () => `CURRENT_TIMESTAMP`,

  ifElse: (condition: string, ifTrue: string, ifFalse: string) =>
    `(CASE WHEN ${condition} THEN ${ifTrue} ELSE ${ifFalse} END)`,

  getDataType: (dataType: DataType): string => {
    switch (dataType) {
      case "string":
        return "VARCHAR";
      case "integer":
        return "INTEGER";
      case "float":
        return "DOUBLE";
      case "boolean":
        return "BOOLEAN";
      case "date":
        return "DATE";
      case "timestamp":
        return "TIMESTAMP";
      case "datetime":
        // Base dialects don't cast event timestamps (castUserDateCol is
        // identity), so the event-timestamp type is just TIMESTAMP.
        return "TIMESTAMP";
      case "hll":
        return "VARBINARY";
      case "quantileSketch":
        return "VARBINARY";
      // Trino/Presto/Athena array syntax (base dialect is Trino-flavored).
      // Only used by the incremental funnel path; dialects with a different
      // array syntax (BigQuery/Snowflake) override this below.
      case "arrayTimestamp":
        return "ARRAY(TIMESTAMP)";
      default: {
        const _: never = dataType;
        throw new Error(`Unsupported data type: ${dataType}`);
      }
    }
  },

  addTime: (
    col: string,
    unit: "hour" | "minute",
    sign: "+" | "-",
    amount: number,
  ) => `${col} ${sign} INTERVAL '${amount} ${unit}s'`,

  formatDate: (col: string) => col,

  formatDateTimeString: (col: string) => baseDialect.castToString(col),

  // A truncated-but-plausible string here would silently re-load rows on every
  // incremental refresh, so only dialects with a verified format opt in.
  formatTimestampExact: () => "NULL",

  selectStarLimit: (
    from: string,
    limit: number,
    additionalClauses: string = "",
  ) => `SELECT * FROM ${from} ${additionalClauses} LIMIT ${limit}`,

  defaultSchema: "",

  formatDialect: "",

  percentileCapSelectClause: (values, metricTable, where = "") =>
    defaultPercentileCapSelectClause(baseDialect, values, metricTable, where),

  hasCountDistinctHLL: () => false,

  hllAggregate: () => {
    throw new Error(
      "COUNT DISTINCT is not supported for fact metrics in this data source.",
    );
  },

  hllReaggregate: () => {
    throw new Error(
      "COUNT DISTINCT is not supported for fact metrics in this data source.",
    );
  },

  hllCardinality: () => {
    throw new Error(
      "COUNT DISTINCT is not supported for fact metrics in this data source.",
    );
  },

  quantileSketchInit: () => {
    throw new Error("Quantile sketches are not supported by this data source.");
  },

  quantileSketchMergePartial: () => {
    throw new Error("Quantile sketches are not supported by this data source.");
  },

  quantileSketchExtractPoint: () => {
    throw new Error("Quantile sketches are not supported by this data source.");
  },

  quantileSketchExtractQuantiles: () => {
    throw new Error("Quantile sketches are not supported by this data source.");
  },

  quantileSketchRankApprox: () => {
    throw new Error(
      "Quantile sketch rank approximation is not implemented for this data source.",
    );
  },

  hasArrayQuantileGrid: () => false,

  quantileGridArrayLiteral: () => {
    throw new Error(
      "Quantile-grid array literals are not supported by this data source. " +
        "A dialect must implement quantileGridArrayLiteral to set hasArrayQuantileGrid().",
    );
  },

  stringLength: (column: string) => `LENGTH(${column})`,

  arrayElement: (arrayCol: string, index: number) =>
    `${arrayCol}[${index + 1}]`,
};
