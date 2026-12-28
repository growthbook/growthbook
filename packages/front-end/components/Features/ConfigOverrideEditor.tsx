import React, { useMemo, useState } from "react";
import isEqual from "lodash/isEqual";
import { Box, Flex, Grid, Separator } from "@radix-ui/themes";
import { SchemaField } from "shared/types/feature";
import { deepMergePatch, formatConfigValuePath } from "shared/util";
import {
  PiArrowCounterClockwise,
  PiInfo,
  PiPlusBold,
  PiTrash,
} from "react-icons/pi";
import useApi from "@/hooks/useApi";
import SegmentedControl from "@/ui/SegmentedControl";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import Checkbox from "@/ui/Checkbox";
import Switch from "@/ui/Switch";
import TruncatedText from "@/ui/TruncatedText";
import Tooltip from "@/components/Tooltip/Tooltip";
import LoadingSpinner from "@/components/LoadingSpinner";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import FeatureValueField from "@/components/Features/FeatureValueField";
import ValueDisplay from "@/components/Features/ValueDisplay";
import { getCodeEditorHeight } from "@/components/Forms/codeEditorHeight";
import FieldTypeLabel from "@/components/Configs/FieldTypeLabel";
import EditorBelowMarker from "@/components/Configs/EditorBelowMarker";
import DeepMergeBar, {
  VIEW_SWITCH_BLOCKED,
} from "@/components/Configs/DeepMergeBar";
import KeptKeysWarning from "@/components/Features/KeptKeysWarning";
import FieldValueIssues from "@/components/Configs/FieldValueIssues";
import useFieldValueIssues from "@/hooks/useFieldValueIssues";
import useEasedHeight from "@/hooks/useEasedHeight";
import { getJsonPathsLines } from "@/components/Features/jsonFieldLines";
import { getPatchPaths } from "@/components/Features/jsonDiffPaths";
import useMergedPatch from "@/hooks/useMergedPatch";
import {
  ResolvedField,
  FIELD_TYPE_OPTIONS,
  fieldForTypeToken,
  fieldIsNullable,
  fieldValueType,
  normalizeField,
  typeDefault,
  typeTokenFromValue,
  valueToDisplayString,
} from "@/components/Configs/fieldSchema";
import styles from "./ConfigOverrideEditor.module.scss";

type ResolvedResponse = {
  effectiveSchema: SchemaField[];
  fields: ResolvedField[];
  extensible?: boolean;
};

// Key (150px) / Value (minmax(180px, 1fr)) / Type (110px) / action (120px).
// Every column is fixed except Value (1fr, absorbs slack) so the column header
// and every row share identical geometry. An `auto` action column resolved to
// 0 in the empty header cell but ~the CTA width in rows, which shifted the Type
// column out of alignment; 120px fits the widest CTA ("+ Override") without
// clipping. The modest Value min keeps the grid from overflowing narrow
// containers (e.g. an experiment variation arm).
const GRID_TEMPLATE = "150px minmax(180px, 1fr) 110px 120px";

// Put on what holds the rows, so they stack their values when it's narrow.
export const overrideTableClass = styles.table;

// A custom key picks how to enter a concrete value, so the schema-authoring
// "Any" type (no value editor of its own) is dropped from its type picker.
const CUSTOM_FIELD_TYPE_OPTIONS = FIELD_TYPE_OPTIONS.filter(
  (o) => o.value !== "any",
);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

// A JSON override of an object restates only the keys it changes. An object
// composed with `$extends` is replaced whole instead.
function mergesOntoBase(
  field: SchemaField | null,
  base: unknown,
): base is Record<string, unknown> {
  return (
    isPlainObject(base) &&
    !(DIRECTIVE_KEY in base) &&
    fieldValueType(field ? normalizeField(field) : null) === "json"
  );
}

