import type {
  FeatureUsageQuery,
  FeatureUsageQueryColumnMapping,
} from "shared/types/datasource";
import type { SqlDialect, UnquotedIdentifierFold } from "shared/types/sql";
import { quoteIdentifier } from "../sql";
import { findMappedColumnsNeedingQuotes } from "./exposure-queries";
import { isEventForwarderManaged } from "./event-forwarder-datasource";

type WithColumnMapping = { columnMapping?: FeatureUsageQueryColumnMapping };
type WithColumns = Pick<FeatureUsageQuery, "columns">;

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * An identifier column can be a field inside a JSON column, written
 * `root.field`, like fact tables. Only one level is supported for now.
 */
export function splitFeatureUsageJsonField(
  column: string,
): { root: string; field: string } | null {
  const [root, field, ...rest] = column.split(".");
  return field !== undefined && !rest.length ? { root, field } : null;
}

/**
 * Column types a JSON field can be read from. Text counts too, since every
 * warehouse's JSON extraction accepts text that holds JSON.
 */
export const FEATURE_USAGE_JSON_ROOT_TYPES = ["json", "string", ""];

// Unknown when the query's columns weren't stored, like queries saved by the API
const canHoldJson = (query: WithColumns, column: string) =>
  !query.columns ||
  query.columns.some(
    (c) =>
      c.column === column && FEATURE_USAGE_JSON_ROOT_TYPES.includes(c.datatype),
  );

// The mapping key for each optional column a query can return
const RETURNED_COLUMN_MAPPING_KEYS = {
  environment: "environmentColumn",
  value: "valueColumn",
  source: "sourceColumn",
  rule_id: "ruleIdColumn",
} as const;

export type FeatureUsageReturnedRole =
  keyof typeof RETURNED_COLUMN_MAPPING_KEYS;

/**
 * The column the query returns for an optional role: the mapped column, the
 * standard name for an Event Forwarder, or a stored column with the standard
 * name in any case, as it was stored. Null when the columns weren't stored,
 * like queries saved before columns were, so SQL never reads a column that
 * may not exist.
 */
export function getFeatureUsageReturnedColumn(
  query: WithColumnMapping & WithColumns & Pick<FeatureUsageQuery, "managedBy">,
  role: FeatureUsageReturnedRole,
  dialect?: Pick<SqlDialect, "unquotedIdentifierFold" | "identifierQuote">,
): string | null {
  const mapped = query.columnMapping?.[RETURNED_COLUMN_MAPPING_KEYS[role]];
  if (mapped) return mapped;
  if (isEventForwarderManaged(query)) return role;
  const stored = query.columns?.find(
    (c) => c.column.toLowerCase() === role,
  )?.column;
  if (!stored) return null;
  // On a warehouse that folds unquoted names to lowercase, a capital letter
  // means the user's SQL quoted the name, so it has to be quoted to match
  return dialect?.unquotedIdentifierFold === "lower" && stored !== role
    ? quoteIdentifier(stored, dialect.identifierQuote)
    : stored;
}

/** Whether the query returns an optional column. */
export function featureUsageQueryReturnsColumn(
  query: WithColumnMapping & WithColumns & Pick<FeatureUsageQuery, "managedBy">,
  role: FeatureUsageReturnedRole,
): boolean {
  return getFeatureUsageReturnedColumn(query, role) !== null;
}

/**
 * The warehouse's type for a column, for choosing SQL casts. JSON text in a
 * string column is still a string there.
 */
export function getFeatureUsageColumnType(
  query: WithColumns,
  column: string,
): string | undefined {
  const stored = query.columns?.find((c) => c.column === column);
  return stored?.warehouseType ?? stored?.datatype;
}

/** The column a mapped identifier reads from: the JSON column for a field. */
const getRootColumn = (column: string) =>
  column.includes(".") ? column.split(".")[0] : column;

// An unset mapping falls back to the standard name, so SQL that aliases its
// columns to those names needs no mapping.
export function getFeatureUsageTimestampColumn(
  query: WithColumnMapping,
): string {
  return query.columnMapping?.timestampColumn || "timestamp";
}

export function getFeatureUsageFeatureKeyColumn(
  query: WithColumnMapping,
): string {
  return query.columnMapping?.featureKeyColumn || "feature_key";
}

export function getFeatureUsageEnvironmentColumn(
  query: WithColumnMapping,
): string {
  return query.columnMapping?.environmentColumn || "environment";
}

export function getFeatureUsageValueColumn(query: WithColumnMapping): string {
  return query.columnMapping?.valueColumn || "value";
}

export function getFeatureUsageRuleIdColumn(query: WithColumnMapping): string {
  return query.columnMapping?.ruleIdColumn || "rule_id";
}

export function getFeatureUsageVariationIdColumn(
  query: WithColumnMapping,
): string {
  return query.columnMapping?.variationIdColumn || "variation_id";
}

export function getFeatureUsageSourceColumn(query: WithColumnMapping): string {
  return query.columnMapping?.sourceColumn || "source";
}

