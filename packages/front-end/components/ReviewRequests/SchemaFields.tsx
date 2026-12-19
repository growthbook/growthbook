import type { SchemaField } from "shared/types/feature";
import { fieldTypeLabel } from "@/components/Configs/fieldSchema";
import { SCHEMA_FIELD_PROP_LABELS } from "@/components/Constants/ConstantDiffRenders";
import { capitalizeFirstLetter } from "@/services/utils";
import Text from "@/ui/Text";
import { changedKeys, isRecord } from "./fieldChanges";

// The raw diff's path to each field, by its place in the side that has it. A
// removed field whose place a kept or added one now holds gets a path of its
// own, which the raw diff shows on the list.
export function schemaFieldPath(
  base: string,
  before: unknown,
  after: unknown,
): (key: string) => string {
  const keysOf = (v: unknown) => Object.keys(schemaFields(v));
  const was = keysOf(before);
  const now = keysOf(after);
  return (key) => {
    if (now.includes(key)) return `${base}/fields/${now.indexOf(key)}`;
    const i = was.indexOf(key);
    return i < now.length ? `${base}/fields/key:${key}` : `${base}/fields/${i}`;
  };
}

export function schemaFields(v: unknown): Record<string, SchemaField> {
  const fields = isRecord(v) && Array.isArray(v.fields) ? v.fields : [];
  const out: Record<string, SchemaField> = {};
  for (const f of fields as SchemaField[]) {
    if (f && typeof f.key === "string") out[f.key] = f;
  }
  return out;
}

// Settings the type label already shows, or that only hold another definition.
const IN_TYPE_LABEL = new Set(["key", "type", "nullable", "jsonSchema"]);

const isUnset = (v: unknown) =>
  (v ?? null) === null ||
  v === "" ||
  v === false ||
  (Array.isArray(v) && !v.length);

// A field's type; against its other version, whatever else differs, and on
// its own, whatever else it sets.
export function SchemaFieldValue({
  field,
  other,
}: {
  field: SchemaField;
  other?: SchemaField;
}) {
  const values = field as Record<string, unknown>;
  const differs = other
    ? changedKeys(field, other).filter((k) => k !== "type")
    : [];
  const set = other
    ? []
    : Object.keys(values).filter(
        (k) => !IN_TYPE_LABEL.has(k) && !isUnset(values[k]),
      );
  const shown = (v: unknown) =>
    Array.isArray(v)
      ? v.join(", ") || "None"
      : (v ?? "") === ""
        ? "None"
        : typeof v === "string"
          ? v
          : JSON.stringify(v);
  return (
    <>
      <code style={{ color: "var(--slate-9)", fontSize: "0.8em" }}>
        {fieldTypeLabel(field)}
      </code>
      {set.length > 0 && (
        <Text as="div" size="sm" color="text-low" overflowWrap="anywhere">
          {set
            .map((k) => {
              const label = capitalizeFirstLetter(
                SCHEMA_FIELD_PROP_LABELS[k] ?? k,
              );
              return values[k] === true
                ? label
                : `${label}: ${shown(values[k])}`;
            })
            .join(" · ")}
        </Text>
      )}
      {differs.map((k) => (
        <Text as="div" key={k} overflowWrap="anywhere">
          {capitalizeFirstLetter(SCHEMA_FIELD_PROP_LABELS[k] ?? k)}:{" "}
          {shown(values[k])}
        </Text>
      ))}
    </>
  );
}
