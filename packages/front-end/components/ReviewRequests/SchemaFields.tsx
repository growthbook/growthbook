import type { SchemaField } from "shared/types/feature";
import FieldTypeLabel from "@/components/Configs/FieldTypeLabel";
import { SCHEMA_FIELD_PROP_LABELS } from "@/components/Constants/ConstantDiffRenders";
import { capitalizeFirstLetter } from "@/services/utils";
import Text from "@/ui/Text";
import { changedKeys, isRecord } from "./fieldChanges";

// A removed field whose index is taken gets a keyed path, which resolves to the list.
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

const IN_TYPE_LABEL = new Set(["key", "type", "nullable", "jsonSchema"]);

const propLabel = (key: string) =>
  capitalizeFirstLetter(SCHEMA_FIELD_PROP_LABELS[key] ?? key);

const isUnset = (v: unknown) =>
  (v ?? null) === null ||
  v === "" ||
  v === false ||
  (Array.isArray(v) && !v.length);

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
      <FieldTypeLabel field={field} inline />
      {set.length > 0 && (
        <Text as="div" size="sm" color="text-low" overflowWrap="anywhere">
          {set
            .map((k) =>
              values[k] === true
                ? propLabel(k)
                : `${propLabel(k)}: ${shown(values[k])}`,
            )
            .join(" · ")}
        </Text>
      )}
      {differs.map((k) => (
        <Text as="div" key={k} overflowWrap="anywhere">
          {propLabel(k)}: {shown(values[k])}
        </Text>
      ))}
    </>
  );
}
