import { DataSourceType } from "../types/datasource";
import { RowFilter } from "../types/fact-table";
import { SqlStringRules } from "../types/sql";
import { getDataSourceSqlDialect } from "./dialects";
import {
  isDateOnlyRowFilterValue,
  isValidRowFilterDateValue,
  normalizeRowFilterDateValue,
} from "./experiments/experiments";
import { getSqlStringRules } from "./sql";

// Conservative parser for simple non-aggregated SELECT statements; never guesses

export type SelectAggregation = "sum" | "count" | "count distinct" | "max";

export interface SelectExpr {
  expr: string;
  // Output column name; unset when the engine would have to make one up
  alias?: string;
  // Set for `AGG(expr)` over a GROUP BY; `expr` is the argument
  aggregation?: SelectAggregation;
}

export interface ParseSelectOptions {
  // Accept SUM/COUNT/COUNT DISTINCT/MAX select items alongside a GROUP BY
  allowAggregates?: boolean;
  // Aliases the caller looks up. Where the dialect ignores case, a match comes
  // back in this spelling instead of lowercased
  aliases?: string[];
}

export interface WhereCondition {
  // Normalized SQL of the predicate
  sql: string;
  // Set when the predicate is exactly this typed row filter
  filter?: RowFilter;
  // Set when it compares one column with literals in a way no typed filter
  // repeats exactly: the column, and the SQL either side of it
  comparison?: { column: string; before: string; after: string };
  // Set when the predicate is one `<`, `<=`, `>`, `>=` or BETWEEN and nothing
  // else: each pair it puts in order, as SQL, smaller side first
  order?: { low: string; high: string }[];
  // Set when the predicate is an OR: the conditions of each side
  anyOf?: WhereCondition[][];
}

export interface ParsedSelectSQL {
  select: SelectExpr[];
  from: string;
  // AND-ed together
  where?: WhereCondition[];
  orderBy?: string;
  // e.g. "10", "10 OFFSET 5", "5, 10"
  limit?: string;
  // BigQuery date-partition clause; belongs in fact table SQL, not a row filter
  tableSuffix?: string;
  // SELECT DISTINCT, or an aggregate-free GROUP BY covering every expression
  dedupe?: boolean;
  // Normalized `WITH ...` prefix; the bodies are opaque
  cte?: string;
}

export class SqlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SqlParseError";
  }
}

// What the shared dialect definitions don't say about reading user SQL
interface ParserRules {
  identifierQuotes: string[];
  doubleQuoteIsString: boolean;
  hashComments: boolean;
  // r'...' and '''...''' strings, dashed project names
  bigQuery?: boolean;
  // `col:path.to.field` semi-structured access
  colonPath?: boolean;
  foldColumns: boolean;
  foldFrom: boolean;
}
type DialectRules = ParserRules & SqlStringRules;

const STANDARD: ParserRules = {
  identifierQuotes: ['"'],
  doubleQuoteIsString: false,
  hashComments: false,
  foldColumns: true,
  foldFrom: true,
};
const BACKTICK: ParserRules = {
  identifierQuotes: ["`"],
  doubleQuoteIsString: true,
  hashComments: true,
  foldColumns: true,
  // Table names are case-sensitive (BigQuery always, MySQL on Linux)
  foldFrom: false,
};
const CLICKHOUSE: ParserRules = {
  identifierQuotes: ['"', "`"],
  doubleQuoteIsString: false,
  hashComments: true,
  // ClickHouse identifiers are case-sensitive
  foldColumns: false,
  foldFrom: false,
};

const DIALECTS: Partial<Record<DataSourceType, ParserRules>> = {
  postgres: STANDARD,
  vertica: STANDARD,
  presto: STANDARD,
  athena: STANDARD,
  redshift: STANDARD,
  snowflake: { ...STANDARD, colonPath: true },
  // The collation decides case sensitivity, so nothing is folded
  mssql: { ...STANDARD, foldColumns: false, foldFrom: false },
  databricks: {
    ...BACKTICK,
    hashComments: false,
    foldFrom: true,
    colonPath: true,
  },
  mysql: BACKTICK,
  bigquery: { ...BACKTICK, bigQuery: true },
  clickhouse: CLICKHOUSE,
  growthbook_clickhouse: CLICKHOUSE,
};

type TokenType =
  | "ident"
  | "quotedIdent"
  | "string"
  | "number"
  | "op"
  // A `{{...}}` handlebars expression, compiled long after this parser runs
  | "template";
interface Token {
  type: TokenType;
  text: string;
  // Unescaped value; undefined when an escape sequence isn't understood
  value?: string;
  // Nesting level inside parens, brackets, and CASE...END. An opener and its
  // closer carry the level outside them, so a balanced run of tokens starts at
  // its own top level
  depth: number;
  // An identifier whatever it spells: after a `.`, or an END closing no CASE
  name?: boolean;
}

const KEYWORDS = new Set([
  "SELECT",
  "FROM",
  "WHERE",
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS",
  "NULL",
  "LIKE",
  "ILIKE",
  "BETWEEN",
  "AS",
  "ON",
  "USING",
  "JOIN",
  "INNER",
  "LEFT",
  "RIGHT",
  "FULL",
  "OUTER",
  "CROSS",
  "NATURAL",
  "ORDER",
  "BY",
  "ASC",
  "DESC",
  "LIMIT",
  "OFFSET",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "CAST",
  "TRUE",
  "FALSE",
  "INTERVAL",
  "EXISTS",
  "UNNEST",
  "NULLS",
  "GROUP",
  "HAVING",
  "DISTINCT",
  "UNION",
  "EXCEPT",
  "INTERSECT",
  "ALL",
  "WITH",
  "OVER",
  "PARTITION",
]);

const CLAUSE_KEYWORDS = new Set([
  "FROM",
  "WHERE",
  "GROUP",
  "ORDER",
  "LIMIT",
  "OFFSET",
]);
const CLAUSE_ORDER = ["SELECT", "FROM", "WHERE", "GROUP", "ORDER", "LIMIT"];

// Rejected at the top level everywhere, and at any depth outside the FROM clause
const FORBIDDEN = new Set([
  "SELECT",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "GROUP",
  "HAVING",
  "WINDOW",
  "OVER",
  "QUALIFY",
  "DISTINCT",
  "FETCH",
  "INTO",
  "FOR",
  "LATERAL",
  "WITH",
]);

