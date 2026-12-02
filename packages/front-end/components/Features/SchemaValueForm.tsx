import { Box } from "@radix-ui/themes";
import { SchemaField } from "shared/types/feature";
import { parsePlainJSONObject } from "shared/util";
import Callout from "@/ui/Callout";
import {
  ColumnHeaderRow,
  OverrideRow,
} from "@/components/Features/ConfigOverrideEditor";
import {
  isJsonField,
  normalizeField,
  typeDefault,
} from "@/components/Configs/fieldSchema";

// A JSON value edited through its object schema, in the Config editor's rows.
// With a `base` the value is a sparse patch over it: a field shows the base's
// value until it's overridden. Without one, every field is set here.
export default function SchemaValueForm({
  fields,
  value,
  setValue,
  base = null,
  disabled,
}: {
  fields: SchemaField[];
  value: string;
  setValue: (value: string) => void;
  base?: Record<string, unknown> | null;
  disabled?: boolean;
}) {
  const obj = value === "" ? {} : parsePlainJSONObject(value);
  if (!obj) {
    return (
      <Callout status="warning">
        The current value isn&apos;t a plain JSON object. Edit it in the JSON
        view.
      </Callout>
    );
  }
  // A row here holds one scalar.
  if (fields.some((field) => isJsonField(normalizeField(field)))) {
    return (
      <Callout status="warning">
        This schema has JSON fields, which the form can&apos;t edit. Edit the
        value in the JSON view.
      </Callout>
    );
  }
  const write = (next: Record<string, unknown>) =>
    setValue(JSON.stringify(next, null, 2));

  return (
    <Box
      className="rounded"
      p="3"
      style={{ background: "var(--color-panel-solid)" }}
    >
      <ColumnHeaderRow />
      {fields.map((field) => (
        <OverrideRow
          key={field.key}
          field={field}
          fieldKey={field.key}
          standalone={!base}
          base={base?.[field.key]}
          overridden={field.key in obj}
          value={obj[field.key]}
          onStart={() =>
            write({
              ...obj,
              [field.key]:
                base && field.key in base
                  ? base[field.key]
                  : typeDefault(normalizeField(field)),
            })
          }
          onSet={(v) => write({ ...obj, [field.key]: v })}
          onRemove={() => {
            const next = { ...obj };
            delete next[field.key];
            write(next);
          }}
          onRename={() => undefined}
          takenKeys={new Set()}
          showAllKeys={false}
          setShowAllKeys={() => undefined}
          disabled={disabled}
        />
      ))}
    </Box>
  );
}
