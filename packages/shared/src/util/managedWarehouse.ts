import type {
  DataSourceInterface,
  DataSourceSettings,
  ExposureQuery,
  FeatureUsageQuery,
  GrowthbookClickhouseSettings,
  MaterializedColumn,
  TypedAttributeColumn,
  UserIdType,
} from "shared/types/datasource";
import type {
  SDKAttributeSchema,
  SDKAttributeType,
} from "shared/types/organization";
import type {
  FactTableColumnType,
  JSONColumnFields,
} from "shared/types/fact-table";
import {
  MANAGED_WAREHOUSE_EVENTS_FACT_TABLE_ID,
  MANAGED_WAREHOUSE_MAX_TOP_VALUES_LOOKBACK_DAYS,
} from "../constants";

/**
 * Managed Warehouse derived tables that can be recreated using the license
 * server's `recreate-tables`. `session_replay` covers the session replay table
 * and view.
 */
export const MANAGED_WAREHOUSE_RECREATABLE_TABLES = [
  "events",
  "experiment_views",
  "feature_usage",
  "session_replay",
] as const;
export type ManagedWarehouseRecreatableTable =
  (typeof MANAGED_WAREHOUSE_RECREATABLE_TABLES)[number];

/** Docs: Managed Warehouse — sending events */
export const MANAGED_WAREHOUSE_SENDING_EVENTS_DOC_URL =
  "https://docs.growthbook.io/app/managed-warehouse#sending-events";

export const MANAGED_WAREHOUSE_NO_EVENTS_MESSAGE =
  "No events have been sent to your data warehouse yet.";

/** Returned in API `error` fields so the front-end can show the managed-warehouse docs callout. */
export const MANAGED_WAREHOUSE_PENDING_ERROR_CODE =
  "managed_warehouse_pending" as const;

export class ManagedWarehousePendingError extends Error {
  readonly code: typeof MANAGED_WAREHOUSE_PENDING_ERROR_CODE =
    MANAGED_WAREHOUSE_PENDING_ERROR_CODE;

  constructor() {
    super(MANAGED_WAREHOUSE_PENDING_ERROR_CODE);
    this.name = "ManagedWarehousePendingError";
    Object.setPrototypeOf(this, ManagedWarehousePendingError.prototype);
  }
}

export function isManagedWarehousePendingQueryError(
  message: string | null | undefined,
): boolean {
  if (message == null || message === "") return false;
  return message.includes(MANAGED_WAREHOUSE_PENDING_ERROR_CODE);
}

export const MANAGED_WAREHOUSE_OUT_OF_MEMORY_ERROR_CODE =
  "managed_warehouse_out_of_memory" as const;
export const MANAGED_WAREHOUSE_OUT_OF_MEMORY_MESSAGE =
  "The Managed Warehouse ran out of memory running this query. Filter to fewer rows or simplify joins, then run it again.";

export class ManagedWarehouseOutOfMemoryError extends Error {
  readonly code: typeof MANAGED_WAREHOUSE_OUT_OF_MEMORY_ERROR_CODE =
    MANAGED_WAREHOUSE_OUT_OF_MEMORY_ERROR_CODE;

  constructor() {
    super(MANAGED_WAREHOUSE_OUT_OF_MEMORY_MESSAGE);
    this.name = "ManagedWarehouseOutOfMemoryError";
    Object.setPrototypeOf(this, ManagedWarehouseOutOfMemoryError.prototype);
  }
}

export function isManagedWarehouseOutOfMemoryQueryError(
  message: string | null | undefined,
): boolean {
  if (message == null || message === "") return false;
  return (
    message.includes(MANAGED_WAREHOUSE_OUT_OF_MEMORY_MESSAGE) ||
    // Saved query errors can still hold the bare code
    message.includes(MANAGED_WAREHOUSE_OUT_OF_MEMORY_ERROR_CODE)
  );
}

/**
 * Information schema and other APIs may persist a legacy long message, the
 * stable pending code, or the no-events sentence alone — use this to show the
 * managed-warehouse docs callout instead of raw error text.
 */
export function isManagedWarehouseNoEventsGuidanceMessage(
  message: string | null | undefined,
): boolean {
  if (message == null || message === "") return false;
  if (isManagedWarehousePendingQueryError(message)) return true;
  if (message.includes(MANAGED_WAREHOUSE_NO_EVENTS_MESSAGE)) return true;
  return message.includes(MANAGED_WAREHOUSE_SENDING_EVENTS_DOC_URL);
}

/** Normalize thrown errors for JSON `error` fields on query responses. */
export function formatQueryExecutionErrorForApi(e: unknown): string {
  if (e instanceof ManagedWarehousePendingError) {
    return MANAGED_WAREHOUSE_PENDING_ERROR_CODE;
  }
  if (
    e instanceof Error &&
    e.message === MANAGED_WAREHOUSE_PENDING_ERROR_CODE
  ) {
    return MANAGED_WAREHOUSE_PENDING_ERROR_CODE;
  }
  return e instanceof Error ? e.message : String(e);
}

/**
 * Managed Warehouse is backed by the growthbook_clickhouse datasource type.
 * Because GrowthBook owns the warehouse compute, we enable query optimizations
 * (e.g. multi-metric queries) for it even on non-enterprise plans.
 */
export function isManagedWarehouse(
  datasource: Pick<DataSourceInterface, "type">,
): boolean {
  return datasource.type === "growthbook_clickhouse";
}