const AGGREGATES = new Set([
  "COUNT",
  "SUM",
  "AVG",
  "MIN",
  "MAX",
  "ARRAY_AGG",
  "STRING_AGG",
  "GROUP_CONCAT",
  "LISTAGG",
  "COLLECT_LIST",
  "COLLECT_SET",
  "COUNT_IF",
  "COUNTIF",
  "SUM_IF",
  "SUMIF",
  "AVGIF",
  "MINIF",
  "MAXIF",
  "ANY_VALUE",
  "ANY",
  "MEDIAN",
  "MODE",
  "STDDEV",
  "STDDEV_POP",
  "STDDEV_SAMP",
  "VARIANCE",
  "VAR_POP",
  "VAR_SAMP",
  "BOOL_AND",
  "BOOL_OR",
  "EVERY",
  "LOGICAL_AND",
  "LOGICAL_OR",
  "BIT_AND",
  "BIT_OR",
  "CORR",
  "COVAR_POP",
  "COVAR_SAMP",
  "JSON_AGG",
  "JSONB_AGG",
  "OBJECT_AGG",
  "ARRAY_CONCAT_AGG",
  "TOPK",
]);
const AGGREGATE_PREFIXES = [
  "APPROX_",
  "PERCENTILE",
  "HLL_",
  "REGR_",
  "UNIQ",
  "GROUPARRAY",
  "QUANTILE",
  "ARGMIN",
  "ARGMAX",
];

const COMPARISON_OPS = new Set(["=", "!=", "<>", "<", ">", "<=", ">="]);
// Longest first
const OPERATORS = [
  "!~*",
  "->>",
  "<=>",
  "!~",
  "~*",
  "<>",
  "!=",
  "<=",
  ">=",
  "==",
  "=>",
  "<<",
  ">>",
  "||",
  "::",
  "->",
  "~",
  "=",
  "<",
  ">",
  "+",
  "-",
  "*",
  "/",
  "%",
  "&",
  "|",
  "^",
  ",",
  ".",
  "(",
  ")",
  "[",
  "]",
];
// Two of these glued together are one operator this parser doesn't know, and
// re-spacing it as two would change the SQL
const SYMBOLIC = /^[<>=!~|&^]+$/;

const NESTING = new Map([
  ["(", ")"],
  ["[", "]"],
  ["CASE", "END"],
]);

function fail(message: string): never {
  throw new SqlParseError(message);
}

function upper(t: Token | undefined): string | null {
  return t?.type === "ident" && !t.name ? t.text.toUpperCase() : null;
}
function isKw(t: Token | undefined, ...words: string[]): boolean {
  const u = upper(t);
  return u !== null && words.includes(u);
}
function isOp(t: Token | undefined, ...ops: string[]): boolean {
  return t?.type === "op" && ops.includes(t.text);
}
function isName(t: Token | undefined): boolean {
  if (!t) return false;
  if (t.type === "quotedIdent") return true;
  return (
    t.type === "ident" && (!!t.name || !KEYWORDS.has(t.text.toUpperCase()))
  );
}
// Index of the token closing the opener at `i`: the next one at its depth
function closerIndex(tokens: Token[], i: number): number {
  return tokens.findIndex((t, j) => j > i && t.depth === tokens[i].depth);
}

// As normalized here: unsigned, since `-1` comes out as `- 1`
export function isNumericLiteral(expr: string): boolean {
  return /^\d+(\.\d+)?$/.test(expr);
}

function readQuoted(
  sql: string,
  start: number,
  quote: string,
  backslashEscapes: boolean,
): { end: number; value: string | undefined } {
  let i = start + 1;
  let value: string | undefined = "";
  while (i < sql.length) {
    const c = sql[i];
    if (backslashEscapes && c === "\\") {
      const next = sql[i + 1];
      if (next === undefined) break;
      if (next === "\\" || next === "'" || next === '"' || next === "`") {
        if (value !== undefined) value += next;
      } else {
        // Uninterpreted escape, so the literal value is unknown
        value = undefined;
      }
      i += 2;
      continue;
    }
    if (c === quote) {
      if (sql[i + 1] === quote) {
        if (value !== undefined) value += quote;
        i += 2;
        continue;
      }
      return { end: i + 1, value };
    }
    if (value !== undefined) value += c;
    i++;
  }
  return fail(`Unterminated ${quote} quote`);
}