export function getFeatureUsageAttributesColumn(
  query: WithColumnMapping,
): string {
  return query.columnMapping?.attributesColumn || "attributes";
}

export function getFeatureUsageIdentifierColumn(
  query: WithColumnMapping,
  identifierType: string,
): string {
  return query.columnMapping?.userIdColumns?.[identifierType] || identifierType;
}

/**
 * The JSON field an identifier type is mapped to, if any. A dot in an
 * unmapped type's own name, like an Event Forwarder's `user.id`, is part of
 * the column name, not a JSON path.
 */
export function getFeatureUsageIdentifierJsonField(
  query: WithColumnMapping,
  identifierType: string,
): { root: string; field: string } | null {
  const mapped = query.columnMapping?.userIdColumns?.[identifierType];
  return mapped && mapped !== identifierType
    ? splitFeatureUsageJsonField(mapped)
    : null;
}

/**
 * Columns a saved query must return: the required ones, every column it maps,
 * and one per identifier type it declares.
 */
export function getFeatureUsageRequiredColumns(
  query: Pick<FeatureUsageQuery, "columnMapping" | "userIdTypes">,
): string[] {
  const mapping = query.columnMapping ?? {};
  return [
    ...new Set([
      getFeatureUsageTimestampColumn(query),
      getFeatureUsageFeatureKeyColumn(query),
      ...[
        mapping.environmentColumn,
        mapping.valueColumn,
        mapping.ruleIdColumn,
        mapping.variationIdColumn,
        mapping.sourceColumn,
        mapping.attributesColumn,
      ].filter((c): c is string => !!c),
      ...(query.userIdTypes ?? []).map(
        (type) =>
          getFeatureUsageIdentifierJsonField(query, type)?.root ??
          getFeatureUsageIdentifierColumn(query, type),
      ),
    ]),
  ];
}

export function findFeatureUsageColumnsNeedingQuotes(
  query: WithColumnMapping,
  fold: UnquotedIdentifierFold | undefined,
): string[] {
  const mapping = query.columnMapping ?? {};
  return findMappedColumnsNeedingQuotes(
    [
      mapping.timestampColumn,
      mapping.featureKeyColumn,
      mapping.environmentColumn,
      mapping.valueColumn,
      mapping.ruleIdColumn,
      mapping.variationIdColumn,
      mapping.sourceColumn,
      mapping.attributesColumn,
      // A JSON field's root is a column; the field itself is checked by
      // getFeatureUsageJsonFieldError
      ...Object.values(mapping.userIdColumns ?? {}).map(getRootColumn),
    ],
    fold,
  );
}

/**
 * Why a mapped JSON field can't be used, like validateColumnMappingTargets for
 * fact tables: one level, plain names, and a root that can hold JSON.
 */
export function getFeatureUsageJsonFieldError(
  query: WithColumnMapping & WithColumns,
): string | null {
  for (const [type, column] of Object.entries(
    query.columnMapping?.userIdColumns ?? {},
  )) {
    // Mapped to its own name, a dotted type is a column, not a JSON field
    if (!column.includes(".") || column === type) continue;
    const parts = splitFeatureUsageJsonField(column);
    if (!parts) {
      return `The ${type} identifier "${column}" goes more than one level into a JSON column. Only one level, like "attributes.${type}", is supported.`;
    }
    if (!PLAIN_NAME.test(parts.root) || !PLAIN_NAME.test(parts.field)) {
      return `The ${type} identifier "${column}" must be a JSON column and a field name made of letters, numbers and underscores.`;
    }
    if (!canHoldJson(query, parts.root)) {
      return `The ${type} identifier "${column}" reads a field from "${parts.root}", which isn't a JSON or text column.`;
    }
  }
  return null;
}

/**
 * SQL that reads an identifier, extracting a JSON field with the warehouse's
 * syntax when it's mapped to one, like getColumnExpression for fact tables.
 */
export function getFeatureUsageIdentifierExpression(
  query: WithColumnMapping & WithColumns,
  identifierType: string,
  dialect: Pick<SqlDialect, "jsonExtract">,
  alias = "",
): string {
  const column = getFeatureUsageIdentifierColumn(query, identifierType);
  const prefix = alias ? `${alias}.` : "";
  const parts = getFeatureUsageIdentifierJsonField(query, identifierType);
  if (parts) {
    return dialect.jsonExtract(`${prefix}${parts.root}`, parts.field, false);
  }
  return `${prefix}${column}`;
}

/**
 * Whether a table needs no column mapping from the user: the timestamp and
 * feature key use their standard names, and so does every other standard
 * column the table has. `roleColumns` holds the column matched to each role,
 * keyed by the role's standard name.
 */
export function isStandardFeatureUsageTable(
  roleColumns: Record<string, string | undefined>,
): boolean {
  if (roleColumns.timestamp !== "timestamp") return false;
  if (roleColumns.feature_key !== "feature_key") return false;
  return Object.entries(roleColumns).every(
    ([role, column]) => !column || column === role,
  );
}