function parseOverrides(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

// Internal composition directive carried in a config-backed value's patch (its
// `@const:`/`@config:` refs). Not a user-editable override field, so it's hidden
// from the override rows while preserved verbatim on write-back.
const DIRECTIVE_KEY = "$extends";

// Whether an override patch sets nothing of its own.
export function hasNoOverrides(patch: string): boolean {
  const overrides = parseOverrides(patch);
  return (
    !!overrides && Object.keys(overrides).every((k) => k === DIRECTIVE_KEY)
  );
}

function textForValue(value: unknown, vt: string): string {
  if (value === undefined || value === null) return "";
  if (vt === "json") return JSON.stringify(value, null, 2);
  return String(value);
}

// Free-text/JSON inputs own their draft text so typing isn't clobbered by the
// parse → re-serialize round-trip. Booleans/enums commit discrete values
// directly. Mounted only while a field is overridden, so it re-seeds correctly
// each time an override starts.
function OverrideValueInput({
  field,
  declaredField,
  fieldKey,
  value,
  onChange,
  view,
  base,
  patchPaths,
  editorHeader,
  constantContext,
  disabled,
}: {
  field: SchemaField | null;
  // The schema's own field, which the value is checked against. Null for a
  // custom key.
  declaredField: SchemaField | null;
  // Which form of the value this shows. The text is re-seeded from `value`
  // when it changes.
  view?: string;
  // What a merged value is merged onto, which re-seeds the text too.
  base?: unknown;
  // In the merged value, the paths where the override changes the Config's.
  patchPaths?: string[][];
  // The editor's bar, given why its view can't be switched now, if it can't.
  editorHeader?: (blocked?: string) => React.ReactNode;
  fieldKey: string;
  value: unknown;
  onChange: (value: unknown) => void;
  constantContext?: { project?: string; excludeKeys?: string[] };
  disabled?: boolean;
}): React.ReactElement {
  const nf = field ? normalizeField(field) : null;
  const vt = fieldValueType(nf);
  const enumValues = vt !== "json" && vt !== "boolean" ? (nf?.enum ?? []) : [];

  const [text, setText] = useState<string>(() => textForValue(value, vt));
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [numError, setNumError] = useState<string | null>(null);
  // Sparse and Full differ in length, so the editor's height eases between.
  const box = useEasedHeight<HTMLDivElement>(view);
  // The value this input last showed or sent. One from outside replaces the
  // text, except in Full, which gets back only what was stored of its value.
  const [known, setKnown] = useState(value);
  const send = (next: unknown) => {
    setKnown(next);
    onChange(next);
  };
  // Re-seeded in place, so the editor and its bar stay mounted.
  const [seeded, setSeeded] = useState({ view, base });
  if (
    seeded.view !== view ||
    !isEqual(seeded.base, base) ||
    (view !== "full" && !isEqual(known, value))
  ) {
    setSeeded({ view, base });
    setKnown(value);
    setText(textForValue(value, vt));
    setJsonError(null);
    setNumError(null);
  }
  const schemaIssues = useFieldValueIssues(
    vt === "json" ? declaredField : null,
    text,
  );
  const patchLines = useMemo(
    () => (patchPaths ? getJsonPathsLines(text, patchPaths) : undefined),
    [text, patchPaths],
  );

  if (vt === "boolean") {
    return (
      <SelectField
        value={value ? "true" : "false"}
        onChange={(v) => send(v === "true")}
        options={[
          { value: "true", label: "true" },
          { value: "false", label: "false" },
        ]}
        sort={false}
        disabled={disabled}
      />
    );
  }

  if (enumValues.length > 0) {
    return (
      <SelectField
        value={value === null || value === undefined ? "" : String(value)}
        // enum options are strings; coerce back to a number for numeric fields
        // so a numeric enum override isn't persisted as a string (config-backed
        // values skip the flag's own JSON-schema validation).
        onChange={(v) =>
          send(
            vt === "number" && v !== "" && Number.isFinite(Number(v))
              ? Number(v)
              : v,
          )
        }
        options={enumValues.map((v) => ({ value: v, label: v }))}
        initialOption="value…"
        sort={false}
        disabled={disabled}
      />
    );
  }

  if (vt === "json") {
    return (
      <Box ref={box}>
        <FeatureValueField
          id={`override-val-${fieldKey}`}
          value={text}
          setValue={(t) => {
            setText(t);
            try {
              send(JSON.parse(t));
              setJsonError(null);
            } catch {
              setJsonError("Invalid JSON");
            }
          }}
          valueType="json"
          compact
          // As tall as its text, up to ten lines; past that it scrolls.
          codeInputDefaultHeight={getCodeEditorHeight(text, 3, 10)}
          constantContext={constantContext}
          disabled={disabled}
          lineMarks={schemaIssues.lineMarks}
          patchLines={patchLines}
          editorHeader={editorHeader?.(
            jsonError ? VIEW_SWITCH_BLOCKED : undefined,
          )}
          editorView={view}
        />
        {jsonError && (
          <HelperText status="error" size="sm">
            {jsonError}
          </HelperText>
        )}
        <FieldValueIssues {...schemaIssues} />
      </Box>
    );
  }

  // Numbers can't carry a `@const:` ref, so they stay a plain numeric input.
  // The draft text stays local; only finite numbers are committed to the patch.
  if (vt === "number") {
    return (
      <Box>
        <Field
          type="number"
          step={nf?.type === "integer" ? "1" : "any"}
          required
          value={text}
          disabled={disabled}
          onChange={(e) => {
            const t = e.target.value;
            setText(t);
            const n = Number(t);
            if (t.trim() !== "" && Number.isFinite(n)) {
              send(n);
              setNumError(null);
            } else {
              setNumError("Enter a valid number");
            }
          }}
        />
        {numError && (
          <HelperText status="error" size="sm">
            {numError}
          </HelperText>
        )}
      </Box>
    );
  }

  return (
    <FeatureValueField
      id={`override-val-${fieldKey}`}
      value={text}
      setValue={(t) => {
        setText(t);
        send(t);
      }}
      valueType="string"
      constantContext={constantContext}
      disabled={disabled}
    />
  );
}

// Inline editor for a CUSTOM (non-schema) override key. Declared fields keep a
// fixed key; a free-form key can be renamed. Renaming remounts the row (its
// React key includes the field key), so the draft is local and committed only
// on blur/Enter — never per keystroke — and a rename onto an existing key is
// rejected (reverting to the current key).
function EditableKey({
  value,
  taken,
  onRename,
  disabled,
}: {
  value: string;
  taken: Set<string>;
  onRename: (newKey: string) => void;
  disabled?: boolean;
}): React.ReactElement {
  const [draft, setDraft] = useState(value);
  const trimmed = draft.trim();
  const collision = trimmed !== value && taken.has(trimmed);
  const invalid = trimmed.length === 0 || collision;

  const commit = () => {
    if (trimmed === value) return;
    if (invalid) {
      setDraft(value);
      return;
    }
    onRename(trimmed);
  };

  return (
    <Box style={{ width: "100%", minWidth: 0 }}>
      <Field
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            (e.target as HTMLInputElement).blur();
          } else if (e.key === "Escape") {
            setDraft(value);
            (e.target as HTMLInputElement).blur();
          }
        }}
        disabled={disabled}
        title={collision ? `"${trimmed}" is already in use` : undefined}
        style={{
          fontFamily: "var(--code-font-family)",
          ...(invalid ? { borderColor: "var(--red-8)" } : {}),
        }}
      />
    </Box>
  );
}