function tokenize(sql: string, rules: DialectRules): Token[] {
  const tokens: Token[] = [];
  // Closers still owed, innermost last
  const open: string[] = [];
  const n = sql.length;
  let i = 0;
  let lastEnd = -1;
  let ended = false;

  const push = (type: TokenType, end: number, extra: Partial<Token> = {}) => {
    if (ended) fail("Multiple statements");
    const prev = tokens[tokens.length - 1];
    const token: Token = { type, text: sql.slice(i, end), depth: 0, ...extra };
    if (type === "string" && prev?.type === "string") {
      // Concatenated by some engines and a syntax error in others
      fail("Adjacent string literals are not supported");
    }
    const word =
      type === "ident" && !isOp(prev, ".") ? token.text.toUpperCase() : null;
    const key = type === "op" ? token.text : word;
    if (
      key === ")" ||
      key === "]" ||
      (key === "END" && open[open.length - 1] === "END")
    ) {
      if (open.pop() !== key) fail("Unbalanced parentheses");
    } else if (type === "ident" && (word === null || word === "END")) {
      token.name = true;
    }
    token.depth = open.length;
    const closer = key === null ? undefined : NESTING.get(key);
    if (closer) open.push(closer);
    tokens.push(token);
    lastEnd = end;
    i = end;
  };

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];

    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if ((c === "-" && next === "-") || (c === "#" && rules.hashComments)) {
      while (i < n && sql[i] !== "\n" && sql[i] !== "\r") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end < 0) fail("Unterminated block comment");
      // Whether the comment ends here or nests depends on the engine
      if (sql.slice(i + 2, end).includes("/*")) {
        fail("Nested block comments are not supported");
      }
      i = end + 2;
      continue;
    }
    if (c === "{" && next === "{") {
      const close = sql.indexOf("}}", i + 2);
      if (close < 0) fail("Unterminated {{ template expression");
      push("template", sql[close + 2] === "}" ? close + 3 : close + 2);
      continue;
    }
    if (c === ";") {
      // Only comments and whitespace may follow
      ended = true;
      i++;
      continue;
    }

    const prev = tokens[tokens.length - 1];
    if (c === "[" && rules.bracketIdentifiers) {
      const { end, value } = readQuoted(sql, i, "]", false);
      push("quotedIdent", end, { value });
      continue;
    }
    const isQuote =
      c === "'" || c === '"' || rules.identifierQuotes.includes(c);
    if (isQuote) {
      if (rules.bigQuery && sql.startsWith(c.repeat(3), i)) {
        fail("Triple-quoted strings are not supported");
      }
      // A short identifier glued to a quote is a literal prefix, not `like'x'`
      const isPrefix =
        prev?.type === "ident" &&
        lastEnd === i &&
        /^[rbxenu]{1,2}$/i.test(prev.text);
      if (isPrefix) {
        const prefix = prev.text.toLowerCase();
        let end: number | undefined;
        if (prefix === "r" && rules.bigQuery && c !== "`") {
          // Raw string: no escape processing, but `\'` still doesn't terminate
          let j = i + 1;
          while (j < n && sql[j] !== c) j += sql[j] === "\\" ? 2 : 1;
          if (j >= n) fail(`Unterminated ${c} quote`);
          end = j + 1;
        } else if (prefix === "e" && rules.eStrings && c === "'") {
          end = readQuoted(sql, i, c, true).end;
        }
        if (end === undefined) {
          fail(`Unsupported prefix before quoted text: ${prev.text}`);
        }
        // Kept as written, with no value to lift into a typed filter
        tokens.pop();
        push("string", end, { text: sql.slice(i - 1, end) });
        continue;
      }
      if (
        prev &&
        lastEnd === i &&
        prev.type !== "op" &&
        prev.type !== "ident"
      ) {
        fail(`Unexpected quote after ${prev.text}`);
      }
      const { end, value } = readQuoted(sql, i, c, rules.backslashEscapes);
      if (c === "'" || (c === '"' && rules.doubleQuoteIsString)) {
        push("string", end, { value });
      } else if (rules.identifierQuotes.includes(c)) {
        if (value === undefined) {
          fail(`Unsupported escape in ${sql.slice(i, end)}`);
        }
        push("quotedIdent", end, { value });
      } else {
        fail(`Unsupported quote character ${c}`);
      }
      continue;
    }

    const rest = sql.slice(i);
    const numberMatch =
      /^(0[xX][0-9A-Fa-f]+|(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?)/.exec(rest);
    if (
      numberMatch &&
      // `.5` is a number, but `t.5` is not
      (c !== "." || !prev || (prev.type === "op" && !isOp(prev, ")", "]")))
    ) {
      const end = i + numberMatch[0].length;
      // `1abc`, or a typed suffix such as Databricks `1L`
      if (/[A-Za-z_$]/.test(sql[end] ?? "")) {
        fail(`Unsupported number format: ${sql.slice(i, end + 1)}`);
      }
      push("number", end);
      continue;
    }

    const identMatch =
      // ponytail: BigQuery's unquoted `my-project.dataset.table` is read only
      // right after FROM/JOIN; a comma join still needs backticks
      (rules.bigQuery &&
        isKw(prev, "FROM", "JOIN") &&
        /^[A-Za-z_][\w$]*(-[\w$]+)+(?=\.)/.exec(rest)) ||
      /^[A-Za-z_][A-Za-z0-9_$]*/.exec(rest);
    if (identMatch) {
      push("ident", i + identMatch[0].length);
      continue;
    }

    let op = OPERATORS.find((o) => sql.startsWith(o, i));
    if (!op && c === ":" && rules.colonPath) op = ":";
    if (op) {
      if (
        lastEnd === i &&
        prev?.type === "op" &&
        SYMBOLIC.test(prev.text) &&
        SYMBOLIC.test(op)
      ) {
        fail(`Unsupported operator ${prev.text}${op}`);
      }
      push("op", i + op.length);
      continue;
    }

    return fail(`Unexpected character "${c}"`);
  }

  if (open.length) {
    fail(open.pop() === "END" ? "CASE without END" : "Unbalanced parentheses");
  }
  return tokens;
}

function normalize(tokens: Token[], fold: boolean): string {
  // A semi-structured path is case-sensitive, and where it ends is not ours
  // to guess
  if (tokens.some((t) => isOp(t, ":"))) fold = false;
  let out = "";
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    let text = t.text;
    if (t.type === "ident") {
      const u = upper(t);
      text =
        u !== null && KEYWORDS.has(u) ? u : fold ? text.toLowerCase() : text;
    }
    const prev = tokens[i - 1];
    // Calls and subscripts: `lower(x)`, `CAST(x AS int)`, `arr[OFFSET(0)]`
    const isCall =
      isOp(t, "(", "[") &&
      (isName(prev) ||
        isKw(prev, "CAST", "UNNEST", "OFFSET") ||
        (isOp(t, "[") && isOp(prev, ")", "]")));
    const noSpace =
      !prev ||
      isCall ||
      isOp(prev, "(", "[", ".", "::", ":") ||
      isOp(t, ")", "]", ",", ".", "::", ":");
    out += (noSpace ? "" : " ") + text;
  }
  return out;
}

// Splits a balanced run of tokens on separators at its own top level
function splitTopLevel(
  tokens: Token[],
  isSeparator: (t: Token, prevTokens: Token[]) => boolean,
): Token[][] {
  const parts: Token[][] = [[]];
  for (const t of tokens) {
    const current = parts[parts.length - 1];
    if (t.depth === tokens[0].depth && isSeparator(t, current)) parts.push([]);
    else current.push(t);
  }
  return parts;
}

// `x IS [NOT] DISTINCT FROM y` is a comparison; neither word starts a clause
function isDistinctFrom(tokens: Token[], i: number): boolean {
  const at = isKw(tokens[i], "FROM") ? i - 1 : i;
  return isKw(tokens[at], "DISTINCT") && isKw(tokens[at - 1], "IS", "NOT");
}

