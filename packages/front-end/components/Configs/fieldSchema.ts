import { FeatureValueType, SchemaField } from "shared/types/feature";
import {
  JSON_SCHEMA_PRESETS,
  PresetKey,
  blankField,
  collectConfigValueIssues,
  formatConfigValuePath,
  normalizeField,
  parseLooseJSON,
  presetKeyFromField,
  presetSchemaString,
  simpleSchemaFieldToJSONSchema,
} from "shared/util";
import { viewTransitionProps } from "@/services/viewTransition";

// The schema/value conversion core lives in `shared/util/config-schema` so the
// REST API can reuse it. Re-exported here so existing editor imports of
// `@/components/Configs/fieldSchema` keep resolving to one place.
export {
  blankField,
  JSON_SCHEMA_PRESETS,
  normalizeField,
  presetKeyFromField,
  presetSchemaString,
};
export type { PresetKey };

// `source` is the lineage config that set the value.
export type ResolvedField = {
  key: string;
  field: SchemaField | null;
  value: unknown;
  source: string | null;
};

export type LineageNode = {
  key: string;
  name: string;
  parentKey: string | null;
  fieldCount: number;
  // Own schema field keys (the fields this config declares itself). Used to
  // preview "base wins" reconciliation in the editor.
  fieldKeys?: string[];
  // Composition mixins: the config keys this node layers on top of its `parent`
  // spine. Shown as same-level chips on the node (not nested tree branches).
  extendsKeys?: string[];
  // Ordered env/project variant selection — present only on a base config. Drives
  // the editor's env-selector tab group (each entry points at a flavor child
  // config, by key, for a matching environment/project scope).
  scopedOverrides?: {
    config: string;
    environments?: string[];
    projects?: string[];
  }[];
  // Self-describing flavor marker — present only on an env/project flavor. Lets
  // the tree group it under an "Environments" label under its parent instead of
  // rendering it as a plain child node.
  scopedConfig?: {
    parent: string;
    environments?: string[];
    projects?: string[];
  } | null;
  // Own value keys that no longer conform to the effective schema ("incompatible,
  // must fix"). Non-empty flags the node in the tree.
  incompatibleFields?: string[];
  // Own value keys the effective schema no longer declares (an ancestor removed
  // the field). Still served, but unvalidated and read as null by rules.
  orphanedFields?: string[];
  // Effective invariants (inherited + own) failing against the node's resolved
  // value. Non-empty flags the node in the tree.
  invariantViolations?: { name: string; message: string }[];
};

export const FIELD_TYPE_OPTIONS = [
  { value: "string", label: "String" },
  { value: "integer", label: "Integer" },
  { value: "float", label: "Float" },
  { value: "boolean", label: "Boolean" },
  { value: "json", label: "JSON" },
  { value: "array", label: "Array" },
  { value: "any", label: "Any" },
];

// The pinned actions cell is opaque, so what scrolls under it stays hidden; a
// tinted row's tint is laid over it.
export function pinnedCellBackground(tint: string | null): string | undefined {
  return tint
    ? `linear-gradient(${tint}, ${tint}) var(--color-panel-solid)`
    : undefined;
}

const PRESET_LABELS: Record<PresetKey, string> = {
  json: "JSON",
  array: "array",
  any: "any",
};

// Read-only dropdown option for a schema no standard type can represent.
export const OTHER_TYPE_VALUE = "other";

// Best-fit dropdown option for a field, tolerating extra constraints and
// `| null`; "other" when no single option fits (unions, oneOf, etc.).
export function fieldTypeSelectValue(field: SchemaField): string {
  if (field.jsonSchema === undefined) return field.type;
  let parsed: unknown;
  try {
    parsed = JSON.parse(field.jsonSchema);
  } catch {
    return OTHER_TYPE_VALUE;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return OTHER_TYPE_VALUE;
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.type === undefined) {
    // Empty schema is "any"; untyped-but-non-empty is custom.
    return Object.keys(obj).length === 0 ? "any" : OTHER_TYPE_VALUE;
  }
  const types = (Array.isArray(obj.type) ? obj.type : [obj.type]).filter(
    (t) => t !== "null",
  );
  if (types.length !== 1) return OTHER_TYPE_VALUE;
  switch (types[0]) {
    case "string":
      return "string";
    case "integer":
      return "integer";
    case "number":
      return "float";
    case "boolean":
      return "boolean";
    case "object":
      return "json";
    case "array":
      return "array";
    default:
      return OTHER_TYPE_VALUE;
  }
}