export function limitTopValuesLookbackDays(
  datasource: Pick<DataSourceInterface, "type">,
  days: number,
): number {
  return isManagedWarehouse(datasource)
    ? Math.min(days, MANAGED_WAREHOUSE_MAX_TOP_VALUES_LOOKBACK_DAYS)
    : days;
}

/**
 * Managed Warehouse rows created before provisioning was deferred will not
 * have this flag; treat them as provisioned.
 */
export function isManagedWarehouseAwaitingProvisioning(
  datasource: Pick<DataSourceInterface, "type" | "settings">,
): boolean {
  if (!isManagedWarehouse(datasource)) {
    return false;
  }
  const settings = datasource.settings as {
    hasBeenProvisioned?: boolean;
  };
  return settings?.hasBeenProvisioned === false;
}

// Managed Warehouse JSON-columns model (replaces materialized columns). Per-org
// tables carry the SDK's standard fields as real columns plus `attributes` /
// `properties` JSON columns. Identifiers come from `hashAttribute` attributes:
// user_id/device_id are always present; custom ones are aliased out of `attributes`.

/** Name of the per-org events table the managed-warehouse fact table reads. */
export const MANAGED_WAREHOUSE_EVENTS_TABLE = "events";
/** Name of the per-org table that holds Feature Evaluated events. */
export const MANAGED_WAREHOUSE_FEATURE_USAGE_TABLE = "feature_usage";
/** Name of the per-org table that holds Experiment Viewed events. */
export const MANAGED_WAREHOUSE_EXPERIMENT_VIEWS_TABLE = "experiment_views";
/** Fact-table / per-org column holding the user attribute context (context_json) as JSON. */
export const MANAGED_WAREHOUSE_ATTRIBUTES_COLUMN = "attributes";

/** The `id` attribute as its own identifier (schema-derived warehouses only). */
export const MANAGED_WAREHOUSE_ID_IDENTIFIER = "id";

/** Built-in identity columns: always present, and identifiers on older warehouses. */
export const MANAGED_WAREHOUSE_BUILTIN_IDENTIFIERS = [
  "user_id",
  "device_id",
] as const;

// Attribute keys the SDK folds into user_id/device_id (see parseAttributes in
// sdk-js growthbook-tracking.ts), so a hashAttribute on one isn't a custom identifier.
const BUILTIN_IDENTIFIER_ATTRIBUTE_KEYS = new Set([
  "user_id",
  "device_id",
  "anonymous_id",
  "id",
]);

// Attribute keys the SDK extracts to dedicated top-level columns (so they're not
// inside `attributes`); a custom identifier must not be one. Mirrors parseAttributes.
const RESERVED_TOP_LEVEL_ATTRIBUTE_KEYS = new Set([
  ...BUILTIN_IDENTIFIER_ATTRIBUTE_KEYS,
  "page_id",
  "session_id",
  "utmCampaign",
  "utmContent",
  "utmMedium",
  "utmSource",
  "utmTerm",
  "pageTitle",
]);

// Reserved keys extracted to a same-named top-level column; as identifiers
// they're read from that column rather than aliased out of `attributes`.
const PHYSICAL_IDENTIFIER_ATTRIBUTE_KEYS = new Set(["page_id", "session_id"]);

// Default exposure-query dimensions; all always-present top-level columns.
export const MANAGED_WAREHOUSE_DEFAULT_DIMENSIONS = [
  "geo_country",
  "ua_browser",
  "ua_os",
  "ua_device_type",
  "utm_source",
  "utm_medium",
  "utm_campaign",
];

// Column names emitted by `SELECT *` on the per-org tables. A custom identifier
// alias must not collide with one, else `SELECT *, attributes.x AS x` duplicates a
// column and ClickHouse rejects the query. Keep in sync with the license server.
export const MANAGED_WAREHOUSE_RESERVED_COLUMN_NAMES = new Set(
  [
    // Base event columns + JSON columns
    "timestamp",
    "client_key",
    "event_name",
    "properties",
    "attributes",
    // Remaining always-written columns
    "environment",
    "sdk_language",
    "sdk_version",
    "event_uuid",
    "ip",
    // Standard top-level fields (SDK + ingestor enrichment)
    "user_id",
    "device_id",
    "page_id",
    "session_id",
    "page_title",
    "url",
    "url_path",
    "url_host",
    "url_query",
    "url_fragment",
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "geo_country",
    "geo_city",
    "geo_lat",
    "geo_lon",
    "ua",
    "ua_browser",
    "ua_os",
    "ua_device_type",
    // Derived columns on experiment_views / feature_usage
    "experiment_id",
    "variation_id",
    "feature",
    "revision",
    "source",
    "value",
    "ruleid",
    "variationid",
  ].map((c) => c.toLowerCase()),
);

/** Array-typed attributes can't be scalar string/number join keys. */
const ARRAY_ATTRIBUTE_DATATYPES = new Set([
  "string[]",
  "number[]",
  "secureString[]",
]);