// A `(SELECT ...)` is a per-row scalar expression, so its contents are opaque
function assertSimpleExpression(tokens: Token[], clause: string) {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (isOp(t, "(") && isKw(tokens[i + 1], "SELECT")) {
      i = closerIndex(tokens, i);
      continue;
    }
    const u = upper(t);
    if (u !== null) {
      const allowed =
        isDistinctFrom(tokens, i) ||
        // `SUBSTRING(x FROM 1 FOR 3)`
        (u === "FOR" && t.depth > tokens[0].depth);
      if (FORBIDDEN.has(u) && !allowed) fail(`Unsupported ${u} in ${clause}`);
      // `x = ANY(...)` quantifies a comparison; a bare `any(x)` aggregates
      const before = tokens[i - 1];
      const isQuantifier =
        u === "ANY" &&
        (isKw(before, "LIKE", "ILIKE") ||
          (before?.type === "op" && COMPARISON_OPS.has(before.text)));
      if (
        isOp(tokens[i + 1], "(") &&
        !isQuantifier &&
        (AGGREGATES.has(u) || AGGREGATE_PREFIXES.some((p) => u.startsWith(p)))
      ) {
        fail(`Aggregate function ${t.text}() is not supported in ${clause}`);
      }
    }
    if (isOp(t, ".") && isOp(tokens[i + 1], "*")) {
      fail(`Unsupported wildcard in ${clause}`);
    }
  }
}

function splitAlias(tokens: Token[]): {
  exprTokens: Token[];
  aliasToken?: Token;
} {
  if (!tokens.length) fail("Empty select expression");
  const asIdx = tokens.findIndex(
    (t) => t.depth === tokens[0].depth && isKw(t, "AS"),
  );

  let exprTokens = tokens;
  let aliasToken: Token | undefined;
  if (asIdx >= 0) {
    exprTokens = tokens.slice(0, asIdx);
    // One name and nothing after it, which also rules out a second AS
    if (tokens.length !== asIdx + 2) fail("Invalid alias in select expression");
    aliasToken = tokens[asIdx + 1];
    if (!isName(aliasToken)) fail(`Invalid alias ${aliasToken.text}`);
  } else if (tokens.length >= 2) {
    const last = tokens[tokens.length - 1];
    const prev = tokens[tokens.length - 2];
    const rest = tokens.slice(0, -1);
    // Guards against reading `NOT x` or `a - b` as aliased
    const prevEndsExpr =
      isName(prev) ||
      prev.type === "string" ||
      prev.type === "number" ||
      isOp(prev, ")", "]") ||
      isKw(prev, "END", "NULL", "TRUE", "FALSE");
    if (isName(last) && prevEndsExpr) {
      // A word after a word can also be the rest of a type (`double
      // precision`) or an operand (`a DIV b`), and one after an interval's
      // amount can be its unit
      const ambiguous = isName(prev)
        ? !isColumn(rest)
        : isKw(tokens[tokens.length - 3], "INTERVAL");
      if (ambiguous) {
        fail(`Cannot tell whether ${last.text} is an alias; use AS`);
      }
      exprTokens = rest;
      aliasToken = last;
    }
  }

  if (!exprTokens.length) fail("Empty select expression");
  return { exprTokens, aliasToken };
}

function parseSelectItem(tokens: Token[], fold: boolean): SelectExpr {
  const { exprTokens, aliasToken } = splitAlias(tokens);
  if (isOp(exprTokens[0], "*") && exprTokens.length === 1) {
    fail("Wildcard * must be the only select expression");
  }
  // Every engine names a bare column after its last segment
  const nameToken =
    aliasToken ??
    (isColumn(exprTokens) ? exprTokens[exprTokens.length - 1] : undefined);
  return {
    expr: normalize(exprTokens, fold),
    ...(nameToken ? { alias: aliasName(nameToken, fold) } : {}),
  };
}

const SELECT_AGGREGATES: Record<string, SelectAggregation> = {
  SUM: "sum",
  COUNT: "count",
  MAX: "max",
};

function parseAggregateItem(tokens: Token[], fold: boolean): SelectExpr | null {
  const { exprTokens, aliasToken } = splitAlias(tokens);
  const fn = upper(exprTokens[0]);
  if (
    fn === null ||
    !(fn in SELECT_AGGREGATES) ||
    !isOp(exprTokens[1], "(") ||
    // The paren must close at the very end; `SUM(x) + 1` is not an aggregate
    closerIndex(exprTokens, 1) !== exprTokens.length - 1
  ) {
    return null;
  }
  let inner = exprTokens.slice(2, -1);
  let aggregation = SELECT_AGGREGATES[fn];
  if (isKw(inner[0], "DISTINCT")) {
    if (aggregation !== "count") fail(`${fn}(DISTINCT ...) is not supported`);
    aggregation = "count distinct";
    inner = inner.slice(1);
  }
  if (!inner.length) fail(`Empty ${fn}() in SELECT`);
  assertSimpleExpression(inner, "SELECT");
  return {
    expr: normalize(inner, fold),
    ...(aliasToken ? { alias: aliasName(aliasToken, fold) } : {}),
    aggregation,
  };
}

// Drops quotes that change nothing, so `"user_id"` and `user_id` match
function aliasName(token: Token, fold: boolean): string {
  if (token.type === "quotedIdent" && token.value !== undefined) {
    const safe = fold
      ? /^[a-z_][a-z0-9_]*$/.test(token.value)
      : /^[A-Za-z_][A-Za-z0-9_]*$/.test(token.value);
    if (safe && !KEYWORDS.has(token.value.toUpperCase())) return token.value;
  }
  return normalize([token], fold);
}

// Only what a row filter value compiles back to unchanged: hex and exponent
// forms would be quoted as strings
function isPlainNumber(t: Token | undefined): t is Token {
  return t?.type === "number" && /^(\d+|\d*\.\d+)$/.test(t.text);
}

function literalValue(tokens: Token[]): string | undefined {
  const [first, second] = tokens;
  if (tokens.length === 1) {
    if (first.type === "string") return first.value;
    if (isPlainNumber(first)) return first.text;
  }
  if (tokens.length === 2 && isOp(first, "-") && isPlainNumber(second)) {
    return "-" + second.text;
  }
  return undefined;
}

function isColumn(tokens: Token[]): boolean {
  if (!tokens.length || tokens.length % 2 === 0) return false;
  return tokens.every((t, i) => (i % 2 === 0 ? isName(t) : isOp(t, ".")));
}

function stripParens(tokens: Token[]): Token[] {
  while (isOp(tokens[0], "(") && closerIndex(tokens, 0) === tokens.length - 1) {
    tokens = tokens.slice(1, -1);
  }
  return tokens;
}

function isTautology(tokens: Token[]): boolean {
  if (tokens.length === 1) {
    return tokens[0].text === "1" || isKw(tokens[0], "TRUE");
  }
  return (
    tokens.length === 3 &&
    tokens[0].text === "1" &&
    isOp(tokens[1], "=") &&
    tokens[2].text === "1"
  );
}