// Build a synthetic SchemaField from a FIELD_TYPE_OPTIONS token — the inverse of
// fieldTypeSelectValue. Presets (json/array/any) carry a jsonSchema; scalars set
// `type`. Used to give a custom (non-schema) override key a selectable type.
export function fieldForTypeToken(token: string): SchemaField {
  const base = blankField();
  if (token in JSON_SCHEMA_PRESETS) {
    return { ...base, jsonSchema: presetSchemaString(token as PresetKey) };
  }
  return { ...base, type: token as SchemaField["type"], jsonSchema: undefined };
}

// Best-fit FIELD_TYPE_OPTIONS token for a raw JS value, to seed a custom key's
// type selector from its current value. Defaults to "string".
export function typeTokenFromValue(value: unknown): string {
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") {
    return Number.isInteger(value) ? "integer" : "float";
  }
  if (Array.isArray(value)) return "array";
  if (value !== null && typeof value === "object") return "json";
  return "string";
}

// Whether a field admits `null` — either via the `nullable` flag or a raw schema
// whose top-level `type` is a union that includes `"null"`.
export function fieldIsNullable(f: SchemaField | null): boolean {
  if (!f) return false;
  if (f.nullable === true) return true;
  if (f.jsonSchema === undefined) return false;
  try {
    const t = (JSON.parse(f.jsonSchema) as { type?: unknown }).type;
    return Array.isArray(t) && t.includes("null");
  } catch {
    return false;
  }
}

// Base-type label for a raw schema, ignoring validation and structural keywords
// (min/max, pattern, properties, items, …) and a `| null` union. Returns null
// only when there's no single known type, which warrants the "advanced" badge.
// (Bare object/array presets are handled before this.)
function rawSchemaBaseLabel(jsonSchema: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonSchema);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;
  const obj = parsed as Record<string, unknown>;
  const rawType = obj.type;
  const types = (Array.isArray(rawType) ? rawType : [rawType]).filter(
    (t) => t !== "null",
  );
  if (types.length !== 1) return null;
  let label: string;
  switch (types[0]) {
    case "string":
      label = "string";
      break;
    case "integer":
      label = "integer";
      break;
    case "number":
      label =
        obj.multipleOf === 1 || obj.format === "number" ? "integer" : "float";
      break;
    case "boolean":
      label = "boolean";
      break;
    case "object":
      label = "object";
      break;
    case "array":
      label = "array";
      break;
    default:
      return null;
  }
  return Array.isArray(obj.enum) && obj.enum.length > 0
    ? `enum<${label}>`
    : label;
}

// "advanced" only when no base type fits; validations and structure keep it.
export function fieldTypeLabel(f: SchemaField | null): string {
  if (!f) return "—";
  const reduced = normalizeField(f);
  const preset = presetKeyFromField(reduced);
  let label: string;
  if (preset !== null) label = PRESET_LABELS[preset];
  else if (reduced.jsonSchema !== undefined) {
    const raw = rawSchemaBaseLabel(reduced.jsonSchema);
    if (raw === null) return "advanced";
    label = raw;
  } else if (reduced.enum.length > 0) label = `enum<${reduced.type}>`;
  else label = reduced.type;
  if (fieldIsNullable(reduced)) label += " | null";
  return label;
}

