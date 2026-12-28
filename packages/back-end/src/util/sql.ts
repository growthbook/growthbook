import { randomUUID } from "crypto";
import Handlebars from "handlebars";
import { SQLVars, SqlDialect } from "shared/types/sql";
import { FactTableColumnType, JSONColumnFields } from "shared/types/fact-table";
import {
  assertSafeReadOnlySQL,
  format,
  getSqlStringRules,
  MAX_USER_SQL_LENGTH,
} from "shared/sql";
import type { PopulationQueryInput } from "shared/validators";
import { escapeSqlStringLiteral, helpers } from "./handlebarsHelpers";

// Register all the helpers from handlebarsHelpers
Object.keys(helpers).forEach((helperName) => {
  Handlebars.registerHelper(helperName, helpers[helperName]);
});

export function getBaseIdTypeAndJoins(
  objects: string[][],
  forcedBaseIdType?: string,
) {
  // Get rid of empty ids, sort from least to most ids
  const sorted = objects
    .map((ids) => ids.filter(Boolean))
    .filter((ids) => ids.length > 0)
    .sort((a, b) => a.length - b.length);

  // Count how many objects use each id type
  const counts: Record<string, number> = {};
  objects.forEach((types) => {
    types.forEach((type) => {
      if (!type) return;
      counts[type] = counts[type] || 0;
      counts[type]++;
    });
  });

  const idTypesSortedByFrequency = Object.entries(counts).sort(
    (a, b) => b[1] - a[1],
  );

  // use most frequent ID as base type, unless forcedBaseIdType is passed
  const baseIdType = forcedBaseIdType || idTypesSortedByFrequency[0]?.[0] || "";

  const joinsRequired: Set<string> = new Set();
  sorted.forEach((types) => {
    // Object supports the base type already
    if (types.includes(baseIdType)) return;
    // Object supports one of the join types already
    if (types.filter((type) => joinsRequired.has(type)).length > 0) return;

    // Add id type that is most frequent to help minimize N joins needed
    joinsRequired.add(
      idTypesSortedByFrequency.find((x) => types.includes(x[0]))?.[0] ||
        types[0],
    );
  });

  return {
    baseIdType,
    joinsRequired: Array.from(joinsRequired),
  };
}

function usesTemplateVariable(sql: string, variableName: string) {
  return sql.match(new RegExp(`{{[^}]*${variableName}`, "g"));
}

// Compile sql template with handlebars, replacing vars (e.g. '{{startDate}}') and evaluating helpers (e.g. '{{camelcase eventName}}')
// Pass `dialect` so dialect-aware helpers like `{{sqlstring}}` produce output
// that's safe for the current database. When omitted, helpers fall back to a
// conservative dialect-agnostic escape.
export function compileSqlTemplate(
  sql: string,
  vars: SQLVars,
  dialect?: SqlDialect,
): string {
  return compileParsedSqlTemplate(
    sql,
    { program: sql, internalHelpers: {} },
    vars,
    dialect,
  );
}

// A quote in a written value can't end the string literal the template put it in.
export function compileSqlTemplateEscapingValues(
  sql: string,
  vars: SQLVars,
  dialect: SqlDialect,
): string {
  let program: hbs.AST.Program;
  try {
    program = Handlebars.parse(sql);
    new EscapeWrittenValues().accept(program);
  } catch (e) {
    throw new Error(`Error compiling SQL template: ${e.message}`);
  }
  return compileParsedSqlTemplate(
    sql,
    { program, internalHelpers: ESCAPING_HELPERS },
    vars,
    dialect,
  );
}

type ParsedSqlTemplate = {
  program: string | hbs.AST.Program;
  /** Helpers only this template may call, beside the ones users can write. */
  internalHelpers: Record<string, Handlebars.HelperDelegate>;
};

const ESCAPE_VARIABLE_HELPER = "gbEscapeVariable";
const ESCAPE_HELPER_RESULT_HELPER = "gbEscapeHelperResult";

function isPathExpression(node: hbs.AST.Node): node is hbs.AST.PathExpression {
  return node.type === "PathExpression";
}

function helperPath(
  helperName: string,
  loc: hbs.AST.SourceLocation,
): hbs.AST.PathExpression {
  return {
    type: "PathExpression",
    data: false,
    depth: 0,
    parts: [helperName],
    original: helperName,
    loc,
  };
}

class EscapeWrittenValues extends Handlebars.Visitor {
  mutating = true;