// A string compared by order is a date, and so is one that looks like a date
// under an equality. On a date column the typed filter reads a bare day as the
// whole day, moves a UTC offset to UTC, and matches nothing on a value it
// cannot parse, so only a comparison it reads the way the warehouse does
// becomes one
function readsLikeSql(operator: RowFilter["operator"], values: string[]) {
  const ordered = /^([<>]=?|(not_)?between)$/.test(operator);
  if (!ordered && !/^(!?=|(not_)?in)$/.test(operator)) return true;
  return values.every((v, i) => {
    if (/^-?(\d+|\d*\.\d+)$/.test(v)) return true;
    if (!ordered && !/^\d+[-/]\d+[-/]\d+/.test(v)) return true;
    if (!isValidRowFilterDateValue(v)) return false;
    // A column without a time zone ignores the offset, so the time is not moved
    if (
      normalizeRowFilterDateValue(v).slice(11, 16) !== v.trim().slice(11, 16)
    ) {
      return false;
    }
    // Both read these as the start of the day
    return (
      !isDateOnlyRowFilterValue(v) ||
      operator === "<" ||
      operator === ">=" ||
      (i === 0 && operator.endsWith("between"))
    );
  });
}

type Predicate = Pick<WhereCondition, "filter" | "comparison">;

function isComparator(t: Token): boolean {
  return (
    (t.type === "op" && COMPARISON_OPS.has(t.text)) ||
    isKw(t, "IS", "IN", "NOT", "BETWEEN", "LIKE")
  );
}

// Keywords that take no name of their own. Next to a type (`CAST(x AS date)`),
// a unit (`INTERVAL 1 day`) or a subquery, a word may not be a column
const PREDICATE_KEYWORDS = [
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS",
  "NULL",
  "LIKE",
  "ILIKE",
  "BETWEEN",
  "TRUE",
  "FALSE",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
];

// The one column a predicate reads, when every other word in it is a function
// being called or a keyword above: `lower(a) = 'x'`, `starts_with(t.a, 'x')`
function soleColumn(tokens: Token[]): Token[] | null {
  let column: Token[] | null = null;
  for (let i = 0; i < tokens.length; i++) {
    if (!isName(tokens[i])) {
      const keyword = tokens[i].type === "ident";
      if (keyword && !isKw(tokens[i], ...PREDICATE_KEYWORDS)) return null;
      continue;
    }
    let end = i;
    while (isOp(tokens[end + 1], ".") && isName(tokens[end + 2])) end += 2;
    const run = tokens.slice(i, end + 1);
    i = end;
    if (isOp(tokens[end + 1], "(")) continue;
    if (column) return null;
    column = run;
  }
  return column;
}

// Null when the predicate is not a comparison that reads one column or
// compares one expression with literals
function conjunctToRowFilter(tokens: Token[], fold: boolean): Predicate | null {
  const asWritten = (columnTokens: Token[]): Predicate => {
    const at = tokens.indexOf(columnTokens[0]);
    return {
      comparison: {
        column: normalize(columnTokens, fold),
        before: normalize(tokens.slice(0, at), fold),
        after: normalize(tokens.slice(at + columnTokens.length), fold),
      },
    };
  };
  const typed = literalComparison(tokens, fold, asWritten);
  if (typed?.filter) return typed;
  // Reading the column itself beats a column made of the expression around it
  const column = soleColumn(tokens);
  return column ? asWritten(column) : typed;
}

function literalComparison(
  tokens: Token[],
  fold: boolean,
  asWritten: (columnTokens: Token[]) => Predicate,
): Predicate | null {
  // Only a plain column is sure to be read as its filter's type; an expression
  // keeps the comparison it was written with
  const filter = (
    operator: RowFilter["operator"],
    columnTokens: Token[],
    values?: string[],
  ): Predicate =>
    !isColumn(columnTokens) || (values && !readsLikeSql(operator, values))
      ? asWritten(columnTokens)
      : {
          filter: {
            operator,
            column: normalize(columnTokens, fold),
            ...(values ? { values } : {}),
          },
        };

  const disjuncts = splitTopLevel(tokens, (t) => isKw(t, "OR"));
  if (disjuncts.length > 1) {
    if (disjuncts.some((d) => !d.length))
      fail("Empty condition in WHERE clause");
    // `a = 1 OR a IN (2, 3)` is one IN
    const sides = disjuncts.map(
      (d) => literalComparison(stripParens(d), fold, asWritten)?.filter,
    );
    const values = sides.flatMap((side) =>
      side &&
      (side.operator === "=" || side.operator === "in") &&
      side.column === sides[0]?.column
        ? [side.values ?? []]
        : [],
    );
    if (values.length < sides.length || !sides[0]?.column) return null;
    return {
      filter: {
        operator: "in",
        column: sides[0].column,
        values: [...new Set(values.flat())],
      },
    };
  }

  if (isColumn(tokens)) return filter("is_true", tokens);
  if (isKw(tokens[0], "NOT") && isColumn(tokens.slice(1))) {
    return filter("is_false", tokens.slice(1));
  }

  const opIdx = tokens.findIndex(
    (t) => t.depth === tokens[0].depth && isComparator(t),
  );
  if (opIdx < 0) return null;

  const left = tokens.slice(0, opIdx);
  if (!isColumn(left)) {
    const op = tokens[opIdx];
    const right = tokens.slice(opIdx + 1);
    const value = literalValue(left);
    if (
      op.type === "op" &&
      COMPARISON_OPS.has(op.text) &&
      value !== undefined &&
      isColumn(right)
    ) {
      const mirrored: Record<string, RowFilter["operator"]> = {
        "=": "=",
        "!=": "!=",
        "<>": "!=",
        "<": ">",
        ">": "<",
        "<=": ">=",
        ">=": "<=",
      };
      return filter(mirrored[op.text], right, [value]);
    }
    if (!left.length || value !== undefined) return null;
  }

  let i = opIdx;
  let negated = false;
  if (isKw(tokens[i], "NOT")) {
    negated = true;
    i++;
  }
  const op = tokens[i];
  const right = tokens.slice(i + 1);

  if (!negated && op.type === "op" && COMPARISON_OPS.has(op.text)) {
    if (op.text === "=" && right.length === 1 && isKw(right[0], "TRUE")) {
      return filter("is_true", left);
    }
    if (op.text === "=" && right.length === 1 && isKw(right[0], "FALSE")) {
      return filter("is_false", left);
    }
    const value = literalValue(right);
    if (value === undefined) return null;
    const operator = op.text === "<>" ? "!=" : op.text;
    return filter(operator as RowFilter["operator"], left, [value]);
  }

  if (!negated && isKw(op, "IS")) {
    if (right.length === 1 && isKw(right[0], "NULL")) {
      return filter("is_null", left);
    }
    if (right.length === 1 && isKw(right[0], "TRUE")) {
      return filter("is_true", left);
    }
    if (right.length === 1 && isKw(right[0], "FALSE")) {
      return filter("is_false", left);
    }
    if (right.length === 2 && isKw(right[0], "NOT") && isKw(right[1], "NULL")) {
      return filter("not_null", left);
    }
    return null;
  }

  if (isKw(op, "IN")) {
    if (!isOp(right[0], "(") || closerIndex(right, 0) !== right.length - 1) {
      return null;
    }
    const values = splitTopLevel(right.slice(1, -1), (t) => isOp(t, ",")).map(
      literalValue,
    );
    if (!values.every((v): v is string => v !== undefined)) return null;
    // One value is an equality, however it was written
    if (values.length === 1) return filter(negated ? "!=" : "=", left, values);
    return filter(negated ? "not_in" : "in", left, values);
  }

  if (isKw(op, "BETWEEN")) {
    const bounds = splitTopLevel(right, (t) => isKw(t, "AND"));
    if (bounds.length !== 2) return null;
    const lower = literalValue(bounds[0]);
    const upperBound = literalValue(bounds[1]);
    if (lower === undefined || upperBound === undefined) return null;
    return filter(negated ? "not_between" : "between", left, [
      lower,
      upperBound,
    ]);
  }

  if (isKw(op, "LIKE")) {
    if (right.length !== 1 || right[0].type !== "string") return null;
    const pattern = right[0].value;
    if (pattern === undefined) return null;
    const leading = pattern.startsWith("%");
    const trailing = pattern.endsWith("%") && pattern.length > 1;
    const inner = pattern.slice(leading ? 1 : 0, trailing ? -1 : undefined);
    if (!inner || /[%_\\]/.test(inner) || (!leading && !trailing)) {
      return asWritten(left);
    }
    if (leading && trailing) {
      return filter(negated ? "not_contains" : "contains", left, [inner]);
    }
    if (negated) return asWritten(left);
    return filter(trailing ? "starts_with" : "ends_with", left, [inner]);
  }

  return null;
}

