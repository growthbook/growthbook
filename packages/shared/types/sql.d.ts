import type { SqlLanguage } from "sql-formatter";
import type { DataType, FactMetricPercentileData } from "./integrations";

export type StringMatchOperator =
  | "starts_with"
  | "ends_with"
  | "contains"
  | "not_contains"
  | "matches_pattern"
  | "not_matches_pattern";

export type StringMatchFn = (
  columnExpr: string,
  operator: StringMatchOperator,
  value: string,
) => string;

/**
 * Matches `columnExpr` against a wildcard pattern (`*` any run, `?` one char).
 */
export type GlobMatchFn = (columnExpr: string, glob: string) => string;

/** One labeled column expanded per base row by {@link SqlDialect.unpivotLabeledPairs}. */
export type UnpivotLabeledPair = {
  /** Logical name (unescaped); dialect may quote as a SQL string literal. */
  keyLiteral: string;
  /** SQL expression evaluated per base row (e.g. cast of a column). */
  valueSql: string;
};

/** Join SQL and output expressions for static labeled-pair unpivot (engine-specific syntax). */
export type UnpivotLabeledPairsResult = {
  /** Placed after `FROM __factTable` (includes leading newline/CROSS JOIN/comma as needed). */
  fromContinuation: string;
  keyExpr: string;
  valueExpr: string;
};

export type ApproxTopValuesParams = {
  /** One entry per string column: logical name + the value SQL expression (cast to string). */
  pairs: UnpivotLabeledPair[];
  /** CTE/table the aggregate scans (e.g. `__factTable`). */
  fromTable: string;
  /** Boolean predicate for the WHERE clause, without the `WHERE` keyword (e.g. `timestamp >= '...'`). */
  whereClause: string;
  /** Number of top values to return per column (k). */
  limit: number;
  /** Drop values longer than this many characters before counting. */
  maxValueLength?: number;
};

export type TemplateVariables = {
  eventName?: string;
  valueColumn?: string;
};

export type PhaseSQLVar = {
  index?: string;
};

export type SQLVars = {
  startDate: Date;
  endDate?: Date;
  experimentId?: string;
  phase?: PhaseSQLVar;
  customFields?: Record<string, unknown>;
  templateVariables?: TemplateVariables;
};

// SQL formatter dialect type - uses sql-formatter's SqlLanguage, plus "" for no formatting
export type FormatDialect = SqlLanguage | "";

export type DateTruncGranularity = "hour" | "day" | "week" | "month" | "year";

// The character a dialect uses to quote identifiers (column/table names).
// Standard SQL (Postgres, Snowflake, Redshift, Athena, Databricks, ...) uses
// double quotes; MySQL and BigQuery use backticks. This determines whether a
// quoted span in a virtual-column expression is a quoted identifier (which can
// reference another column) or a string literal (which must be left alone).
export type SqlIdentifierQuote = '"' | "`";

// How the warehouse folds unquoted identifiers. Quoted identifiers must use
// this case to match columns the user wrote without quotes (Snowflake: UPPER).
export type UnquotedIdentifierFold = "upper" | "lower";

// How a dialect quotes text in user-written SQL, for scanners that must skip
// strings and quoted identifiers. Build it with `getSqlStringRules(dialect)`.
export interface SqlStringRules {
  // `\'` escapes a quote inside a string (BigQuery, MySQL, ...). Otherwise `\`
  // is a literal character (Postgres, ...).
  backslashEscapes: boolean;
  // `[name]` quotes an identifier (SQL Server).
  bracketIdentifiers: boolean;
  // `\'` escapes a quote inside an `E'...'` string even though `\` is literal
  // in a plain one (Postgres, Vertica).
  eStrings: boolean;
  // What opens a line comment besides `--`: `#` (MySQL, BigQuery), `# ` and
  // `#!` (ClickHouse) or `//` (Snowflake).
  lineComments?: readonly string[];
  // `--` opens a comment only before whitespace, so `1--1` is arithmetic (MySQL).
  dashCommentNeedsSpace?: boolean;
  // Quotes whose identifiers take backslash escapes like a string: `` ` `` and
  // `"` (ClickHouse), `` ` `` (BigQuery).
  escapedIdentifierQuotes?: readonly string[];
  // `'''...'''` and `"""..."""` strings, which end only at the next three
  // quotes. There a doubled quote escapes nothing: `''` is an empty string
  // (BigQuery).
  tripleQuotedStrings?: boolean;
  // `r'...'` and `r"..."` strings, where `\` is a literal character and the
  // next quote ends the string (Databricks). Not BigQuery's raw strings: a
  // `\'` there doesn't end one.
  rawStrings?: boolean;
  // `$$...$$` strings, which take no escapes (Snowflake).
  dollarQuotedStrings?: boolean;
  // `"` quotes an identifier, not a string, so `\` inside it is a literal
  // character even where it escapes in a string (Snowflake, Redshift).
  doubleQuoteIdentifiers?: boolean;
}