  MustacheStatement(
    mustache: hbs.AST.MustacheStatement,
  ): hbs.AST.MustacheStatement {
    const { path, params, hash, loc } = mustache;
    if (!isPathExpression(path)) {
      throw new Error("An expression must start with a variable or a helper.");
    }
    const noNamedArguments: hbs.AST.Hash = { type: "Hash", pairs: [], loc };
    const callsHelper =
      params.length > 0 || (hash ?? null) !== null || path.original in helpers;
    if (callsHelper) {
      const helperResult: hbs.AST.SubExpression = {
        type: "SubExpression",
        path,
        params,
        hash,
        loc,
      };
      return {
        ...mustache,
        path: helperPath(ESCAPE_HELPER_RESULT_HELPER, loc),
        params: [helperResult],
        hash: noNamedArguments,
      };
    }
    const variableName: hbs.AST.StringLiteral = {
      type: "StringLiteral",
      value: path.original,
      original: path.original,
      loc,
    };
    return {
      ...mustache,
      path: helperPath(ESCAPE_VARIABLE_HELPER, loc),
      params: [path, variableName],
      hash: noNamedArguments,
    };
  }
}

class UnknownTemplateVariableError extends Error {
  constructor(readonly variableName: string) {
    super(`Unknown variable: ${variableName}`);
  }
}

function escapeWritten(
  value: unknown,
  options: Handlebars.HelperOptions,
): string {
  if (value instanceof Handlebars.SafeString) return value.toString();
  if ((value ?? null) === null) return "";
  return escapeSqlStringLiteral(String(value), options.data?.dialect);
}

const ESCAPING_HELPERS: ParsedSqlTemplate["internalHelpers"] = {
  // Handlebars strict mode doesn't cover a helper's arguments.
  [ESCAPE_VARIABLE_HELPER]: (
    value: unknown,
    variableName: string,
    options: Handlebars.HelperOptions,
  ) => {
    if (value === undefined) {
      throw new UnknownTemplateVariableError(variableName);
    }
    return escapeWritten(value, options);
  },
  [ESCAPE_HELPER_RESULT_HELPER]: escapeWritten,
};

function compileParsedSqlTemplate(
  sql: string,
  { program, internalHelpers }: ParsedSqlTemplate,
  {
    startDate,
    endDate,
    experimentId,
    templateVariables,
    customFields,
    phase,
  }: SQLVars,
  dialect?: SqlDialect,
): string {
  // If there's no end date, use a near future date by default
  // We want to use at least 24 hours in the future in case of timezone issues
  // Set hours, minutes, seconds, ms to 0 so SQL can be more easily cached
  if (!endDate) {
    const now = new Date();
    endDate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 2,
      0,
      0,
      0,
      0,
    );
  }

  // If we don't have an experimentId, fall back to using a percent sign
  // This way it can be used in a LIKE clause to match all experiment ids
  if (!experimentId) {
    experimentId = "%";
  }

  const replacements: Record<string, unknown> = {
    ...templateVariables,
    customFields: customFields || {},
    phase: { ...phase, customFields: phase?.customFields ?? {} },
    startDateUnix: "" + Math.floor(startDate.getTime() / 1000),
    startDateISO: startDate.toISOString(),
    startDate: startDate.toISOString().substr(0, 19).replace("T", " "),
    startYear: startDate.toISOString().substr(0, 4),
    startMonth: startDate.toISOString().substr(5, 2),
    startDay: startDate.toISOString().substr(8, 2),
    endDateUnix: "" + Math.floor(endDate.getTime() / 1000),
    endDateISO: endDate.toISOString(),
    endDate: endDate.toISOString().substr(0, 19).replace("T", " "),
    endYear: endDate.toISOString().substr(0, 4),
    endMonth: endDate.toISOString().substr(5, 2),
    endDay: endDate.toISOString().substr(8, 2),
    experimentId,
  };

  // Better error messages for known variables that are missing
  if (!templateVariables?.eventName && usesTemplateVariable(sql, "eventName")) {
    throw new Error(
      "Error compiling SQL template: You must set eventName first.",
    );
  }
  if (
    !templateVariables?.valueColumn &&
    usesTemplateVariable(sql, "valueColumn")
  ) {
    throw new Error(
      "Error compiling SQL template: You must set valueColumn first.",
    );
  }

  try {
    // TODO: Do sql escaping instead of html escaping for any new replacements
    const template = Handlebars.compile(program, {
      strict: true,
      noEscape: true,
      knownHelpers: Object.fromEntries(
        [...Object.keys(helpers), ...Object.keys(internalHelpers)].map(
          (helperName) => [helperName, true],
        ),
      ),
      knownHelpersOnly: true,
    });
    return template(replacements, {
      data: { dialect },
      helpers: internalHelpers,
    });
  } catch (e) {
    if (
      e instanceof UnknownTemplateVariableError ||
      e.message.includes("not defined in [object Object]")
    ) {
      const variableName =
        e instanceof UnknownTemplateVariableError
          ? e.variableName
          : e.message.match(/"(.+?)"/)[1];
      throw new Error(
        `Unknown variable: ${variableName}. Available variables: ${Object.keys(
          replacements,
        ).join(", ")}`,
      );
    }
    if (e.message.includes("unknown helper")) {
      const helperName = e.message.match(/unknown helper (\w*)/)[1];
      throw new Error(
        `Unknown helper: ${helperName}. Available helpers: ${Object.keys(
          helpers,
        ).join(", ")}`,
      );
    }
    throw new Error(`Error compiling SQL template: ${e.message}`);
  }
}