// Custom identifiers: hashAttribute attributes stored inside `attributes` JSON.
// The property name doubles as the JSON path, the alias, and the userIdType.
// Custom (JSON-sourced) identifiers aliased out to top-level join columns: the org's
// hashAttributes plus any `extraIdentifiers` preserved from a legacy migration. The
// same exclusions apply to both (built-in/reserved-collision names, array types) so a
// preserved identifier can't produce duplicate or non-scalar SELECT columns.
export function getManagedWarehouseCustomIdentifiers(
  attributeSchema: SDKAttributeSchema | undefined,
  extraIdentifiers: string[] = [],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const consider = (property: string, isArray: boolean) => {
    // Folds into a built-in identity column (user_id / device_id).
    if (RESERVED_TOP_LEVEL_ATTRIBUTE_KEYS.has(property)) return;
    // Would collide with a real column emitted by `SELECT *`.
    if (MANAGED_WAREHOUSE_RESERVED_COLUMN_NAMES.has(property.toLowerCase()))
      return;
    // Arrays can't be scalar join keys.
    if (isArray) return;
    if (seen.has(property)) return;
    seen.add(property);
    out.push(property);
  };
  for (const a of attributeSchema || []) {
    if (!a.hashAttribute || a.archived) continue;
    consider(a.property, ARRAY_ATTRIBUTE_DATATYPES.has(a.datatype));
  }
  for (const property of extraIdentifiers) {
    // Preserved legacy identifiers are scalar by construction (legacy identifier
    // materialized columns were never arrays).
    consider(property, false);
  }
  // Sort for deterministic SQL (stable across attribute-schema reordering).
  out.sort();
  return out;
}

/** hashAttribute attributes backed by an existing top-level column (e.g. `session_id`). */
export function getManagedWarehousePhysicalIdentifiers(
  attributeSchema: SDKAttributeSchema | undefined,
): string[] {
  const out = new Set<string>();
  for (const a of attributeSchema || []) {
    if (!a.hashAttribute || a.archived) continue;
    if (PHYSICAL_IDENTIFIER_ATTRIBUTE_KEYS.has(a.property)) out.add(a.property);
  }
  return [...out].sort();
}

/** Map an SDK attribute datatype to the fact-table column type used for JSON fields. */
function attributeDatatypeToFactColumnType(
  datatype: SDKAttributeType,
): FactTableColumnType {
  switch (datatype) {
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "string[]":
    case "number[]":
    case "secureString[]":
      return "other";
    case "string":
    case "enum":
    case "secureString":
    default:
      // string, secureString, enum, "" — all treated as string.
      return "string";
  }
}

// Non-identifier attributes that live inside the `attributes` JSON column,
// exposed as `attributes.<field>` pseudo-columns (with the attribute's declared
// type) so they're discoverable without being materialized. Identifiers and
// reserved keys are aliased/extracted to top-level columns, so they're excluded.
export function getManagedWarehouseAttributesJsonFields(
  attributeSchema: SDKAttributeSchema | undefined,
  extraIdentifiers: string[] = [],
): JSONColumnFields {
  const identifiers = new Set(
    getManagedWarehouseCustomIdentifiers(attributeSchema, extraIdentifiers),
  );
  const fields: JSONColumnFields = {};
  for (const a of attributeSchema || []) {
    if (a.archived) continue;
    // Extracted by the SDK to a dedicated top-level column (not in `attributes`).
    if (RESERVED_TOP_LEVEL_ATTRIBUTE_KEYS.has(a.property)) continue;
    // Collides with a real top-level column; prefer that column.
    if (MANAGED_WAREHOUSE_RESERVED_COLUMN_NAMES.has(a.property.toLowerCase()))
      continue;
    // Aliased out to a top-level identifier column.
    if (identifiers.has(a.property)) continue;
    fields[a.property] = {
      datatype: attributeDatatypeToFactColumnType(a.datatype),
    };
  }
  return fields;
}

/**
 * Attributes to expose as typed `attributes.<property>` ALIAS columns on the
 * per-org JSON tables: everything the SDK actually stores inside the
 * `attributes` JSON column — i.e. all non-archived attributes except the keys
 * the SDK extracts to dedicated top-level columns. Identifiers and preserved
 * legacy dimensions are included (their top-level aliases only exist in
 * fact-table SQL, not on the physical tables that SQL Explorer queries).
 * Dotted names can't collide with real columns, so no reserved-name filtering
 * is needed. Sorted for determinism.
 *
 * Identifiers are always typed "string" regardless of declared datatype: they
 * are exact-value join keys, and a Float64 ALIAS would silently lose precision
 * on integer IDs above 2^53 while the fact-table SQL casts the same path to
 * Nullable(String).
 */
export function getManagedWarehouseTypedAttributeColumns(
  attributeSchema: SDKAttributeSchema | undefined,
  extraIdentifiers: string[] = [],
  migratedColumns: MaterializedColumn[] = [],
): TypedAttributeColumn[] {
  const identifiers = new Set(
    getManagedWarehouseCustomIdentifiers(attributeSchema, extraIdentifiers),
  );
  const out = new Map<string, TypedAttributeColumn>();
  for (const a of attributeSchema || []) {
    if (a.archived) continue;
    if (RESERVED_TOP_LEVEL_ATTRIBUTE_KEYS.has(a.property)) continue;
    out.set(a.property, {
      property: a.property,
      datatype:
        a.datatype === "number" && !identifiers.has(a.property)
          ? "number"
          : "string",
    });
  }
  // Preserved legacy identifiers may be gone from the schema but still queried.
  for (const property of extraIdentifiers) {
    if (RESERVED_TOP_LEVEL_ATTRIBUTE_KEYS.has(property)) continue;
    if (!out.has(property)) {
      out.set(property, { property, datatype: "string" });
    }
  }
  // Preserved legacy dimensions, typed like their fact-table alias
  // (toFloat64OrNull for numbers, Nullable(String) otherwise).
  for (const col of migratedColumns) {
    if (RESERVED_TOP_LEVEL_ATTRIBUTE_KEYS.has(col.sourceField)) continue;
    if (!out.has(col.sourceField)) {
      out.set(col.sourceField, {
        property: col.sourceField,
        datatype: col.datatype === "number" ? "number" : "string",
      });
    }
  }
  return [...out.values()].sort((a, b) =>
    a.property < b.property ? -1 : a.property > b.property ? 1 : 0,
  );
}