// Ignores BETWEEN's own AND and recurses into parens, so no part comes back
// wrapped in them
function splitConjuncts(tokens: Token[]): Token[][] {
  // OR has lower precedence than AND; keep the whole disjunction intact.
  if (splitTopLevel(tokens, (t) => isKw(t, "OR")).length > 1) {
    return [tokens];
  }
  const parts = splitTopLevel(tokens, (t, prev) => {
    if (!isKw(t, "AND")) return false;
    // Any AND already in this part closed a BETWEEN
    const last = prev
      .filter((p) => p.depth === t.depth && isKw(p, "BETWEEN", "AND"))
      .pop();
    return !isKw(last, "BETWEEN");
  });
  return parts.flatMap((part) => {
    if (!part.length) fail("Empty condition in WHERE clause");
    const stripped = stripParens(part);
    return stripped.length < part.length ? splitConjuncts(stripped) : [part];
  });
}

function orderedPairs(tokens: Token[], fold: boolean): WhereCondition["order"] {
  // A second comparator, a NOT or an OR makes it more than one comparison
  const at = tokens.flatMap((t, i) =>
    t.depth === tokens[0].depth && (isComparator(t) || isKw(t, "OR"))
      ? [i]
      : [],
  );
  if (at.length !== 1) return undefined;
  const op = tokens[at[0]];
  const left = normalize(tokens.slice(0, at[0]), fold);
  const right = tokens.slice(at[0] + 1);
  if (isOp(op, ">", ">=")) return [{ low: normalize(right, fold), high: left }];
  if (isOp(op, "<", "<=")) return [{ low: left, high: normalize(right, fold) }];
  if (!isKw(op, "BETWEEN")) return undefined;
  const bounds = splitTopLevel(right, (t) => isKw(t, "AND"));
  if (bounds.length !== 2) return undefined;
  return [
    { low: normalize(bounds[0], fold), high: left },
    { low: left, high: normalize(bounds[1], fold) },
  ];
}

function toCondition(conjunct: Token[], fold: boolean): WhereCondition {
  const rowFilter = conjunctToRowFilter(conjunct, fold);
  const order = orderedPairs(conjunct, fold);
  const sides = splitTopLevel(conjunct, (t) => isKw(t, "OR"));
  return {
    sql: normalize(conjunct, fold),
    ...rowFilter,
    ...(order ? { order } : {}),
    ...(sides.length > 1
      ? {
          anyOf: sides.map((side) =>
            splitConjuncts(side).map((c) => toCondition(c, fold)),
          ),
        }
      : {}),
  };
}

function isTableSuffixRange(tokens: Token[]): boolean {
  const disjuncts = splitTopLevel(tokens, (t) => isKw(t, "OR"));
  return disjuncts.every((d) => {
    d = stripParens(d);
    const betweenIdx = d.findIndex((t) => isKw(t, "BETWEEN"));
    if (betweenIdx < 1) return false;
    const col = d.slice(0, betweenIdx);
    if (!isColumn(col)) return false;
    if (col[col.length - 1].text.toUpperCase() !== "_TABLE_SUFFIX")
      return false;
    const bounds = splitTopLevel(d.slice(betweenIdx + 1), (t) =>
      isKw(t, "AND"),
    );
    return (
      bounds.length === 2 &&
      bounds.every((b) => b.length === 1 && b[0].type === "string")
    );
  });
}

function parseWhere(
  tokens: Token[],
  fold: boolean,
): Pick<ParsedSelectSQL, "where" | "tableSuffix"> {
  if (!tokens.length) fail("Empty WHERE clause");
  const where: WhereCondition[] = [];
  let tableSuffix: string | undefined;
  for (const conjunct of splitConjuncts(tokens)) {
    if (isTautology(conjunct)) continue;
    if (isTableSuffixRange(conjunct)) {
      if (tableSuffix !== undefined) fail("Multiple _TABLE_SUFFIX clauses");
      tableSuffix = normalize(conjunct, fold);
      continue;
    }
    where.push(toCondition(conjunct, fold));
  }
  return {
    ...(where.length ? { where } : {}),
    ...(tableSuffix !== undefined ? { tableSuffix } : {}),
  };
}