// Pretty-printed JSON Schema for a single field (raw schema verbatim, else
// derived from the simple form). Returns null when there's nothing beyond a bare
// `type` worth inspecting (`description`/`default` already surface elsewhere), so
// rows only offer a schema inspector when the type label hides real structure or
// validation (nested object/array, enum, bounds, format, unions, …).
export function fieldSchemaPreview(f: SchemaField | null): string | null {
  if (!f) return null;
  const node = simpleSchemaFieldToJSONSchema(normalizeField(f));
  const interesting = Object.keys(node).filter(
    (k) => k !== "type" && k !== "description" && k !== "default",
  );
  if (interesting.length === 0) return null;
  return JSON.stringify(node, null, 2);
}

export function typeDefault(field: SchemaField | null): unknown {
  if (!field) return {};
  const preset = presetKeyFromField(field);
  if (preset === "json") return {};
  if (preset === "array") return [];
  if (preset === "any") return null;
  // A value starts as what its editor holds.
  switch (fieldValueType(field)) {
    case "boolean":
      return false;
    case "number":
      return 0;
    case "json":
      return {};
    case "string":
      return "";
  }
}

function enumValueType(v: unknown): string {
  if (typeof v === "string") return "string";
  if (typeof v === "number") return "number";
  if (typeof v === "boolean") return "boolean";
  return "object";
}

// Value-editor surface from a schema's top-level type; only structured shapes
// (object/array, multi-type unions, "any") use the JSON editor.
function jsonSchemaValueType(
  jsonSchema: string,
): "string" | "number" | "boolean" | "json" {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonSchema);
  } catch {
    return "json";
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "json";
  }
  const { type: rawType, enum: enumValues } = parsed as {
    type?: unknown;
    enum?: unknown;
  };
  // With no type, an allow-list's values say what the field holds.
  const declared =
    rawType === undefined && Array.isArray(enumValues)
      ? [...new Set(enumValues.filter((v) => v !== null).map(enumValueType))]
      : rawType;
  const types = (Array.isArray(declared) ? declared : [declared]).filter(
    (t) => t !== "null",
  );
  if (types.length !== 1) return "json";
  switch (types[0]) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    default:
      return "json";
  }
}

export function fieldValueType(
  field: SchemaField | null,
): "string" | "number" | "boolean" | "json" {
  if (!field) return "json";
  if (field.jsonSchema !== undefined)
    return jsonSchemaValueType(field.jsonSchema);
  switch (field.type) {
    case "boolean":
      return "boolean";
    case "integer":
    case "float":
      return "number";
    case "string":
    default:
      return "string";
  }
}

export function isJsonField(field: SchemaField | null): boolean {
  return fieldValueType(field) === "json";
}

export function valueToDisplayString(
  value: unknown,
  valueType: FeatureValueType,
): string {
  switch (valueType) {
    case "json":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      return value === null ? "null" : String(value);
    case "string":
    default:
      return typeof value === "string" ? value : JSON.stringify(value);
  }
}

// A field row's view-transition name, the same whether it's shown or edited, so
// the row morphs between them. Characters a CSS name can't hold are encoded.
export function fieldRowTransitionProps(key: string) {
  return viewTransitionProps(
    `config-field-${key.replace(/[^a-zA-Z0-9-]/g, (c) => `_${c.charCodeAt(0)}`)}`,
  );
}

export type ValueEditSeed = { text: string; kind: "value" | "null" };

// What a field's value editor opens with. JSON editors take `null` as literal
// text, so only other fields use the null kind.
export function valueEditSeed(
  field: SchemaField | null,
  value: unknown,
): ValueEditSeed {
  const isJson = isJsonField(field);
  if (value === null && !isJson) return { text: "", kind: "null" };
  return {
    text:
      value === undefined
        ? ""
        : isJson
          ? JSON.stringify(value, null, 2)
          : String(value),
    kind: "value",
  };
}