/**
 * Identity identifiers to offer, in the slot the built-ins occupy.
 *
 * Warehouses without `identifiersFromAttributes` always get both built-ins,
 * with `id` folded into one of them. Warehouses with it follow the attribute
 * schema: `user_id` / `device_id` appear when a hash attribute folds into them,
 * an `id` hash attribute is its own `id` identifier, and built-ins preserved in
 * `migratedIdentifiers` are kept last so existing references keep resolving.
 */
export function getManagedWarehouseBuiltinIdentifiers(
  settings: Pick<
    GrowthbookClickhouseSettings,
    "identifiersFromAttributes" | "migratedIdentifiers"
  >,
  attributeSchema: SDKAttributeSchema | undefined,
): string[] {
  if (!settings.identifiersFromAttributes) {
    return [...MANAGED_WAREHOUSE_BUILTIN_IDENTIFIERS];
  }
  const hash = new Set(
    (attributeSchema || [])
      .filter((a) => a.hashAttribute && !a.archived)
      .map((a) => a.property),
  );
  const mapped = MANAGED_WAREHOUSE_BUILTIN_IDENTIFIERS.filter(
    (b) => hash.has(b) || (b === "device_id" && hash.has("anonymous_id")),
  );
  const preserved = new Set(settings.migratedIdentifiers || []);
  return [
    ...mapped,
    ...(hash.has(MANAGED_WAREHOUSE_ID_IDENTIFIER)
      ? [MANAGED_WAREHOUSE_ID_IDENTIFIER]
      : []),
    ...MANAGED_WAREHOUSE_BUILTIN_IDENTIFIERS.filter(
      (b) => !mapped.includes(b) && preserved.has(b),
    ),
  ];
}

/** Built-ins an older warehouse lists that schema-derived identifiers would drop. */
export function getManagedWarehouseUnmappedBuiltinIdentifiers(
  settings: Pick<GrowthbookClickhouseSettings, "identifiersFromAttributes">,
  attributeSchema: SDKAttributeSchema | undefined,
): string[] {
  if (settings.identifiersFromAttributes) return [];
  const mapped = getManagedWarehouseBuiltinIdentifiers(
    { identifiersFromAttributes: true },
    attributeSchema,
  );
  return MANAGED_WAREHOUSE_BUILTIN_IDENTIFIERS.filter(
    (b) => !mapped.includes(b),
  );
}

// Identifiers aliased into the SELECT list: custom ones, plus `id` when the
// warehouse treats it as its own identifier.
function getAliasedIdentifiers(
  attributeSchema: SDKAttributeSchema | undefined,
  extraIdentifiers: string[],
  builtinIdentifiers: readonly string[] | undefined,
): string[] {
  const custom = getManagedWarehouseCustomIdentifiers(
    attributeSchema,
    extraIdentifiers,
  );
  return builtinIdentifiers?.includes(MANAGED_WAREHOUSE_ID_IDENTIFIER)
    ? [MANAGED_WAREHOUSE_ID_IDENTIFIER, ...custom]
    : custom;
}

/** Full identifier/userIdType list: built-in + physical identity columns + custom JSON identifiers. */
export function getManagedWarehouseUserIdTypes(
  attributeSchema: SDKAttributeSchema | undefined,
  extraIdentifiers: string[] = [],
  builtinIdentifiers: readonly string[] = MANAGED_WAREHOUSE_BUILTIN_IDENTIFIERS,
): string[] {
  const identifiers = [
    ...builtinIdentifiers,
    ...getManagedWarehousePhysicalIdentifiers(attributeSchema),
    ...getManagedWarehouseCustomIdentifiers(attributeSchema, extraIdentifiers),
  ];
  // An org with no hash attributes still needs one identifier to analyze on.
  return identifiers.length ? identifiers : ["device_id"];
}

/** userIdTypes shaped for DataSourceSettings (with empty descriptions). */
export function getManagedWarehouseUserIdTypeSettings(
  attributeSchema: SDKAttributeSchema | undefined,
  extraIdentifiers: string[] = [],
  builtinIdentifiers?: readonly string[],
): UserIdType[] {
  return getManagedWarehouseUserIdTypes(
    attributeSchema,
    extraIdentifiers,
    builtinIdentifiers,
  ).map((userIdType) => ({
    userIdType,
    description: "",
  }));
}

// Built-in identifier folding for JSON-column warehouses, mirroring
// parseAttributes in the growthbook-tracking SDK plugin: the `user_id` attribute
// maps to the `user_id` column; `device_id`, `anonymous_id`, and `id` all map to
// the `device_id` column. Any other attribute is a custom identifier whose column
// name equals the attribute property.
const BUILTIN_ATTRIBUTE_TO_IDENTIFIER: Record<string, string> = {
  user_id: "user_id",
  device_id: "device_id",
  anonymous_id: "device_id",
  id: "device_id",
};