export interface SqlDialect {
  identifierQuote: SqlIdentifierQuote;
  // Whether user-written SQL can quote identifiers with [brackets] (SQL
  // Server). Read when parsing user SQL, never used to generate it.
  bracketIdentifiers: boolean;
  // Whether user-written SQL can use `E'...'` strings, which take backslash
  // escapes (Postgres, Vertica). Read when parsing user SQL.
  eStrings: boolean;
  // How user-written SQL can write a line comment besides `--`, and whether
  // `--` needs whitespace after it. Read when parsing user SQL.
  lineComments?: readonly string[];
  dashCommentNeedsSpace?: boolean;
  escapedIdentifierQuotes?: readonly string[];
  tripleQuotedStrings?: boolean;
  rawStrings?: boolean;
  dollarQuotedStrings?: boolean;
  unquotedIdentifierFold?: UnquotedIdentifierFold;
  escapeStringLiteral: (s: string) => string;
  stringMatch: StringMatchFn;
  globMatch: GlobMatchFn;
  jsonExtract: (jsonCol: string, path: string, isNumeric: boolean) => string;
  // JSON-array support required for interleaving exposures; absence
  // means the warehouse does not support interleaving analysis yet.
  jsonArray?: {
    // Clause appended after a FROM-item that unnests its `jsonColumn` (one
    // row per element). The column comes from a user-authored exposure query,
    // so implementations must accept JSON text or the warehouse's native JSON
    // type without knowing which. `itemAlias` is only meaningful to
    // `fieldText`; it may be a column, a table alias, or a lateral alias
    // depending on the engine.
    unnest: (jsonColumn: string, itemAlias: string) => string;
    // Text value of `field` on an element exposed by `unnest`; booleans must
    // render as 'true'/'false'. Usable in SELECT, WHERE, and GROUP BY.
    fieldText: (itemAlias: string, field: string) => string;
  };
  evalBoolean: (col: string, value: boolean) => string;
  // Start of the bucket `column` falls in. Weeks start on Monday in every
  // dialect, so date buckets line up across warehouses.
  dateTrunc: (
    column: string,
    granularity: "hour" | "day" | "week" | "month" | "year",
  ) => string;
  dateDiff: (startCol: string, endCol: string) => string;
  /**
   * Millisecond difference `endCol - startCol`. Used by funnel SQL for
   * per-step time-from-previous stats. Default implementation works in
   * Postgres-flavored dialects; ClickHouse and friends override it.
   */
  dateDiffMs: (startCol: string, endCol: string) => string;
  /**
   * Concatenate string expressions. Base throws rather than defaulting to `||`:
   * in MySQL `||` is boolean OR, which would silently produce a wrong result.
   */
  concatStrings: (parts: string[]) => string;
  /**
   * Shift a timestamp expression by `amount` seconds. `sign` is "+" or "-".
   * Used by funnel SQL to apply concurrency tolerance / conversion-window
   * bounds. Default implementation uses ANSI `INTERVAL '<n> seconds'`
   * arithmetic; dialects without that syntax should override.
   */
  addIntervalSeconds: (col: string, sign: "+" | "-", amount: number) => string;
  percentileApprox: (column: string, percentile: number | string) => string;
  toTimestamp: (date: Date) => string;
  castToFloat: (column: string) => string;
  castToString: (column: string) => string;
  castToFilterString?: (column: string) => string;
  lowerString: (column: string) => string;
  castToDate: (column: string) => string;
  /**
   * Cast `column` to the dialect's TIMESTAMP type. Used by funnel SQL when
   * UNION-ing per-fact-table events: a fact table that doesn't source a
   * given step emits `NULL` for that step's timestamp column, and Postgres
   * (along with some other engines) infers untyped `NULL` as `text` —
   * which then mismatches the actual timestamp values from the other side
   * of the UNION. Wrapping the NULL with this gives it a concrete type.
   * Dialects whose nullable type system requires a different form (e.g.
   * ClickHouse's `Nullable(DateTime)`) should override.
   */
  castToTimestamp: (column: string) => string;
  castUserDateCol: (column: string) => string;
  /**
   * Aggregate `col` across the group into an array sorted ascending, with
   * NULL values filtered out. Used by funnel SQL to materialize one
   * sorted timestamp array per user per step in a single GROUP BY pass —
   * the chained step-resolution CTEs then look up matching timestamps via
   * `arrayMinInRange` instead of self-joining the full event log.
   *
   * `orderByColAlias` is NOT a free-form sort expression: it MUST equal
   * `col` on every row where `col` is non-null (funnel step timestamps
   * satisfy this — each is a CASE-gated copy of the row's event timestamp).
   * Passing the same alias to every call lets all aggregates in a SELECT
   * share an identical WITHIN GROUP ordering, which Redshift requires.
   */
  arrayAggSorted: (col: string, orderByColAlias?: string) => string;
  /**
   * Aggregate value: returns `valueCol` from the row where `tsCol` is the
   * minimum non-null timestamp in the group. Used by funnel SQL to capture
   * the first-touch dimension alongside step 1's resolved timestamp without
   * a separate ROW_NUMBER pass over the events.
   */
  argMinByTimestamp: (valueCol: string, tsCol: string) => string;
  /**
   * Scalar expression: returns the smallest element of `arrayExpr` that
   * lies in `[lowerBound, upperBound]`, or NULL if no element matches.
   * Either bound may be `null` for "no constraint on that side". Used by
   * funnel SQL to resolve follow-on steps within the conversion window
   * after the prior step's resolved timestamp. NULL-typed bounds
   * (e.g. when the previous step wasn't resolved for this user) must
   * propagate through to a NULL result — `t >= NULL` is NULL/FALSE for
   * every `t`, so the natural filter semantics short-circuit correctly.
   */
  arrayMinInRange: (
    arrayExpr: string,
    lowerBound: string | null,
    upperBound: string | null,
  ) => string;
  arrayConcatAgg: (col: string) => string;
  /**
   * Window expression: the value of `valueCol` on the next row within each
   * partition (ordered by `orderCols`), or NULL on the last row of the
   * partition. Used by the per-exposure units query to derive each exposure's
   * `next_unit_start` — the upper bound of its attribution window — where the
   * final exposure must be NULL to mean "no upper bound".
   *
   * The ANSI base implementation (`LEAD(...)`) already returns NULL past the
   * end of the partition. ClickHouse must override: its `LEAD`/`leadInFrame`
   * over a non-Nullable column returns the type default (epoch `1970-01-01`
   * for `DateTime`), not NULL, so the last exposure would otherwise silently
   * attribute no metric events. ClickHouse wraps the value in `toNullable(...)`
   * and uses an explicit full-partition frame.
   */
  leadNullable: (
    valueCol: string,
    partitionCols: string[],
    orderCols: string[],
  ) => string;
  getCurrentTimestamp: () => string;
  ifElse: (condition: string, ifTrue: string, ifFalse: string) => string;
  getDataType: (dataType: DataType) => string;
  addTime: (
    col: string,
    unit: "hour" | "minute",
    sign: "+" | "-",
    amount: number,
  ) => string;
  formatDate: (column: string) => string;
  formatDateTimeString: (column: string) => string;
  // Renders a timestamp column at its full stored precision as the body of a
  // zoneless literal (`YYYY-MM-DD HH:mm:ss.ffffff`) that the same engine will
  // parse back to the identical instant. Used to persist exact incremental
  // refresh watermarks. Dialects without a known-lossless format return NULL.
  formatTimestampExact: (column: string) => string;
  // Renders a quoted 'YYYY-MM-DD HH:MM:SS.fff…' string (the shape
  // formatTimestampExact prints) as a temporal literal that compares with a
  // user timestamp column at the string's full precision. Absent,
  // castToTimestamp is used. Override where that cast can't do the job:
  // BigQuery returns the bare literal, which coerces to DATETIME or TIMESTAMP
  // alike; Presto returns a typed literal, whose precision follows the string
  // where CAST would round it. Used e.g. by incremental refresh filters
  // (`<column> > <literal>`).
  exactTimestampLiteral?: (quoted: string) => string;
  selectStarLimit: (
    from: string,
    limit: number,
    additionalClauses?: string,
  ) => string;
  defaultSchema: string;
  formatDialect: FormatDialect;
  percentileCapSelectClause: (
    values: FactMetricPercentileData[],
    metricTable: string,
    where?: string,
  ) => string;
  hasCountDistinctHLL: () => boolean;
  hllAggregate: (column: string) => string;
  hllReaggregate: (column: string) => string;
  hllCardinality: (column: string) => string;
  quantileSketchInit: (column: string) => string;
  quantileSketchMergePartial: (column: string) => string;
  quantileSketchExtractPoint: (column: string, quantile: number) => string;
  quantileSketchExtractQuantiles: (
    column: string,
    numQuantiles: number,
  ) => string;
  quantileSketchRankApprox: (
    sketchCol: string,
    thresholdCol: string,
    nEventsCol: string,
    numQuantiles: number,
  ) => string;
  hasArrayQuantileGrid: () => boolean;
  quantileGridArrayLiteral: (elements: string[]) => string;
  unpivotLabeledPairs: (
    pairs: UnpivotLabeledPair[],
  ) => UnpivotLabeledPairsResult;
  stringLength: (column: string) => string;
  /**
   * Positional access into an array column, returning a numeric expression.
   * `index` is 0-based logical; each dialect translates to its own array
   * semantics (1-based vs 0-based, native array vs JSON).
   */
  arrayElement: (arrayCol: string, index: number) => string;
  approxTopValuesCTEBody?: (params: ApproxTopValuesParams) => string;
}