// CTE bodies are opaque; only the shape around them is checked
function splitCtePrefix(tokens: Token[]): { cte: Token[]; rest: Token[] } {
  let i = 1;
  if (isKw(tokens[i], "RECURSIVE")) i++;
  for (;;) {
    if (!isName(tokens[i])) fail("Invalid CTE name");
    i++;
    // Optional column list: `name (a, b) AS (...)`
    if (isOp(tokens[i], "(")) i = closerIndex(tokens, i) + 1;
    if (!isKw(tokens[i], "AS")) fail("Expected AS in CTE");
    i++;
    while (isKw(tokens[i], "NOT", "MATERIALIZED")) i++;
    if (!isOp(tokens[i], "(")) fail("Expected ( after AS in CTE");
    i = closerIndex(tokens, i) + 1;
    if (!isOp(tokens[i], ",")) break;
    i++;
  }
  return { cte: tokens.slice(0, i), rest: tokens.slice(i) };
}

function parseSingleSelect(
  input: Token[],
  rules: DialectRules,
  options: ParseSelectOptions,
): ParsedSelectSQL {
  const tokens = [...input];
  if (!isKw(tokens[0], "SELECT")) fail("Statement must start with SELECT");

  let dedupe = false;
  if (isKw(tokens[1], "DISTINCT")) {
    dedupe = true;
    tokens.splice(1, 1);
    if (isKw(tokens[1], "ON")) fail("DISTINCT ON is not supported");
  }
  // A T-SQL row limit, which would otherwise read as a column named TOP
  if (
    isKw(tokens[1], "TOP") &&
    (tokens[2]?.type === "number" || isOp(tokens[2], "("))
  ) {
    fail("TOP is not supported");
  }

  const clauses: { keyword: string; tokens: Token[] }[] = [
    { keyword: "SELECT", tokens: [] },
  ];
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    const u = upper(t);
    const next = tokens[i + 1];
    const current = clauses[clauses.length - 1];
    // Parts of the opaque FROM clause rather than clauses of their own
    const inFrom =
      current.keyword === "FROM" &&
      (u === "LATERAL" ||
        (u === "WITH" && (isKw(next, "OFFSET") || isOp(next, "("))) ||
        (u === "OFFSET" && isKw(tokens[i - 1], "WITH")) ||
        (u === "FOR" && isKw(next, "SYSTEM_TIME")));
    if (
      t.depth === tokens[0].depth &&
      u !== null &&
      !inFrom &&
      !isDistinctFrom(tokens, i)
    ) {
      if (FORBIDDEN.has(u) && !CLAUSE_KEYWORDS.has(u)) {
        fail(`Unsupported ${u} clause`);
      }
      if (CLAUSE_KEYWORDS.has(u)) {
        if (u === "OFFSET") {
          if (current.keyword !== "LIMIT") fail("OFFSET requires LIMIT");
        } else {
          if (
            CLAUSE_ORDER.indexOf(u) <= CLAUSE_ORDER.indexOf(current.keyword)
          ) {
            fail(`Unexpected ${u} clause`);
          }
          clauses.push({ keyword: u, tokens: [] });
          continue;
        }
      }
    }
    current.tokens.push(t);
  }

  const clause = (kw: string) => clauses.find((c) => c.keyword === kw)?.tokens;
  const selectTokens = clause("SELECT") || [];
  const fromTokens = clause("FROM");
  const whereTokens = clause("WHERE");
  const groupTokens = clause("GROUP");
  const orderTokens = clause("ORDER");
  const limitTokens = clause("LIMIT");

  if (!fromTokens) fail("Missing FROM clause");
  if (!fromTokens.length) fail("Empty FROM clause");

  const items = splitTopLevel(selectTokens, (t) => isOp(t, ","));
  // BigQuery and Snowflake allow a trailing comma before FROM
  if (items.length > 1 && items[items.length - 1].length === 0) items.pop();
  let select: SelectExpr[];
  if (items.length === 1 && items[0].length === 1 && isOp(items[0][0], "*")) {
    select = [{ expr: "*" }];
  } else {
    select = items.map((item) => {
      const aggregate =
        options.allowAggregates && groupTokens
          ? parseAggregateItem(item, rules.foldColumns)
          : null;
      if (aggregate) return aggregate;
      assertSimpleExpression(item, "SELECT");
      return parseSelectItem(item, rules.foldColumns);
    });
  }
  const aggregated = select.some((c) => c.aggregation);
  // Aggregated rows are one per group already, so DISTINCT removes none of the
  // rows they were counted or summed from
  if (aggregated) dedupe = false;

  // Must cover every non-aggregated select expression
  if (groupTokens) {
    if (!isKw(groupTokens[0], "BY") || groupTokens.length < 2) {
      fail("Invalid GROUP BY clause");
    }
    const body = groupTokens.slice(1);
    if (!(body.length === 1 && isKw(body[0], "ALL"))) {
      if (select[0].expr === "*")
        fail("GROUP BY with SELECT * is not supported");
      assertSimpleExpression(body, "GROUP BY");
      // These add subtotal rows, which re-aggregating would count again
      if (body.some((t) => isKw(t, "ROLLUP", "CUBE", "GROUPING"))) {
        fail("GROUP BY ROLLUP, CUBE and GROUPING SETS are not supported");
      }
      const covered = new Set<number>();
      for (const item of splitTopLevel(body, (t) => isOp(t, ","))) {
        const position =
          item.length === 1 && item[0].type === "number"
            ? Number(item[0].text)
            : NaN;
        const text = normalize(item, rules.foldColumns);
        const idx = Number.isInteger(position)
          ? position - 1
          : select.findIndex((c) => c.expr === text || c.alias === text);
        if (idx >= select.length)
          fail(`GROUP BY position ${position} is out of range`);
        // Grouping finer than the selected columns is undone by re-aggregating
        if (idx < 0 && !aggregated) {
          fail(`GROUP BY item is not a select expression: ${text}`);
        }
        if (idx >= 0) covered.add(idx);
      }
      // Constant literals (`1 AS value`) don't need grouping
      const isConstant = (expr: string) =>
        isNumericLiteral(expr) || /^'([^']|'')*'$/.test(expr);
      select.forEach((c, i) => {
        if (!covered.has(i) && !isConstant(c.expr) && !c.aggregation) {
          fail(`GROUP BY does not cover select expression: ${c.expr}`);
        }
      });
    }
    if (!aggregated) dedupe = true;
  }

  if (rules.foldColumns && options.aliases) {
    const spelling = new Map(
      options.aliases.map((a) => [a.toLowerCase(), a] as const),
    );
    select = select.map((c) =>
      c.alias === undefined
        ? c
        : { ...c, alias: spelling.get(c.alias) ?? c.alias },
    );
  }

  const result: ParsedSelectSQL = {
    select,
    from: normalize(fromTokens, rules.foldFrom),
    ...(dedupe ? { dedupe } : {}),
  };

  if (whereTokens) {
    assertSimpleExpression(whereTokens, "WHERE");
    Object.assign(result, parseWhere(whereTokens, rules.foldColumns));
  }

  if (orderTokens) {
    if (!isKw(orderTokens[0], "BY") || orderTokens.length < 2) {
      fail("Invalid ORDER BY clause");
    }
    const body = orderTokens.slice(1);
    assertSimpleExpression(body, "ORDER BY");
    result.orderBy = normalize(body, rules.foldColumns);
  }

  if (limitTokens) {
    const valid =
      limitTokens.length > 0 &&
      limitTokens.every(
        (t) => t.type === "number" || isOp(t, ",") || isKw(t, "OFFSET"),
      );
    if (!valid) fail("Invalid LIMIT clause");
    result.limit = normalize(limitTokens, false);
  }

  return result;
}