// Resolve the managed-warehouse identifier column (which doubles as the exposure
// query's userIdType) that a hash attribute maps to: built-ins fold per
// BUILTIN_ATTRIBUTE_TO_IDENTIFIER and any other attribute is a custom identifier
// named after the property.
export function getManagedWarehouseIdentifierForAttribute({
  settings,
  attribute,
}: {
  settings: GrowthbookClickhouseSettings;
  attribute: string;
}): string {
  // `id` is its own identifier only where the warehouse lists it; otherwise it
  // folds into device_id like the tracking plugin does.
  if (
    attribute === MANAGED_WAREHOUSE_ID_IDENTIFIER &&
    (settings.userIdTypes || []).some(
      (u) => u.userIdType === MANAGED_WAREHOUSE_ID_IDENTIFIER,
    )
  ) {
    return MANAGED_WAREHOUSE_ID_IDENTIFIER;
  }
  return BUILTIN_ATTRIBUTE_TO_IDENTIFIER[attribute] ?? attribute;
}

// Hash attribute -> identifier column for every attribute that maps to one, so
// managed warehouses can stand in for userIdType.attributes links, which they
// don't populate.
export function getManagedWarehouseAttributeIdentifierMap(
  settings: GrowthbookClickhouseSettings,
): Map<string, string> {
  const attributes = new Set([
    ...Object.keys(BUILTIN_ATTRIBUTE_TO_IDENTIFIER),
    ...(settings.userIdTypes || []).map((u) => u.userIdType),
  ]);
  const map = new Map<string, string>();
  for (const attribute of attributes) {
    const identifier = getManagedWarehouseIdentifierForAttribute({
      settings,
      attribute,
    });
    if (identifier) map.set(attribute, identifier);
  }
  return map;
}

/**
 * The identifier types linked to an attribute on a Data Source. Managed
 * warehouses don't fill userIdType.attributes, so they link by their fixed
 * attribute -> identifier mapping instead.
 */
export function getDataSourceUserIdTypesForAttribute(
  datasource: Pick<DataSourceInterface, "type" | "settings">,
  attribute: string,
): string[] {
  if (isManagedWarehouse(datasource)) {
    const identifier = getManagedWarehouseAttributeIdentifierMap(
      datasource.settings ?? {},
    ).get(attribute);
    return identifier ? [identifier] : [];
  }
  return (datasource.settings?.userIdTypes ?? [])
    .filter((type) => type.attributes?.includes(attribute))
    .map((type) => type.userIdType);
}

// Resolve the exposure query (Experiment Assignment Query) a hash attribute maps
// to on a managed warehouse, using the identifier mapping stored in the datasource
// settings. Returns "" when no query matches.
export function getManagedWarehouseExposureQueryIdForAttribute({
  settings,
  attribute,
}: {
  settings: GrowthbookClickhouseSettings;
  attribute: string;
}): string {
  const identifier = getManagedWarehouseIdentifierForAttribute({
    settings,
    attribute,
  });
  if (!identifier) return "";
  const query = (settings.queries?.exposure || []).find(
    (q) => q.userIdType === identifier,
  );
  return query?.id ?? "";
}