// What a field starts as once it's set here: the value it replaces, or its
// type's default. A custom key starts as an empty string.
export function seedValue(field: SchemaField | null, base: unknown): unknown {
  if (base !== undefined) return base;
  return field ? typeDefault(normalizeField(field)) : "";
}

export function OverrideRow({
  field,
  fieldKey,
  base,
  overridden,
  value,
  standalone = false,
  onStart,
  onSet,
  onRemove,
  onRename,
  takenKeys,
  showAllKeys,
  setShowAllKeys,
  constantContext,
  disabled,
}: {
  field: SchemaField | null;
  fieldKey: string;
  base: unknown;
  overridden: boolean;
  value: unknown;
  // The value inherits nothing: a field is added or removed, not overridden
  // or reverted, and a required one stays.
  standalone?: boolean;
  // For an override that merges onto the Config's value: the editor holds the
  // merged value, of which only the difference is stored.
  showAllKeys: boolean;
  setShowAllKeys: (showAllKeys: boolean) => void;
  onStart: () => void;
  onSet: (value: unknown) => void;
  onRemove: () => void;
  onRename: (newKey: string) => void;
  takenKeys: Set<string>;
  constantContext?: { project?: string; excludeKeys?: string[] };
  disabled?: boolean;
}): React.ReactElement {
  // A custom (non-schema) key carries no declared type, so it gets a selectable
  // one (default string) that drives the value editor and the value's stored
  // JSON shape. Declared fields use their schema type as before. Seeded from the
  // current value so an existing custom override re-opens with the right type.
  const isCustom = field === null;
  const [customType, setCustomType] = useState(() =>
    isCustom ? typeTokenFromValue(value) : "string",
  );
  const effectiveField = isCustom ? fieldForTypeToken(customType) : field;
  const nf = effectiveField ? normalizeField(effectiveField) : null;
  const vt = fieldValueType(nf);
  const nullable = fieldIsNullable(nf);
  const description = nf?.description?.trim();
  const isNull = overridden && value === null;
  const deepMerges =
    overridden && !isNull && mergesOntoBase(effectiveField, base);
  const allKeys = deepMerges && showAllKeys;
  const patchPaths = useMemo(
    () =>
      allKeys
        ? getPatchPaths(base, deepMergePatch(base, value), value)
        : undefined,
    [allKeys, base, value],
  );
  const merge = useMergedPatch(base);
  const [pinnedFor, setPinnedFor] = useState(false);
  if (pinnedFor !== allKeys) {
    setPinnedFor(allKeys);
    merge.pin(value);
  }
  const setFromMerged = (merged: unknown) => onSet(merge.toPatch(merged));
  // A JSON editor needs the row's full width, so it drops below the key and
  // type instead of squeezing into the Value column.
  const stacked = overridden && !isNull && vt === "json";

  const valueCell = overridden ? (
    <>
      {isNull ? (
        <Flex align="center" style={{ minHeight: 32 }}>
          <code>null</code>
        </Flex>
      ) : (
        <OverrideValueInput
          // Remount on a custom key's type change so the editor re-seeds
          // from the coerced value.
          key={isCustom ? `custom:${customType}` : `field:${fieldKey}`}
          field={effectiveField}
          declaredField={field}
          fieldKey={fieldKey}
          value={allKeys ? deepMergePatch(base, value) : value}
          onChange={allKeys ? setFromMerged : onSet}
          view={allKeys ? "full" : "sparse"}
          base={allKeys ? base : undefined}
          patchPaths={patchPaths}
          editorHeader={
            deepMerges
              ? (blocked) => (
                  <DeepMergeBar
                    legend={!!patchPaths?.length}
                    showAllKeys={showAllKeys}
                    setShowAllKeys={setShowAllKeys}
                    blocked={blocked}
                  />
                )
              : undefined
          }
          constantContext={constantContext}
          disabled={disabled}
        />
      )}
      {allKeys && (
        <KeptKeysWarning
          patch="An override"
          source="Config"
          keys={merge.removed.map(formatConfigValuePath)}
        />
      )}
      {nullable && vt !== "json" && (
        <Box mt="1">
          <Checkbox
            size="sm"
            label={<code>null</code>}
            value={isNull}
            disabled={disabled}
            setValue={(v) => onSet(v ? null : (base ?? typeDefault(nf)))}
          />
        </Box>
      )}
    </>
  ) : (
    <Flex align="center" gap="2" style={{ minHeight: 32, minWidth: 0 }}>
      <Box style={{ minWidth: 0, color: "var(--slate-11)" }}>
        {base === undefined ? (
          <Text color="text-low">
            <code>undefined</code>
          </Text>
        ) : (
          <code style={{ display: "block" }}>
            <TruncatedText
              text={valueToDisplayString(base, vt)}
              popover={
                base !== null && typeof base === "object" ? (
                  <Box style={{ minWidth: 300, maxWidth: "min(92vw, 560px)" }}>
                    <ValueDisplay
                      value={valueToDisplayString(base, "json")}
                      type="json"
                    />
                  </Box>
                ) : undefined
              }
            />
          </code>
        )}
      </Box>
    </Flex>
  );

  return (
    <Grid
      columns={GRID_TEMPLATE}
      className={styles.grid}
      align="start"
      gapX="5"
      gapY="0"
      // A row of inputs needs more room than one editable value.
      py={isCustom ? "3" : "2"}
      style={{ borderTop: "1px solid var(--slate-a4)" }}
    >
      <Flex align="center" gap="1" style={{ minHeight: 32, minWidth: 0 }}>
        {field === null ? (
          // Custom (non-schema) key — editable; declared keys are fixed.
          <EditableKey
            value={fieldKey}
            taken={takenKeys}
            onRename={onRename}
            disabled={disabled}
          />
        ) : (
          <code
            style={{
              color: "var(--slate-12)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={fieldKey}
          >
            {fieldKey}
          </code>
        )}
        {description && (
          <Tooltip body={description}>
            <PiInfo style={{ flexShrink: 0, color: "var(--slate-9)" }} />
          </Tooltip>
        )}
      </Flex>

      <Box className={styles.value} style={{ minWidth: 0 }}>
        {stacked ? (
          <Box className={styles.stackedMarker}>
            <EditorBelowMarker />
          </Box>
        ) : (
          valueCell
        )}
      </Box>

      {isCustom ? (
        <Flex align="center" style={{ minHeight: 32, minWidth: 0 }}>
          <Tooltip
            body="Sets how the value is emitted (its encoding), not a validation rule."
            style={{ display: "block", width: "100%" }}
          >
            <Box style={{ width: "100%" }}>
              <SelectField
                value={customType}
                options={CUSTOM_FIELD_TYPE_OPTIONS}
                sort={false}
                disabled={disabled}
                onChange={(t) => {
                  if (t === customType) return;
                  setCustomType(t);
                  // Coerce the value to the new type's default so it stays valid.
                  onSet(typeDefault(normalizeField(fieldForTypeToken(t))));
                }}
              />
            </Box>
          </Tooltip>
        </Flex>
      ) : (
        <FieldTypeLabel field={field} />
      )}

      <Flex
        align="center"
        justify="end"
        style={{ minHeight: 32, whiteSpace: "nowrap" }}
      >
        {overridden ? (
          standalone && field?.required ? null : (
            <Link
              size="sm"
              color="red"
              onClick={(e) => {
                e.preventDefault();
                if (disabled) return;
                onRemove();
              }}
            >
              <Flex align="center" gap="1">
                {field === null ? (
                  <>
                    <PiTrash /> Delete
                  </>
                ) : standalone ? (
                  <>
                    <PiTrash /> Remove
                  </>
                ) : (
                  <>
                    <PiArrowCounterClockwise /> Revert
                  </>
                )}
              </Flex>
            </Link>
          )
        ) : (
          <Link
            size="sm"
            onClick={(e) => {
              e.preventDefault();
              if (!disabled) onStart();
            }}
          >
            <Flex align="center" gap="1">
              <PiPlusBold /> {standalone ? "Add" : "Override"}
            </Flex>
          </Link>
        )}
      </Flex>

      {stacked && (
        <Box
          mt={isCustom ? "2" : undefined}
          style={{ gridColumn: "1 / -1", minWidth: 0 }}
        >
          {valueCell}
        </Box>
      )}
    </Grid>
  );
}

// The "add a field to override" control: one combobox. Declared fields that
// aren't overridden yet are the options; an extensible config also lets you
// create a new key by typing it and pressing Enter (or picking the "Add …"
// entry). Createable commits only on select/Enter/Tab/blur, never per keystroke,
// and keepCreatableWhenEmpty keeps that behavior even with no options left
// (otherwise SelectField degrades to a per-keystroke plain input).
function AddFieldControl({
  addableFields,
  extensible,
  existingKeys,
  onAdd,
  disabled,
}: {
  addableFields: SchemaField[];
  extensible: boolean;
  existingKeys: Set<string>;
  onAdd: (key: string) => void;
  disabled?: boolean;
}): React.ReactElement {
  return (
    <Box style={{ width: 260, maxWidth: "100%", minWidth: 0 }}>
      <SelectField
        size="md"
        value=""
        placeholder={
          extensible
            ? "Override or create a field…"
            : "Add a field to override…"
        }
        aria-label={
          extensible ? "Override or create a field" : "Add a field to override"
        }
        createable={extensible}
        keepCreatableWhenEmpty
        formatCreateLabel={(v) => `Add "${v}"`}
        options={addableFields.map((f) => ({ value: f.key, label: f.key }))}
        onChange={(key) => {
          const k = key.trim();
          // Ignore an empty pick or a key that already exists (declared field
          // already overridden, or an existing custom key).
          if (!k || existingKeys.has(k)) return;
          onAdd(k);
        }}
        disabled={disabled}
      />
    </Box>
  );
}

// The Key / Value / Type column labels, shown above each field group.
export function ColumnHeaderRow({
  action,
}: {
  action?: React.ReactNode;
}): React.ReactElement {
  const label = (l: string) => (
    <Text size="sm" weight="medium" color="text-mid">
      {l}
    </Text>
  );
  return (
    <Grid
      columns={GRID_TEMPLATE}
      className={styles.grid}
      gapX="5"
      pb="1"
      align="center"
    >
      <Box style={{ minWidth: 0 }}>{label("Key")}</Box>
      <Box className={styles.valueLabel} style={{ minWidth: 0 }}>
        {label("Value")}
      </Box>
      <Flex
        align="center"
        justify="between"
        gap="3"
        style={{ gridColumn: "span 2" }}
      >
        {label("Type")}
        {action}
      </Flex>
    </Grid>
  );
}

// Schema-aware editor for the override patch applied on top of a config-backed
// value. The Form view lists the config's fields with typed controls; the JSON
// view is the raw escape hatch.
export default function ConfigOverrideEditor({
  configKey,
  patch,
  setPatch,
  constantContext,
  disabled,
}: {
  configKey: string;
  patch: string;
  setPatch: (value: string) => void;
  constantContext?: { project?: string; excludeKeys?: string[] };
  disabled?: boolean;
}): React.ReactElement {
  const { data, error } = useApi<ResolvedResponse>(
    `/configs/${encodeURIComponent(configKey)}/resolved`,
  );

  const overrides = useMemo(() => parseOverrides(patch), [patch]);

  const baseByKey = useMemo(() => {
    const map = new Map<string, unknown>();
    (data?.fields ?? []).forEach((f) => map.set(f.key, f.value));
    return map;
  }, [data]);

  const setOverride = (key: string, value: unknown) => {
    const next = { ...(overrides ?? {}) };
    next[key] = value;
    setPatch(JSON.stringify(next, null, 2));
  };

  const removeOverride = (key: string) => {
    const next = { ...(overrides ?? {}) };
    delete next[key];
    setPatch(JSON.stringify(next, null, 2));
  };

  // Rename a custom (non-schema) override key in place, preserving its value and
  // the surrounding key order.
  const renameOverride = (oldKey: string, newKey: string) => {
    const src = overrides ?? {};
    const next: Record<string, unknown> = {};
    Object.keys(src).forEach((k) => {
      next[k === oldKey ? newKey : k] = src[k];
    });
    setPatch(JSON.stringify(next, null, 2));
  };

  // Schema fields first, then any patch keys not present in the schema (stray
  // overrides) so they remain visible and removable.
  const rows = useMemo(() => {
    const schema = data?.effectiveSchema ?? [];
    const schemaKeys = new Set(schema.map((f) => f.key));
    const out: { key: string; field: SchemaField | null }[] = schema.map(
      (f) => ({ key: f.key, field: f }),
    );
    Object.keys(overrides ?? {}).forEach((k) => {
      if (k !== DIRECTIVE_KEY && !schemaKeys.has(k)) {
        out.push({ key: k, field: null });
      }
    });
    return out;
  }, [data, overrides]);

  // An override that merges onto the Config's value opens showing every key,
  // so there's something to edit; one that was already set shows only its own.
  const [allKeysShown, setAllKeysShown] = useState<Set<string>>(new Set());
  const setShowAllKeys = (key: string, shown: boolean) =>
    setAllKeysShown((prev) => {
      const next = new Set(prev);
      if (shown) next.add(key);
      else next.delete(key);
      return next;
    });

  const startOverride = (key: string, field: SchemaField | null) => {
    const base = baseByKey.get(key);
    if (mergesOntoBase(field, base)) {
      setShowAllKeys(key, true);
      setOverride(key, {});
    } else {
      setOverride(key, seedValue(field, base));
    }
  };

  // Purely visual — the patch is already sparse. Start in the overrides-only
  // view so users add fields from the picker instead of scrolling.
  const [showAll, setShowAll] = useState(false);
  const [view, setView] = useState<"form" | "json">("form");
  const sparse = !showAll;
  // Extensible families tolerate override keys beyond the declared schema.
  const extensible = data?.extensible ?? true;
  const overrideKeys = new Set(
    Object.keys(overrides ?? {}).filter((k) => k !== DIRECTIVE_KEY),
  );
  const visibleRows = sparse
    ? rows.filter((r) => overrideKeys.has(r.key))
    : rows;
  const hasSchemaFields = (data?.effectiveSchema ?? []).length > 0;
  const addableFields = (data?.effectiveSchema ?? []).filter(
    (f) => !overrideKeys.has(f.key),
  );
  // Keys a custom key can't be renamed onto: declared schema fields plus the
  // current override keys.
  const takenKeys = new Set<string>(overrideKeys);
  (data?.effectiveSchema ?? []).forEach((f) => takenKeys.add(f.key));

  // Declared schema fields render first; custom (non-schema) keys are grouped
  // under their own header since they aren't schema-validated.
  const declaredRows = visibleRows.filter((r) => r.field !== null);
  const customRows = visibleRows.filter((r) => r.field === null);
  const showAllSwitch = hasSchemaFields ? (
    <Flex align="center" gap="2">
      <Text
        as="label"
        htmlFor={`${configKey}-show-all-fields`}
        size="sm"
        color="text-low"
        mb="0"
      >
        Show all fields
      </Text>
      <Switch
        id={`${configKey}-show-all-fields`}
        size="sm"
        value={showAll}
        onChange={setShowAll}
        disabled={disabled}
      />
    </Flex>
  ) : null;
  const renderRow = ({
    key,
    field,
  }: {
    key: string;
    field: SchemaField | null;
  }) => {
    const overridden = overrides ? key in overrides : false;
    const base = baseByKey.get(key);
    return (
      <OverrideRow
        key={`${configKey}:${key}`}
        field={field}
        fieldKey={key}
        base={base}
        overridden={overridden}
        value={overridden ? overrides?.[key] : undefined}
        onStart={() => startOverride(key, field)}
        onSet={(v) => setOverride(key, v)}
        showAllKeys={allKeysShown.has(key)}
        setShowAllKeys={(shown) => setShowAllKeys(key, shown)}
        onRemove={() => removeOverride(key)}
        onRename={(newKey) => renameOverride(key, newKey)}
        takenKeys={takenKeys}
        constantContext={constantContext}
        disabled={disabled}
      />
    );
  };

  const viewSwitch = (
    <SegmentedControl
      aria-label="View"
      size="normal"
      value={view}
      setValue={setView}
      options={[
        { value: "form", label: "Form" },
        { value: "json", label: "JSON" },
      ]}
    />
  );
  const addField =
    addableFields.length > 0 || extensible ? (
      <AddFieldControl
        addableFields={addableFields}
        extensible={extensible}
        existingKeys={overrideKeys}
        onAdd={(key) => {
          startOverride(
            key,
            data?.effectiveSchema.find((x) => x.key === key) ?? null,
          );
        }}
        disabled={disabled}
      />
    ) : null;

  // With nothing to list, one line: the rest appears with the first override.
  if (
    view === "form" &&
    data &&
    !error &&
    overrides !== null &&
    visibleRows.length === 0 &&
    (rows.length > 0 || extensible)
  ) {
    return (
      <Flex align="center" gap="3">
        {addField}
        <Box ml="auto" flexShrink="0">
          {viewSwitch}
        </Box>
      </Flex>
    );
  }

  return (
    <Box>
      <Flex align="center" justify="between" gap="3" wrap="wrap">
        <Text as="label" weight="medium" mb="0">
          Additional overrides
        </Text>
        {viewSwitch}
      </Flex>

      {view === "form" ? (
        <Box mt="2">
          {error ? (
            <Callout status="error">Failed to load Config schema.</Callout>
          ) : !data ? (
            <Flex align="center" gap="2" py="3">
              <LoadingSpinner /> Loading Config fields…
            </Flex>
          ) : overrides === null ? (
            <Callout status="warning">
              The current override isn&apos;t a plain JSON object. Edit it in
              the JSON view.
            </Callout>
          ) : rows.length === 0 && !extensible ? (
            <Text color="text-low">This Config defines no fields.</Text>
          ) : (
            <>
              <Box
                p="3"
                pb="0"
                className={styles.table}
                style={{
                  background: "var(--color-panel-solid)",
                  borderRadius: "var(--radius-2)",
                }}
              >
                {declaredRows.length > 0 && (
                  <ColumnHeaderRow action={showAllSwitch} />
                )}
                {declaredRows.map(renderRow)}
                {customRows.length > 0 && (
                  <>
                    <Box mt={declaredRows.length > 0 ? "4" : "0"}>
                      {declaredRows.length > 0 && <Separator size="4" mb="3" />}
                      <Heading as="h4" size="xs" mb="1">
                        Custom Overrides
                      </Heading>
                      <Text as="div" size="sm" color="text-low" mb="2">
                        Not validated
                      </Text>
                    </Box>
                    <ColumnHeaderRow
                      action={declaredRows.length > 0 ? null : showAllSwitch}
                    />
                  </>
                )}
                {customRows.map(renderRow)}
              </Box>
              {addField ? <Box mt="3">{addField}</Box> : null}
            </>
          )}
        </Box>
      ) : (
        <Box mt="2">
          <FeatureValueField
            id={`${configKey}-override-json`}
            value={patch}
            setValue={setPatch}
            valueType="json"
            compact
            constantContext={constantContext}
            disabled={disabled}
          />
        </Box>
      )}
    </Box>
  );
}