const SET_OPERATORS = new Set(["UNION", "EXCEPT", "INTERSECT", "MINUS"]);

// Branches of a set operation, or null when there is no top-level operator
function splitSetOperation(tokens: Token[]): Token[][] | null {
  const parts = splitTopLevel(tokens, (t) => SET_OPERATORS.has(upper(t) ?? ""));
  if (parts.length < 2) return null;
  const branches = parts.map((part, i) =>
    // The operator's own modifier
    stripParens(
      i > 0 && isKw(part[0], "ALL", "DISTINCT") ? part.slice(1) : part,
    ),
  );
  // `SELECT * EXCEPT (col)` is a BigQuery column filter, not a set operation
  return branches.every((b) => isKw(b[0], "SELECT")) ? branches : null;
}

// A set operation is an opaque row source: the branches keep their own WHERE
// clauses, so nothing can be lifted out of them
function parseSetOperation(
  branches: Token[][],
  all: Token[],
  rules: DialectRules,
  options: ParseSelectOptions,
): ParsedSelectSQL {
  const parsed = branches.map((b) => parseSingleSelect(b, rules, options));
  if (parsed.some((p) => p.select[0].expr === "*")) {
    fail("SELECT * in a set operation has an unknown column list");
  }
  // The first branch names the columns and the rest line up by position
  const aliases = parsed[0].select.map(
    (c) =>
      c.alias ??
      fail(
        `Set operation column needs an alias in its first branch: ${c.expr}`,
      ),
  );
  if (parsed.some((p) => p.select.length !== aliases.length)) {
    fail("Set operation branches select different numbers of columns");
  }
  return {
    select: aliases.map((alias) => ({ expr: alias, alias })),
    from: `(${normalize(all, rules.foldFrom)}) u`,
  };
}

export function parseSelectSQL(
  sql: string,
  type: DataSourceType,
  options: ParseSelectOptions = {},
): ParsedSelectSQL {
  const parserRules = DIALECTS[type];
  const dialect = getDataSourceSqlDialect(type);
  if (!parserRules || !dialect) fail(`Unsupported dialect: ${type}`);
  // Quoting and escapes come from the one definition every SQL scanner shares
  const rules = { ...parserRules, ...getSqlStringRules(dialect) };

  let tokens = stripParens(tokenize(sql, rules));
  let cte: Token[] = [];
  if (isKw(tokens[0], "WITH")) {
    const split = splitCtePrefix(tokens);
    cte = split.cte;
    tokens = split.rest;
  }
  const branches = splitSetOperation(tokens);
  const result = branches
    ? parseSetOperation(branches, tokens, rules, options)
    : parseSingleSelect(tokens, rules, options);
  return cte.length ? { ...result, cte: normalize(cte, false) } : result;
}

// Whether an unquoted column name is the same column in any case
export function foldsColumnNames(type: DataSourceType): boolean {
  return !!DIALECTS[type]?.foldColumns;
}

// The names a query's rows come back under, in order, read without judging the
// rest of the query: "*" for a wildcard and "" for an unnamed expression. Null
// when they cannot be read
export function selectOutputNames(
  sql: string,
  type: DataSourceType,
  aliases: string[] = [],
): string[] | null {
  const parserRules = DIALECTS[type];
  const dialect = getDataSourceSqlDialect(type);
  if (!parserRules || !dialect) return null;
  const rules = { ...parserRules, ...getSqlStringRules(dialect) };
  try {
    let tokens = stripParens(tokenize(sql, rules));
    if (isKw(tokens[0], "WITH")) tokens = splitCtePrefix(tokens).rest;
    // The first branch of a set operation names the columns
    tokens = splitSetOperation(tokens)?.[0] ?? tokens;
    const from = tokens.findIndex(
      (t, i) =>
        t.depth === tokens[0].depth &&
        isKw(t, "FROM") &&
        !isDistinctFrom(tokens, i),
    );
    if (!isKw(tokens[0], "SELECT") || from < 0) return null;
    let list = tokens.slice(1, from);
    if (isKw(list[0], "DISTINCT", "ALL")) list = list.slice(1);
    if (isKw(list[0], "ON") && isOp(list[1], "(")) {
      list = list.slice(closerIndex(list, 1) + 1);
    }
    const items = splitTopLevel(list, (t) => isOp(t, ","));
    if (items.length > 1 && !items[items.length - 1].length) items.pop();
    const spelling = new Map(aliases.map((a) => [a.toLowerCase(), a] as const));
    return items.map((item) => {
      const wildcard = item.some(
        (t, i) => isOp(t, "*") && (i === 0 || isOp(item[i - 1], ".")),
      );
      if (wildcard) return "*";
      const { exprTokens, aliasToken } = splitAlias(item);
      const nameToken =
        aliasToken ??
        (isColumn(exprTokens) ? exprTokens[exprTokens.length - 1] : undefined);
      if (!nameToken) return "";
      const name = aliasName(nameToken, rules.foldColumns);
      return (rules.foldColumns && spelling.get(name)) || name;
    });
  } catch (e) {
    if (e instanceof SqlParseError) return null;
    throw e;
  }
}