/** Quote a ClickHouse identifier (column/alias/JSON path segment) with backticks. */
function chQuoteIdentifier(name: string): string {
  // ClickHouse reads backslash-backtick as an escaped backtick too, so an
  // unescaped backslash would swallow half of a doubled backtick.
  return "`" + name.replace(/\\/g, "\\\\").replace(/`/g, "``") + "`";
}

const SAFE_IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** A bare identifier when safe, otherwise backtick-quoted. */
function chIdentifier(name: string): string {
  return SAFE_IDENTIFIER.test(name) ? name : chQuoteIdentifier(name);
}

// Alias a custom identifier out of the `attributes` JSON column. Cast to
// Nullable(String) (mirroring SqlIntegration's jsonExtract) so off-type values
// coerce to their string form and missing paths stay NULL, rather than ::String
// which only surfaces String-typed values.
function customIdentifierSelectExpr(property: string): string {
  // `id` reads the attribute where the event still carries it (direct
  // ingestion), else the device_id column the tracking plugin folds it into.
  if (property === MANAGED_WAREHOUSE_ID_IDENTIFIER) {
    return `coalesce(nullIf(${MANAGED_WAREHOUSE_ATTRIBUTES_COLUMN}.id::Nullable(String), ''), nullIf(device_id, '')) AS id`;
  }
  const path = `${MANAGED_WAREHOUSE_ATTRIBUTES_COLUMN}.${chIdentifier(
    property,
  )}::Nullable(String)`;
  return `${path} AS ${chIdentifier(property)}`;
}

// Non-identifier materialized columns (dimensions) preserved from a legacy migration,
// re-exposed as top-level SELECT aliases out of `attributes` (under their legacy column
// name) so bare references keep resolving. Drops any whose name collides with a real
// `SELECT *` column (reserved names) or a custom identifier alias (identifiers win), and
// de-dupes by column name to keep the SELECT valid. The (now-removed) migration that
// wrote `migratedColumns` already excluded reserved names; re-checking here keeps the
// SELECT valid on read even if that invariant drifts (e.g. the reserved set grows in
// a later release), matching the identifier path which re-filters on every read.
function dedupeMigratedDimensions(
  customIdentifiers: string[],
  migratedColumns: MaterializedColumn[],
): MaterializedColumn[] {
  const identifiers = new Set(customIdentifiers);
  const seen = new Set<string>();
  const out: MaterializedColumn[] = [];
  for (const col of migratedColumns) {
    if (
      MANAGED_WAREHOUSE_RESERVED_COLUMN_NAMES.has(
        col.columnName.toLowerCase(),
      ) ||
      identifiers.has(col.columnName) ||
      seen.has(col.columnName)
    )
      continue;
    seen.add(col.columnName);
    out.push(col);
  }
  // Sort for deterministic SQL (stable across persisted-order changes).
  out.sort((a, b) =>
    a.columnName < b.columnName ? -1 : a.columnName > b.columnName ? 1 : 0,
  );
  return out;
}

// Alias a preserved dimension out of the `attributes` JSON column under its legacy
// column name. Numeric columns coerce via toFloat64OrNull (mirroring SqlIntegration's
// jsonExtract numeric path); everything else casts to Nullable(String), like identifiers.
function migratedColumnSelectExpr(col: MaterializedColumn): string {
  const path = `${MANAGED_WAREHOUSE_ATTRIBUTES_COLUMN}.${chIdentifier(
    col.sourceField,
  )}::Nullable(String)`;
  const expr = col.datatype === "number" ? `toFloat64OrNull(${path})` : path;
  return `${expr} AS ${chIdentifier(col.columnName)}`;
}

// Fall back to the `attributes` JSON for the built-in identifier columns. The SDK
// tracking plugin folds these attribute keys into the columns at ingest (user_id
// <- user_id; device_id <- device_id || anonymous_id || id, see parseAttributes /
// BUILTIN_ATTRIBUTE_TO_IDENTIFIER) and strips them from `attributes` — but events
// from integrations that predate the plugin carry the values only inside the JSON,
// leaving the columns empty. REPLACE each column with a coalesce through the same
// keys in the same precedence, so both eras resolve (folded rows can't
// double-resolve: their JSON no longer contains the keys).
function builtinIdentifierReplaceClause(physicalIdentifiers: string[]): string {
  // nullIf-wrapped so empty strings fall through, matching the plugin's falsy
  // `||` chain — a JSON `device_id: ""` must not shadow a populated `id`.
  const path = (key: string) =>
    `nullIf(${MANAGED_WAREHOUSE_ATTRIBUTES_COLUMN}.${chIdentifier(
      key,
    )}::Nullable(String), '')`;
  const userIdSources = [`nullIf(user_id, '')`, path("user_id")];
  const deviceIdSources = [
    `nullIf(device_id, '')`,
    path("device_id"),
    path("anonymous_id"),
    path("id"),
  ];
  const replacements = [
    `coalesce(${userIdSources.join(", ")}) AS user_id`,
    `coalesce(${deviceIdSources.join(", ")}) AS device_id`,
    // Ingest writes '' for a missing value; NULL keeps those rows out of the join.
    ...physicalIdentifiers.map((c) => `nullIf(${c}, '') AS ${c}`),
  ];
  return ` REPLACE (\n  ${replacements.join(",\n  ")}\n)`;
}

// The full SELECT-list decoration for a JSON-columns warehouse, placed directly
// after `SELECT *`: the built-in + physical identifier REPLACE, then custom
// identifiers (join-key aliases) and preserved dimensions, each aliased out of
// `attributes`. Callers must pass dimensions already deduped against the
// identifiers via `dedupeMigratedDimensions`.
function attributeAliasClause(
  physicalIdentifiers: string[],
  customIdentifiers: string[],
  dimensions: MaterializedColumn[],
): string {
  const exprs = [
    ...customIdentifiers.map(customIdentifierSelectExpr),
    ...dimensions.map(migratedColumnSelectExpr),
  ];
  const aliases = exprs.length ? ",\n  " + exprs.join(",\n  ") : "";
  return builtinIdentifierReplaceClause(physicalIdentifiers) + aliases;
}

/**
 * The SELECT-list decoration (built-in identifier fallback + custom identifiers +
 * preserved dimensions) for a MIGRATED managed warehouse, derived from datasource
 * settings alone. Lets callers without the org attribute schema — e.g. Product
 * Analytics `data_source` explorations that query a per-org table directly —
 * re-expose former columns the same way the `ch_events` fact table does, so bare
 * references keep resolving.
 *
 * Only apply it to a managed warehouse's per-org tables that carry the `attributes`
 * JSON column (events / experiment_views) — the caller is responsible for that check.
 */
export function buildManagedWarehouseAttributeAliasClause(
  settings: DataSourceSettings | null | undefined,
): string {
  const s = settings as GrowthbookClickhouseSettings | null | undefined;
  if (!s) return "";

  // Mirror getManagedWarehouseCustomIdentifiers: drop builtins (folded into the
  // identity columns) and any name colliding with a real `SELECT *` column, so an
  // unexpected reserved name in persisted `userIdTypes` can't produce a duplicate
  // SELECT alias. Keeps this clause identical to the one the fact table emits.
  const builtins = new Set<string>(MANAGED_WAREHOUSE_BUILTIN_IDENTIFIERS);
  const userIdTypes = (s.userIdTypes || []).map((u) => u.userIdType);
  const customIdentifiers = userIdTypes.filter(
    (t) =>
      !builtins.has(t) &&
      !MANAGED_WAREHOUSE_RESERVED_COLUMN_NAMES.has(t.toLowerCase()),
  );
  return attributeAliasClause(
    [...new Set(userIdTypes)]
      .filter((t) => PHYSICAL_IDENTIFIER_ATTRIBUTE_KEYS.has(t))
      .sort(),
    customIdentifiers,
    dedupeMigratedDimensions(customIdentifiers, s.migratedColumns || []),
  );
}

/** Id of the feature usage query GrowthBook builds for a Managed Warehouse. */
export const MANAGED_WAREHOUSE_FEATURE_USAGE_QUERY_ID = "managed_warehouse";

// The `feature_usage` columns the feature usage query returns, with their types.
// Network, page and device details (ip, url, geo, user agent) are left out, so
// Diagnostics doesn't show them.
const MANAGED_WAREHOUSE_FEATURE_USAGE_COLUMNS: {
  column: string;
  datatype: FactTableColumnType;
}[] = [
  { column: "timestamp", datatype: "date" },
  { column: "feature", datatype: "string" },
  { column: "environment", datatype: "string" },
  { column: "value", datatype: "string" },
  { column: "source", datatype: "string" },
  { column: "ruleId", datatype: "string" },
  { column: "variationId", datatype: "string" },
  { column: MANAGED_WAREHOUSE_ATTRIBUTES_COLUMN, datatype: "json" },
];

/**
 * The feature usage query for a Managed Warehouse, built from its settings.
 * GrowthBook owns the `feature_usage` table, so the query isn't stored or
 * shown; it's filled in whenever the Data Source is read, like the assignment
 * queries of older Data Sources.
 */
export function buildManagedWarehouseFeatureUsageQuery(
  settings: DataSourceSettings | null | undefined,
): FeatureUsageQuery {
  // Identifiers come out of the same aliases as the events fact table's
  const identifiers = [
    ...new Set((settings?.userIdTypes || []).map((u) => u.userIdType)),
  ].filter(
    (t) => !MANAGED_WAREHOUSE_FEATURE_USAGE_COLUMNS.some((c) => c.column === t),
  );
  const columns = [
    ...MANAGED_WAREHOUSE_FEATURE_USAGE_COLUMNS.map((c) => c.column),
    ...identifiers.map(chIdentifier),
  ];
  return {
    id: MANAGED_WAREHOUSE_FEATURE_USAGE_QUERY_ID,
    description: "Built by GrowthBook for the Managed Warehouse.",
    query: `SELECT
  ${columns.join(",\n  ")}
FROM (
  SELECT *${buildManagedWarehouseAttributeAliasClause(settings)}
  FROM ${MANAGED_WAREHOUSE_FEATURE_USAGE_TABLE}
  WHERE timestamp >= '{{startDate}}'
)`,
    userIdTypes: identifiers,
    columnMapping: {
      featureKeyColumn: "feature",
      ruleIdColumn: "ruleId",
      variationIdColumn: "variationId",
    },
    columns: [
      ...MANAGED_WAREHOUSE_FEATURE_USAGE_COLUMNS,
      ...identifiers.map((column) => ({
        column,
        datatype: "string" as const,
      })),
    ],
    // The live refresh intervals cap how often it's queried
    liveRefresh: true,
  };
}

// SQL for the `ch_events` fact table: `SELECT *` exposes the standard + JSON columns;
// custom identifiers are aliased out of the JSON so they can be join keys, and preserved
// dimensions are aliased out under their legacy names so bare references keep resolving.
export function buildManagedWarehouseEventsFactTableSql(
  attributeSchema: SDKAttributeSchema | undefined,
  extraIdentifiers: string[] = [],
  migratedColumns: MaterializedColumn[] = [],
  builtinIdentifiers?: readonly string[],
): string {
  const customIdentifiers = getAliasedIdentifiers(
    attributeSchema,
    extraIdentifiers,
    builtinIdentifiers,
  );
  const dimensionAliases = dedupeMigratedDimensions(
    customIdentifiers,
    migratedColumns,
  );
  return `SELECT *${attributeAliasClause(
    getManagedWarehousePhysicalIdentifiers(attributeSchema),
    customIdentifiers,
    dimensionAliases,
  )}
FROM ${MANAGED_WAREHOUSE_EVENTS_TABLE}
WHERE timestamp BETWEEN '{{startDate}}' AND '{{endDate}}'`;
}

// One exposure query per identifier, reading from `experiment_views`.
export function buildManagedWarehouseExposureQueries(
  attributeSchema: SDKAttributeSchema | undefined,
  extraIdentifiers: string[] = [],
  migratedColumns: MaterializedColumn[] = [],
  builtinIdentifiers?: readonly string[],
): ExposureQuery[] {
  const customIdentifiers = getAliasedIdentifiers(
    attributeSchema,
    extraIdentifiers,
    builtinIdentifiers,
  );
  const dimensionAliases = dedupeMigratedDimensions(
    customIdentifiers,
    migratedColumns,
  );
  const query = `SELECT *${attributeAliasClause(
    getManagedWarehousePhysicalIdentifiers(attributeSchema),
    customIdentifiers,
    dimensionAliases,
  )}
FROM ${MANAGED_WAREHOUSE_EXPERIMENT_VIEWS_TABLE}
WHERE
  experiment_id LIKE '{{ experimentId }}'
  AND timestamp BETWEEN '{{startDate}}' AND '{{endDate}}'`;

  // Re-expose preserved dimensions as breakdown options so pre-migration custom
  // breakdowns keep working (the aliased columns resolve in the query above).
  const dimensions = [
    ...MANAGED_WAREHOUSE_DEFAULT_DIMENSIONS,
    ...dimensionAliases
      .map((c) => c.columnName)
      .filter((c) => !MANAGED_WAREHOUSE_DEFAULT_DIMENSIONS.includes(c)),
  ];

  return getManagedWarehouseUserIdTypes(
    attributeSchema,
    extraIdentifiers,
    builtinIdentifiers,
  ).map((identifier) => ({
    id: identifier,
    name: identifier,
    userIdType: identifier,
    userIdTypes: [identifier],
    dimensions,
    query,
  }));
}

export type ManagedWarehouseFactColumn = {
  column: string;
  datatype: FactTableColumnType;
  alwaysInlineFilter?: boolean;
  disableTopValues?: boolean;
  jsonFields?: JSONColumnFields;
};

// Always-present `ch_events` fact-table columns (standard fields + JSON columns);
// custom identifiers are appended on top.
const MANAGED_WAREHOUSE_EVENTS_BASE_COLUMNS: ManagedWarehouseFactColumn[] = [
  { column: "timestamp", datatype: "date" },
  { column: "user_id", datatype: "string" },
  { column: "device_id", datatype: "string" },
  { column: "properties", datatype: "json" },
  { column: "attributes", datatype: "json" },
  { column: "event_name", datatype: "string", alwaysInlineFilter: true },
  { column: "client_key", datatype: "string" },
  { column: "environment", datatype: "string" },
  { column: "sdk_language", datatype: "string" },
  { column: "sdk_version", datatype: "string" },
  // A unique id and personal data: their top values are noise or PII
  { column: "event_uuid", datatype: "string", disableTopValues: true },
  { column: "ip", datatype: "string", disableTopValues: true },
  { column: "geo_country", datatype: "string" },
  { column: "ua_device_type", datatype: "string" },
  { column: "ua_browser", datatype: "string" },
  { column: "ua_os", datatype: "string" },
  { column: "utm_source", datatype: "string" },
  { column: "utm_medium", datatype: "string" },
  { column: "utm_campaign", datatype: "string" },
  { column: "url_path", datatype: "string" },
];

// A column whose setting was already saved keeps it
export function applyManagedWarehouseColumnPresets<
  T extends { column: string; disableTopValues?: boolean },
>(columns: T[]): T[] {
  return columns.map((c) =>
    c.disableTopValues === undefined &&
    MANAGED_WAREHOUSE_EVENTS_BASE_COLUMNS.some(
      (base) => base.column === c.column && base.disableTopValues,
    )
      ? { ...c, disableTopValues: true }
      : c,
  );
}

export function withManagedWarehouseColumnPresets<
  T extends { column: string; disableTopValues?: boolean },
>(
  datasourceType: string | undefined,
  factTableId: string | null,
  columns: T[],
): T[] {
  return datasourceType === "growthbook_clickhouse" &&
    factTableId === MANAGED_WAREHOUSE_EVENTS_FACT_TABLE_ID
    ? applyManagedWarehouseColumnPresets(columns)
    : columns;
}

// Base columns (with non-identifier attributes attached as `attributes` JSON fields)
// plus one column per custom identifier and one per preserved (migrated) dimension.
export function getManagedWarehouseEventsFactTableColumns(
  attributeSchema: SDKAttributeSchema | undefined,
  extraIdentifiers: string[] = [],
  migratedColumns: MaterializedColumn[] = [],
  builtinIdentifiers?: readonly string[],
): ManagedWarehouseFactColumn[] {
  const customIdentifiers = getAliasedIdentifiers(
    attributeSchema,
    extraIdentifiers,
    builtinIdentifiers,
  );
  const dimensionAliases = dedupeMigratedDimensions(
    customIdentifiers,
    migratedColumns,
  );
  const jsonFields = getManagedWarehouseAttributesJsonFields(
    attributeSchema,
    extraIdentifiers,
  );
  const base: ManagedWarehouseFactColumn[] =
    MANAGED_WAREHOUSE_EVENTS_BASE_COLUMNS.map((c) =>
      c.column === MANAGED_WAREHOUSE_ATTRIBUTES_COLUMN
        ? { ...c, jsonFields }
        : c,
    );
  const custom: ManagedWarehouseFactColumn[] = [
    ...getManagedWarehousePhysicalIdentifiers(attributeSchema),
    ...customIdentifiers,
  ].map((property) => ({
    column: property,
    datatype: "string",
  }));
  // Preserved dimensions are real top-level columns (via the SELECT alias), so a bare
  // metric ref to one validates without any rewrite. A live attribute also remains an
  // `attributes.<field>` JSON field; that duplicate listing is harmless (both resolve).
  const dimensions: ManagedWarehouseFactColumn[] = dimensionAliases.map(
    (col) => ({ column: col.columnName, datatype: col.datatype }),
  );
  return [...base, ...custom, ...dimensions];
}