// Compiling compiled SQL again would run template syntax in its substituted values.
function withCompiledSqlPlaceholders<Part extends string>(
  compiled: Record<Part, string>,
): { placeholders: Record<Part, string>; restore: (sql: string) => string } {
  // Random, so no text in the template around it can name a placeholder.
  const prefix = `gb_compiled_sql_${randomUUID().replace(/-/g, "")}`;
  const sqlByPlaceholder = new Map<string, string>();
  const placeholders = {} as Record<Part, string>;
  for (const part of Object.keys(compiled) as Part[]) {
    placeholders[part] = `${prefix}_${sqlByPlaceholder.size}`;
    sqlByPlaceholder.set(placeholders[part], compiled[part]);
  }
  return {
    placeholders,
    // One pass, so restored SQL is never searched for placeholders itself.
    restore: (sql) =>
      sql.replace(
        new RegExp(`${prefix}_\\d+`, "g"),
        (placeholder) => sqlByPlaceholder.get(placeholder) ?? placeholder,
      ),
  };
}

// Only a `sinceQualified` population's SQL is compiled already.
export function withCompiledPopulationSqlPlaceholders(
  population: PopulationQueryInput | null,
  dialect: SqlDialect,
): {
  population: PopulationQueryInput | null;
  restore: (sql: string) => string;
} {
  if (population?.membership !== "sinceQualified") {
    return { population, restore: (sql) => sql };
  }
  const { placeholders, restore } = withCompiledSqlPlaceholders({
    exposuresSql: population.exposuresSql,
    membersSql: population.membersSql,
  });
  return {
    population: { ...population, ...placeholders },
    // The query was formatted around the placeholders, not the SQL.
    restore: (sql) => format(restore(sql), dialect.formatDialect),
  };
}

// Read-only check for SQL a person wrote that is formatted and compiled as a
// template before it runs. `dates` must be the ones it is compiled with.
export function assertReadOnlySqlTemplate(
  sql: string,
  dates: { startDate: Date; endDate: Date },
  dialect: SqlDialect,
): void {
  const rules = getSqlStringRules(dialect);
  for (const text of [
    sql,
    format(sql, dialect.formatDialect),
    compileSqlTemplate(sql, dates, dialect),
  ]) {
    assertSafeReadOnlySQL(text, rules, { maxLength: MAX_USER_SQL_LENGTH });
  }
}

// used to support different server locations (e.g. for ClickHouse)
export function getHost(
  url: string | undefined,
  port: number,
): string | undefined {
  if (!url) return undefined;
  const host = new URL(!url.match(/^https?/) ? `http://${url}` : url);
  if (!host.port && port) host.port = port + "";
  return host.origin;
}

// Recursively create list of metric denominators in order
// For example, a "step3" metric has denominator "step2", which itself has denominator "step1"
// If you pass "step3" into this, it will return ["step1","step2","step3"]
export function expandDenominatorMetrics(
  metric: string,
  map: Map<string, { denominator?: string }>,
  visited?: Set<string>,
): string[] {
  visited = visited || new Set();
  const m = map.get(metric);
  if (!m) return [];
  if (visited.has(metric)) return [];

  visited.add(metric);
  if (!m.denominator) return [metric];
  return [...expandDenominatorMetrics(m.denominator, map, visited), metric];
}

// replace COUNT(*) with COUNT(${col}) to prevent counting null rows in some locations
export function replaceCountStar(aggregation: string, col: string) {
  return aggregation.replace(/count\(\s*\*\s*\)/gi, `COUNT(${col})`);
}

function isJSON(str: string) {
  // Only match objects
  if (!str?.startsWith("{")) return false;

  try {
    JSON.parse(str);
    return true;
  } catch (e) {
    return false;
  }
}

function getJSONFieldType(value: unknown): FactTableColumnType {
  return typeof value === "string"
    ? value.match(/^[0-9]{4}-[0-9]{2}-[0-9]{2}($|[ T])/)
      ? "date"
      : "string"
    : typeof value === "number"
      ? "number"
      : typeof value === "boolean"
        ? "boolean"
        : "other";
}

const MAX_JSON_FIELDS = 50;
const MAX_JSON_FIELD_DEPTH = 3;