// What a field's edited value saves as. A string keeps its text, empty
// included; other types need a value, with null set explicitly.
export function parseFieldValueInput(
  text: string,
  field: SchemaField | null,
  isNull = false,
): { kind: "value"; value: unknown } | { kind: "error"; error: string } {
  if (isNull) return { kind: "value", value: null };
  const valueType = fieldValueType(field);
  const allowed = field ? normalizeField(field).enum : [];
  if (valueType === "string") {
    // An allow-list without "" needs one of its values.
    return text === "" && allowed.length > 0 && !allowed.includes("")
      ? { kind: "error", error: "Choose a value" }
      : { kind: "value", value: text };
  }
  const t = text.trim();
  if (t === "") {
    // Booleans and allow-lists are picked from a menu.
    const picked = valueType === "boolean" || allowed.length > 0;
    return {
      kind: "error",
      error: picked ? "Choose a value" : "Enter a value",
    };
  }
  switch (valueType) {
    case "json":
      try {
        return { kind: "value", value: JSON.parse(t) };
      } catch (e) {
        return {
          kind: "error",
          error: e instanceof Error ? e.message : "Value must be valid JSON",
        };
      }
    case "boolean":
      return t === "true" || t === "false"
        ? { kind: "value", value: t === "true" }
        : { kind: "error", error: "Value must be true or false" };
    case "number": {
      const n = Number(t);
      if (!Number.isFinite(n)) {
        return { kind: "error", error: "Value must be a number" };
      }
      if (field?.type === "integer" && !Number.isInteger(n)) {
        return { kind: "error", error: "Value must be an integer" };
      }
      return { kind: "value", value: n };
    }
  }
}

// `path` is where in the field's value, empty for the value itself.
export type FieldValueIssue = { path: string[]; message: string };

// Schema issues in a field's value, as saving it would reject them.
export function fieldValueIssues(
  field: SchemaField | null,
  value: unknown,
): FieldValueIssue[] {
  if (!field) return [];
  const issues = collectConfigValueIssues({
    value: { [field.key]: value },
    fields: [field],
    additionalProperties: true,
  });
  // Past the field's own key.
  return issues.map(({ path, message }) => ({ path: path.slice(1), message }));
}

// An issue as a line of text: `moderate[0].standardErrors must be number`.
export function describeFieldValueIssue({
  path,
  message,
}: FieldValueIssue): string {
  if (!path.length) return message.charAt(0).toUpperCase() + message.slice(1);
  return `${formatConfigValuePath(path)} ${message}`;
}

// A hand-written JSON value's text with its slips fixed (a trailing comma,
// single quotes, an unquoted key). Null when it parses as written, or is too
// broken to fix.
export function repairJsonText(text: string): string | null {
  if (!text.trim()) return null;
  try {
    JSON.parse(text);
    return null;
  } catch {
    // Not JSON as written.
  }
  try {
    return JSON.stringify(parseLooseJSON(text), null, 2);
  } catch {
    return null;
  }
}

export type ConfigRelation =
  | "child"
  | "descendant"
  | "parent"
  | "ancestor"
  | "sibling"
  | "related";

// How a Config in the family relates to the one in view, by parent links.
export function configRelation(
  key: string,
  currentKey: string,
  lineage: Pick<LineageNode, "key" | "parentKey">[],
): ConfigRelation {
  const parentOf = (k: string) =>
    lineage.find((n) => n.key === k)?.parentKey ?? null;
  // Every Config above `from`, nearest first; a staged parent cycle ends it.
  const above = (from: string) => {
    const keys: string[] = [];
    const seen = new Set([from]);
    for (let k = parentOf(from); k && !seen.has(k); k = parentOf(k)) {
      keys.push(k);
      seen.add(k);
    }
    return keys;
  };
  const aboveKey = above(key);
  const aboveCurrent = above(currentKey);
  if (aboveKey[0] === currentKey) return "child";
  if (aboveKey.includes(currentKey)) return "descendant";
  if (aboveCurrent[0] === key) return "parent";
  if (aboveCurrent.includes(key)) return "ancestor";
  if (aboveKey.length > 0 && aboveKey[0] === aboveCurrent[0]) return "sibling";
  return "related";
}

export const SCHEMA_LANG_LABEL: Record<string, string> = {
  typescript: "TypeScript",
  protobuf: "Protobuf",
  python: "Python",
  go: "Go",
  rust: "Rust",
  "json-schema": "JSON Schema",
};