function getJSONFields(testValues: unknown[]): JSONColumnFields {
  const fields: JSONColumnFields = {};

  // Nested objects become dotted paths (`address.city`), which every dialect's
  // jsonExtract resolves.
  const addFields = (
    obj: Record<string, unknown>,
    prefix: string,
    depth: number,
  ) => {
    Object.entries(obj).forEach(([key, value]) => {
      const path = prefix + key;
      if (value === null || value === undefined) return;
      if (value.constructor === Object && depth < MAX_JSON_FIELD_DEPTH) {
        addFields(value as Record<string, unknown>, `${path}.`, depth + 1);
        return;
      }
      if (fields[path]) return;
      if (Object.keys(fields).length > MAX_JSON_FIELDS) return;
      fields[path] = { datatype: getJSONFieldType(value) };
    });
  };

  testValues.forEach((str) => {
    if (typeof str !== "string") return;
    try {
      const obj = JSON.parse(str);
      if (obj?.constructor === Object) addFields(obj, "", 1);
    } catch (e) {
      // Skip value
    }
  });

  return fields;
}

export function columnNamesMatch(
  a: string,
  b: string,
  caseSensitive = false,
): boolean {
  return caseSensitive ? a === b : a.toLowerCase() === b.toLowerCase();
}

// Map values are never undefined, so undefined means the key is absent.
export function getColumnByName<T>(
  map: Map<string, T>,
  name: string,
  caseSensitive = false,
): T | undefined {
  const direct = map.get(name);
  if (direct !== undefined || caseSensitive) {
    return direct;
  }
  const lower = name.toLowerCase();
  for (const [key, value] of map) {
    if (key.toLowerCase() === lower) {
      return value;
    }
  }
  return undefined;
}

export type DetectedJSONFields = {
  fields: JSONColumnFields;
  source: "querySchema" | "sampledValues";
};

/**
 * Merge freshly-detected JSON sub-fields into the persisted set, preferring the
 * existing entry when a field is already present. Fields supplied by query
 * schema metadata follow the integration's SQL identifier casing rules. Fields
 * inferred from JSON values use exact key matching.
 */
export function mergeJsonFields(
  existing: JSONColumnFields | undefined,
  incoming: DetectedJSONFields,
  columnNamesAreCaseSensitive: boolean,
): { fields: JSONColumnFields; changed: boolean } {
  const fields: JSONColumnFields = { ...existing };
  const presentNames = Object.keys(fields);
  // Keys sampled from JSON values are literally case-sensitive; fields from
  // schema metadata follow the integration's identifier casing rule.
  const caseSensitive =
    incoming.source === "sampledValues" || columnNamesAreCaseSensitive;
  let changed = false;
  for (const name of Object.keys(incoming.fields)) {
    if (!presentNames.some((p) => columnNamesMatch(p, name, caseSensitive))) {
      fields[name] = incoming.fields[name];
      presentNames.push(name);
      changed = true;
    }
  }
  return { fields, changed };
}

export function determineColumnTypes(
  rows: Record<string, unknown>[],
  typeMap: Map<string, FactTableColumnType>,
): {
  column: string;
  datatype: FactTableColumnType;
  jsonFields?: JSONColumnFields;
}[] {
  if (!rows || !rows[0]) return [];
  const cols = Object.keys(rows[0]);

  const columns: {
    column: string;
    datatype: FactTableColumnType;
    jsonFields?: JSONColumnFields;
  }[] = [];

  cols.forEach((col) => {
    const testValues = rows
      .map((row) => row[col])
      .filter((val) => val !== null && val !== undefined);
    const testValue = testValues[0];

    const colType = typeMap.get(col);
    const shouldAttemptInference =
      colType === undefined ||
      colType === "" ||
      (colType === "string" &&
        typeof testValue === "string" &&
        isJSON(testValue));

    if (!shouldAttemptInference) {
      return;
    } else if (typeof testValue === "string" && isJSON(testValue)) {
      // Use all test values to determine JSON fields
      columns.push({
        column: col,
        datatype: "json",
        jsonFields: getJSONFields(testValues),
      });
    } else if (testValue && testValue?.constructor === Object) {
      // Use all test values to determine JSON fields
      columns.push({
        column: col,
        datatype: "json",
        jsonFields: getJSONFields(testValues.map((v) => JSON.stringify(v))),
      });
    } else if (testValue !== undefined) {
      columns.push({
        column: col,
        datatype:
          typeof testValue === "string"
            ? testValue.match(/^[0-9]{4}-[0-9]{2}-[0-9]{2}($|[ T])/)
              ? "date"
              : "string"
            : typeof testValue === "number"
              ? "number"
              : typeof testValue === "boolean"
                ? "boolean"
                : testValue && testValue instanceof Date
                  ? "date"
                  : "other",
      });
    } else {
      columns.push({
        column: col,
        datatype: "",
      });
    }
  });

  return columns;
}
