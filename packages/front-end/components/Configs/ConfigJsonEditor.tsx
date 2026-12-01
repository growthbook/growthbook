import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Box, Flex } from "@radix-ui/themes";
import { PiBracketsCurly } from "react-icons/pi";
import { Trans, useLingui } from "@lingui/react/macro";
import { SchemaField, SimpleSchema } from "shared/types/feature";
import {
  fieldsToTsType,
  fieldsToProto,
  fieldsToGolang,
  golangToFields,
  fieldsToRust,
  rustToFields,
  fieldsToPython,
  pythonToFields,
  inferJsonSchemaForValue,
  jsonSchemaStringToFields,
  protoToFields,
  reconcileSchemaFields,
  SchemaConversionResult,
  SchemaProjection,
  simpleToJSONSchema,
  stripConfigExtends,
  tsTypesToFields,
} from "shared/util";
import FeatureValueField from "@/components/Features/FeatureValueField";
import CodeTextArea from "@/components/Forms/CodeTextArea";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import Callout from "@/ui/Callout";
import MarkdownLinks from "@/components/Markdown/MarkdownLinks";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Tooltip from "@/ui/Tooltip";
import Button from "@/ui/Button";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
// eslint-disable-next-line no-restricted-imports
import Modal from "@/components/Modal";
import StagedEditsBar from "@/components/StagedEdits/StagedEditsBar";
import { ResolvedField } from "@/components/Configs/fieldSchema";
import FormatJsonAction from "@/components/Features/FormatJsonAction";
import StatusDot from "@/components/Experiment/StatusDot";
import { draftStatusDotColor } from "@/components/Reviews/RevisionStatusBadge";

// Non-`json` ids match the converter ids (also a projection's `language`), so
// one dispatch map serves both the schema buffer and projections.
type SchemaLang = "json" | "typescript" | "protobuf" | "python" | "go" | "rust";

type CodeRenderer = (
  fields: SchemaField[],
  opts: { additionalProperties: boolean; projection?: SchemaProjection },
) => string;

const CODE_RENDERERS: Record<string, CodeRenderer> = {
  typescript: fieldsToTsType,
  protobuf: fieldsToProto,
  python: fieldsToPython,
  go: fieldsToGolang,
  rust: fieldsToRust,
};

const CODE_PARSERS: Record<string, (text: string) => SchemaConversionResult> = {
  typescript: tsTypesToFields,
  protobuf: protoToFields,
  python: pythonToFields,
  go: golangToFields,
  rust: rustToFields,
};

// Go's Ace mode is `golang`.
function aceMode(
  lang: string,
): "json" | "typescript" | "protobuf" | "golang" | "rust" | "python" {
  if (lang === "go") return "golang";
  if (
    lang === "typescript" ||
    lang === "protobuf" ||
    lang === "rust" ||
    lang === "python"
  ) {
    return lang;
  }
  return "json";
}

type Props = {
  // Stable saved strings — local state reseeds whenever these change (after a
  // save/mutate or a revision switch), but not on unrelated parent re-renders.
  valueJson: string;
  schemaJson: string;
  // Schema field keys owned by an ancestor; declaring these is a "base wins"
  // collision (blocked), and values for them are overrides (not own fields).
  ancestorOwnedKeys: string[];
  resolvedFields: ResolvedField[];
  effectiveSchema: SchemaField[];
  schemaType: SimpleSchema["type"];
  // Family extensibility ("Allow extra fields"); drives the schema's
  // `additionalProperties`. Draft-aware (reflects the displayed revision).
  extensible: boolean;
  constantContext: { project?: string; excludeKeys?: string[] };
  canEdit: boolean;
  // "preview" is read-only and driven entirely by props (resolved value +
  // effective schema).
  view?: "edit" | "preview";
  // Parent config (when this is a child), used to clarify the empty-schema state
  // ("inherits base schema from …") rather than the bare "No schema defined."
  parentKey?: string | null;
  parentName?: string | null;
  // Captured per-source render projections (source id → named-type projection).
  // On a draft they're editable: editing the source re-derives the schema and
  // recaptures that source's names.
  renderProjections?: Record<string, SchemaProjection>;
  // Schema-format option values (`json`/`typescript`/`protobuf`/`proj:<source>`)
  // whose backing data differs between this draft and the published config — the
  // editor renders an amber dot on those dropdown options.
  unpublishedFormats?: Set<string>;
  onSave: (
    value: Record<string, unknown>,
    fields: SchemaField[],
    // When provided, replaces the config's per-source projections (set/clear).
    renderProjections?: Record<string, SchemaProjection>,
  ) => Promise<void>;
  // The page's bottom bar, where unsaved edits show their Save and Discard.
  ribbonEl?: HTMLElement | null;
  // Unsaved edits hold the page, as other edits there do.
  onDirtyChange?: (dirty: boolean) => void;
  // From live, where the view is read-only: opens a draft to edit in.
  onEditInDraft?: () => void | Promise<void>;
  onSavingChange?: (saving: boolean) => void;
};

function prettyValue(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json || "{}"), null, 2);
  } catch {
    return json || "{}";
  }
}

function parseFields(json: string): SchemaField[] {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as SchemaField[]) : [];
  } catch {
    return [];
  }
}

function parsePlainObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function emptySchemaText(additionalProperties: boolean): string {
  return JSON.stringify(
    { type: "object", properties: {}, additionalProperties },
    null,
    2,
  );
}

function compileFieldsToText(
  fields: SchemaField[],
  type: SimpleSchema["type"],
  additionalProperties: boolean,
  lang: SchemaLang,
): string {
  const render = CODE_RENDERERS[lang];
  if (render) return render(fields, { additionalProperties });
  if (!fields.length) return emptySchemaText(additionalProperties);
  try {
    return JSON.stringify(
      JSON.parse(simpleToJSONSchema({ type, fields, additionalProperties })),
      null,
      2,
    );
  } catch {
    return emptySchemaText(additionalProperties);
  }
}

function parseSchemaText(
  text: string,
  lang: SchemaLang,
): SchemaConversionResult {
  return (CODE_PARSERS[lang] ?? jsonSchemaStringToFields)(text);
}

function seedSchemaText(
  schemaJson: string,
  type: SimpleSchema["type"],
  additionalProperties: boolean,
  lang: SchemaLang,
): string {
  return compileFieldsToText(
    parseFields(schemaJson),
    type,
    additionalProperties,
    lang,
  );
}

// A projection is edited in its own captured language; parse recaptures the
// projection's named-type structure alongside the fields.
type ProjectionLang = SchemaProjection["language"];

function seedProjectionText(
  fields: SchemaField[],
  type: SimpleSchema["type"],
  additionalProperties: boolean,
  projection: SchemaProjection,
): string {
  const render = CODE_RENDERERS[projection.language];
  if (render) return render(fields, { additionalProperties, projection });
  return compileFieldsToText(fields, type, additionalProperties, "json");
}

function parseProjectionText(
  text: string,
  lang: ProjectionLang,
): SchemaConversionResult {
  return (CODE_PARSERS[lang] ?? jsonSchemaStringToFields)(text);
}

// `simpleToJSONSchema` already returns JSON text, so hand it straight to the
// renderer — never re-stringify it.
function schemaToJsonString(
  type: SimpleSchema["type"],
  fields: SchemaField[],
  additionalProperties: boolean,
): string | null {
  if (!fields.length) return null;
  try {
    return simpleToJSONSchema({ type, fields, additionalProperties });
  } catch {
    return null;
  }
}

export default function ConfigJsonEditor({
  valueJson,
  schemaJson,
  ancestorOwnedKeys,
  resolvedFields,
  effectiveSchema,
  schemaType,
  extensible,
  constantContext,
  canEdit,
  view = "edit",
  parentKey,
  parentName,
  renderProjections,
  unpublishedFormats,
  onSave,
  ribbonEl = null,
  onDirtyChange,
  onEditInDraft,
  onSavingChange,
}: Props) {
  const { t } = useLingui();
  const [valueText, setValueText] = useState<string>(() =>
    prettyValue(valueJson),
  );
  const [schemaText, setSchemaText] = useState<string>(() =>
    seedSchemaText(schemaJson, schemaType, extensible, "json"),
  );
  const [parseError, setParseError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    onSavingChange?.(saving);
  }, [saving, onSavingChange]);
  useEffect(() => () => onSavingChange?.(false), [onSavingChange]);
  // Bumped by a successful save, so a save the server stores unchanged still
  // resets the buffers to what's saved.
  const [saveCount, setSaveCount] = useState(0);
  const [schemaCodeMode, setSchemaCodeMode] = useState(true);
  // Held in a ref too so the reseed effect (which must not re-run on a language
  // switch) can read the current language.
  const [schemaLang, setSchemaLang] = useState<SchemaLang>("json");
  // Display-only schema format for the read-only views, kept separate from the
  // editable buffer's language so viewing as e.g. TS never desyncs the edit
  // buffer. Per-column so a projection selection doesn't leak across views.
  const [ownSchemaSel, setOwnSchemaSel] = useState<string>("json");
  const [resolvedSchemaSel, setResolvedSchemaSel] = useState<string>("json");
  // Non-null means a read-only preview (Protobuf etc.) of the current fields —
  // the editable buffer is left untouched.
  const [schemaPreviewSel, setSchemaPreviewSel] = useState<string | null>(null);
  const [projectionText, setProjectionText] = useState<string>("");
  const [showNewProjection, setShowNewProjection] = useState(false);
  const [newProjSource, setNewProjSource] = useState("");
  const [newProjLang, setNewProjLang] = useState<ProjectionLang>("typescript");
  const schemaLangRef = useRef<SchemaLang>(schemaLang);
  useEffect(() => {
    schemaLangRef.current = schemaLang;
  }, [schemaLang]);

  // Value keys we've already auto-seeded into the schema; each is added once,
  // then the author fully owns the schema text (no clobber/re-add).
  const seededKeys = useRef<Set<string>>(new Set());

  const ancestorOwnedSig = ancestorOwnedKeys.join(",");
  const ancestorOwned = useMemo(
    () => new Set(ancestorOwnedKeys),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ancestorOwnedSig],
  );

  // Each buffer as of its last seed or save. A reseed (after a save, or a
  // change saved elsewhere) replaces only a buffer still at its base, so text
  // typed since, such as during a save, survives it.
  const valueBase = useRef<string | null>(null);
  const schemaBase = useRef<string | null>(null);
  const valueTextRef = useRef(valueText);
  valueTextRef.current = valueText;
  const schemaTextRef = useRef(schemaText);
  schemaTextRef.current = schemaText;
  useEffect(() => {
    const base = valueBase.current;
    if (base !== null && valueTextRef.current !== base) return;
    valueBase.current = prettyValue(valueJson);
    setValueText(valueBase.current);
  }, [valueJson, saveCount]);
  useEffect(() => {
    const base = schemaBase.current;
    if (base !== null && schemaTextRef.current !== base) return;
    schemaBase.current = seedSchemaText(
      schemaJson,
      schemaType,
      extensible,
      schemaLangRef.current,
    );
    setSchemaText(schemaBase.current);
    seededKeys.current = new Set();
  }, [schemaJson, schemaType, extensible, saveCount]);

  // Live assist (draft only): a key the author types that the saved value lacks
  // gets an optional best-guess property in the schema, once. Saved keys stay
  // undeclared where extra fields are allowed. JSON Schema only.
  const savedKeys = useMemo(
    () => new Set(Object.keys(parsePlainObject(valueJson) ?? {})),
    [valueJson],
  );
  useEffect(() => {
    if (!canEdit || view === "preview") return;
    const valueObj = parsePlainObject(valueText);
    if (!valueObj) {
      setParseError(valueText.trim() ? t`Value must be a JSON object` : null);
      return;
    }
    setParseError(null);
    if (schemaLang !== "json") return;
    const valueKeys = Object.keys(valueObj).filter((k) => k !== "$extends");
    setSchemaText((prev) => {
      const schemaObj = parsePlainObject(prev);
      if (!schemaObj) return prev; // mid-edit / invalid — don't touch
      const props =
        schemaObj.properties &&
        typeof schemaObj.properties === "object" &&
        !Array.isArray(schemaObj.properties)
          ? { ...(schemaObj.properties as Record<string, unknown>) }
          : {};
      let changed = false;
      for (const k of valueKeys) {
        if (
          k in props ||
          savedKeys.has(k) ||
          seededKeys.current.has(k) ||
          ancestorOwned.has(k)
        ) {
          continue;
        }
        props[k] = inferJsonSchemaForValue(valueObj[k]);
        seededKeys.current.add(k);
        changed = true;
      }
      if (!changed) return prev;
      const next = {
        ...schemaObj,
        type: schemaObj.type ?? "object",
        properties: props,
      };
      return JSON.stringify(next, null, 2);
    });
  }, [valueText, savedKeys, ancestorOwned, canEdit, schemaLang, view, t]);

  const parsedSchema = useMemo(
    () => parseSchemaText(schemaText, schemaLang),
    [schemaText, schemaLang],
  );
  const fields = parsedSchema.fields;
  const schemaError = parsedSchema.error;
  const schemaWarnings = parsedSchema.warnings;

  // Recompile the current fields into the target language so existing
  // definitions carry over (no blank slate / lost work).
  const switchSchemaLang = (next: SchemaLang) => {
    if (next === schemaLang) return;
    // A buffer with a parse error yields empty fields — switching now would
    // wipe the draft. Keep the current language until the error is fixed.
    if (schemaError) return;
    const text = compileFieldsToText(fields, schemaType, extensible, next);
    // A clean buffer stays clean in the new language, so reseeds still reach it.
    if (schemaText === schemaBase.current) schemaBase.current = text;
    setSchemaText(text);
    setSchemaLang(next);
    seededKeys.current = new Set();
  };

  // JSON Schema + every typed-code language edit in place; a `proj:<source>`
  // selection is a named projection (its own editable buffer / preview).
  const onEditorFormatSelect = (v: string) => {
    if (v === "json" || v in CODE_RENDERERS) {
      setSchemaPreviewSel(null);
      switchSchemaLang(v as SchemaLang);
    } else {
      // Save ignores the schema buffer while a projection is active, so
      // switching with unsaved schema edits would silently drop them.
      if (!schemaPreviewSel && schemaText !== pristineSchema) return;
      setSchemaPreviewSel(v);
    }
  };

  // The config's own stored fields, independent of the editable buffer — drives
  // the read-only schema display so its language toggle flips only the rendering.
  const ownFields = useMemo(() => parseFields(schemaJson), [schemaJson]);
  const ownSchemaString = useMemo(
    () => schemaToJsonString(schemaType, ownFields, extensible),
    [schemaType, ownFields, extensible],
  );
  const effectiveSchemaString = useMemo(
    () => schemaToJsonString(schemaType, effectiveSchema, extensible),
    [schemaType, effectiveSchema, extensible],
  );

  // Projection editing (draft only): editing the selected source re-derives the
  // config schema and recaptures that source's named types — staged together.
  const projectionSource = schemaPreviewSel?.startsWith("proj:")
    ? schemaPreviewSel.slice("proj:".length)
    : null;
  const activeProjection = projectionSource
    ? renderProjections?.[projectionSource]
    : undefined;
  // Not tied to the view: the buffer survives Resolved, like the value's.
  const editingProjection = canEdit && !!projectionSource && !!activeProjection;
  const projectionLang: ProjectionLang =
    activeProjection?.language ?? "typescript";
  const projectionSeed = useMemo(
    () =>
      activeProjection
        ? seedProjectionText(
            ownFields,
            schemaType,
            extensible,
            activeProjection,
          )
        : "",
    [activeProjection, ownFields, schemaType, extensible],
  );
  // Keystrokes update `projectionText` directly, so this never clobbers edits.
  useEffect(() => {
    if (editingProjection) setProjectionText(projectionSeed);
  }, [editingProjection, projectionSeed]);
  const parsedProjection = useMemo(
    () =>
      editingProjection
        ? parseProjectionText(projectionText, projectionLang)
        : null,
    [editingProjection, projectionText, projectionLang],
  );

  // Fields backing the active surface: projection buffer or schema buffer.
  const activeFields =
    editingProjection && parsedProjection ? parsedProjection.fields : fields;
  const conflictKeys = useMemo(
    () => activeFields.map((f) => f.key).filter((k) => ancestorOwned.has(k)),
    [activeFields, ancestorOwned],
  );

  // Conversion is lossy-by-design; the resulting warnings are informational and
  // never block a save (only a hard parse error does).
  const resolvedValueString = useMemo(() => {
    const obj: Record<string, unknown> = {};
    for (const f of resolvedFields) obj[f.key] = f.value;
    return JSON.stringify(obj);
  }, [resolvedFields]);

  // What Cancel reverts to. A clean language switch round-trips to the same
  // text, so it doesn't read as a change.
  const pristineValue = prettyValue(valueJson);
  const pristineSchema = seedSchemaText(
    schemaJson,
    schemaType,
    extensible,
    schemaLang,
  );
  const projectionDirty =
    editingProjection && projectionText !== projectionSeed;
  const dirty =
    valueText !== pristineValue ||
    (editingProjection ? projectionDirty : schemaText !== pristineSchema);

  const canSave =
    canEdit &&
    dirty &&
    !parseError &&
    (editingProjection ? !parsedProjection?.error : !schemaError) &&
    conflictKeys.length === 0 &&
    !saving;

  // Resolved shows saved values, but the buffer survives it, so it still holds the page.
  const holdsPage = canEdit && dirty;
  useEffect(() => {
    onDirtyChange?.(holdsPage);
  }, [holdsPage, onDirtyChange]);
  // Unmounted (another tab, another Config), nothing is held.
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const handleCancel = () => {
    valueBase.current = pristineValue;
    schemaBase.current = pristineSchema;
    setValueText(pristineValue);
    setSchemaText(pristineSchema);
    setProjectionText(projectionSeed);
    seededKeys.current = new Set();
    setParseError(null);
    setSaveError(null);
  };

  const handleSave = async () => {
    // A failed save leaves the buffers unsaved, so their bases go back.
    const bases = [valueBase.current, schemaBase.current] as const;
    valueBase.current = valueText;
    schemaBase.current = schemaText;
    setSaving(true);
    setSaveError(null);
    try {
      const stripped = stripConfigExtends(valueText) ?? valueText;
      const obj = JSON.parse(stripped) as Record<string, unknown>;
      // Reuse stored field objects for unchanged keys so a no-op save doesn't
      // rewrite them into canonical form (no spurious diff).
      const reconciled = reconcileSchemaFields(
        parseFields(schemaJson),
        activeFields,
      );
      if (editingProjection && projectionSource && parsedProjection) {
        // A language with no names yields an empty projection.
        const captured = parsedProjection.projection ?? {
          language: projectionLang,
          typeNames: {},
        };
        await onSave(obj, reconciled, {
          ...(renderProjections ?? {}),
          [projectionSource]: captured,
        });
      } else {
        await onSave(obj, reconciled);
      }
      setSaveCount((n) => n + 1);
    } catch (e) {
      [valueBase.current, schemaBase.current] = bases;
      setSaveError(e instanceof Error ? e.message : t`Failed to save`);
    } finally {
      setSaving(false);
    }
  };

  // Menu actions operate on the saved value, not the editable buffer, so they
  // never drag in unrelated value edits.
  const savedValueObject = (): Record<string, unknown> =>
    parsePlainObject(valueJson) ?? {};

  const handleRemoveProjection = async () => {
    if (!projectionSource) return;
    setSaving(true);
    setSaveError(null);
    try {
      const next = { ...(renderProjections ?? {}) };
      delete next[projectionSource];
      await onSave(savedValueObject(), parseFields(schemaJson), next);
      setSchemaPreviewSel(null);
    } catch (e) {
      setSaveError(
        e instanceof Error ? e.message : t`Failed to remove projection`,
      );
    } finally {
      setSaving(false);
    }
  };

  const handleNewProjection = async () => {
    const source = newProjSource.trim();
    if (!source) throw new Error(t`Enter a source name`);
    if (renderProjections?.[source]) {
      throw new Error(t`A projection for "${source}" already exists`);
    }
    await onSave(savedValueObject(), parseFields(schemaJson), {
      ...(renderProjections ?? {}),
      [source]: { language: newProjLang, typeNames: {} },
    });
    setSchemaPreviewSel(`proj:${source}`);
    setNewProjSource("");
    setNewProjLang("typescript");
  };

  // Sized to the value editor's label row so both columns line up.
  const columnHeader = (text: string, actions: ReactNode = null) => (
    <Flex
      justify="between"
      align="center"
      gap="3"
      mb="2"
      style={{ minHeight: 40 }}
    >
      <Text weight="semibold" size="md" as="div">
        {text}
      </Text>
      {actions}
    </Flex>
  );

  // Read-only views use the editable view's editors, sized the same, so
  // switching views keeps the layout.
  const readonlySchemaEditor = (lang: string, code: string): ReactNode => (
    <CodeTextArea
      language={aceMode(lang)}
      value={code}
      setValue={() => undefined}
      readOnly
      minLines={12}
      maxLines={40}
      showCopyButton
      showFullscreenButton
      slimGutter
      matchValueDisplay
    />
  );
  const readonlyJsonSchema = (jsonString: string): ReactNode =>
    readonlySchemaEditor("json", prettyValue(jsonString));

  // A projection reproduces named types.
  const readonlyCodeSchema = (
    lang: string,
    schemaFields: SchemaField[],
    projection?: SchemaProjection,
  ): ReactNode =>
    readonlySchemaEditor(
      lang,
      (CODE_RENDERERS[lang] ?? fieldsToTsType)(schemaFields, {
        additionalProperties: extensible,
        projection,
      }),
    );

  // A child with no own schema still inherits its parent's; say so rather than
  // the bare "No schema defined."
  const ownSchemaEmptyState: ReactNode =
    parentKey && parentName ? (
      <Text size="md" color="text-low" as="div">
        <Trans>
          No additional schema defined — inherits the base schema from{" "}
          <Link href={`/configs/${parentKey}`}>{parentName}</Link>.
        </Trans>
      </Text>
    ) : undefined;

  const LANG_LABELS: Record<string, string> = {
    typescript: "TypeScript",
    "json-schema": "JSON Schema",
    protobuf: "Protobuf",
    python: "Python",
    go: "Go",
    rust: "Rust",
  };
  const schemaFormatSelect = (
    sel: string,
    setSel: (v: string) => void,
    projections?: Record<string, SchemaProjection>,
    // Option values with unpublished (staged-but-not-published) changes; each
    // gets an amber dot. Only meaningful for the editable own-schema picker.
    dirtyValues?: Set<string>,
  ): ReactNode => {
    const options: Parameters<typeof SelectField>[0]["options"] = [
      { label: "JSON Schema", value: "json" },
      { label: "TypeScript", value: "typescript" },
      { label: "Protobuf", value: "protobuf" },
      { label: "Python", value: "python" },
      { label: "Go", value: "go" },
      { label: "Rust", value: "rust" },
    ];
    const entries = Object.entries(projections ?? {});
    if (entries.length) {
      options.push({
        label: t`Named projections`,
        options: entries.map(([source, p]) => ({
          // Fall back so a legacy projection never renders "(undefined)".
          label: `${source} (${
            LANG_LABELS[p.language] ?? p.language ?? "TypeScript"
          })`,
          value: `proj:${source}`,
        })),
      });
    }
    return (
      <Box style={{ minWidth: 200 }}>
        <SelectField
          value={sel}
          onChange={setSel}
          options={options}
          sort={false}
          containerStyle={{ marginBottom: 0 }}
          formatOptionLabel={
            dirtyValues?.size
              ? (option) => (
                  <Flex align="center" justify="between" gap="2">
                    <span>{option.label}</span>
                    {dirtyValues.has(option.value) && (
                      <Tooltip content={t`Differs from the published version`}>
                        {/* Padded, so the small dot is easy to hover. */}
                        <span
                          style={{
                            display: "inline-flex",
                            padding: 6,
                            margin: -6,
                          }}
                        >
                          <StatusDot color={draftStatusDotColor("draft")} />
                        </span>
                      </Tooltip>
                    )}
                  </Flex>
                )
              : undefined
          }
        />
      </Box>
    );
  };

  const renderReadonlySchema = (
    sel: string,
    schemaFields: SchemaField[],
    jsonString: string,
    projections?: Record<string, SchemaProjection>,
  ): ReactNode => {
    if (sel.startsWith("proj:")) {
      const projection = projections?.[sel.slice("proj:".length)];
      if (projection) {
        return readonlyCodeSchema(
          projection.language,
          schemaFields,
          projection,
        );
      }
      return readonlyCodeSchema("typescript", schemaFields); // projection gone
    }
    if (sel in CODE_RENDERERS) return readonlyCodeSchema(sel, schemaFields);
    return readonlyJsonSchema(jsonString);
  };

  const readonlySchemaColumn = (
    sel: string,
    setSel: (v: string) => void,
    schemaFields: SchemaField[],
    jsonString: string | null,
    heading: string,
    opts?: {
      projections?: Record<string, SchemaProjection>;
      emptyState?: ReactNode;
    },
  ): ReactNode => (
    <>
      {columnHeader(
        heading,
        schemaFields.length > 0
          ? schemaFormatSelect(sel, setSel, opts?.projections)
          : null,
      )}
      {schemaFields.length === 0 || jsonString === null
        ? (opts?.emptyState ?? (
            <Text size="md" color="text-low" as="div">
              <Trans>No schema defined.</Trans>
            </Text>
          ))
        : renderReadonlySchema(
            sel,
            schemaFields,
            jsonString,
            opts?.projections,
          )}
    </>
  );

  const readonlyValue = (jsonString: string): ReactNode => (
    <CodeTextArea
      language="json"
      value={prettyValue(jsonString)}
      setValue={() => undefined}
      readOnly
      resizable
      defaultHeight={320}
      showCopyButton
      showFullscreenButton
      slimGutter
      matchValueDisplay
    />
  );

  const twoColumns = (left: ReactNode, right: ReactNode): ReactNode => (
    <Flex gap="5" align="start" wrap="wrap">
      <Box style={{ flex: "1 1 320px", minWidth: 0 }}>{left}</Box>
      <Box style={{ flex: "1 1 320px", minWidth: 0 }}>{right}</Box>
    </Flex>
  );

  const schemaCtas = (
    <Flex gap="3" justify="end" width="100%">
      <Link
        style={{ whiteSpace: "nowrap" }}
        onClick={(e) => {
          e.preventDefault();
          setSchemaCodeMode((on) => !on);
        }}
      >
        <PiBracketsCurly />{" "}
        {schemaCodeMode ? t`Use text editor` : t`Use code editor`}
      </Link>
    </Flex>
  );

  const schemaHeader = columnHeader(
    t`Schema`,
    <Flex align="center" gap="1">
      {schemaFormatSelect(
        schemaPreviewSel ?? schemaLang,
        onEditorFormatSelect,
        renderProjections,
        unpublishedFormats,
      )}
      <DropdownMenu
        variant="soft"
        menuPlacement="end"
        triggerStyle={{ marginLeft: 0, marginRight: 0 }}
        trigger={<MoreMenuTrigger label={t`Schema actions`} />}
      >
        <DropdownMenuItem onClick={() => setShowNewProjection(true)}>
          <Trans>New projection</Trans>
        </DropdownMenuItem>
        {editingProjection && (
          <DropdownMenuItem
            color="red"
            onClick={() => {
              if (!saving) handleRemoveProjection();
            }}
          >
            <Trans>Remove projection</Trans>
          </DropdownMenuItem>
        )}
      </DropdownMenu>
    </Flex>,
  );

  const projectionEditor = (
    <>
      <CodeTextArea
        key={`proj:${projectionSource}:${projectionLang}`}
        language={aceMode(projectionLang)}
        value={projectionText}
        setValue={setProjectionText}
        minLines={12}
        maxLines={40}
        showCopyButton
        showFullscreenButton
        // The same editor as the value's beside it.
        slimGutter
        matchValueDisplay
      />
      <HelperText status="info" size="sm" mt="1">
        <span>
          <Trans>
            Editing <code>{projectionSource}</code> updates the Config’s schema
            and recaptures this projection’s named types.
          </Trans>
        </span>
      </HelperText>
      {parsedProjection?.error && (
        <HelperText status="error">{parsedProjection.error}</HelperText>
      )}
      {!!parsedProjection?.warnings.length && (
        <HelperText status="warning" mt="2">
          {parsedProjection.warnings.map((w) => w.message).join("; ")}
        </HelperText>
      )}
    </>
  );

  const conflictNames = conflictKeys.map((k) => `"${k}"`).join(", ");
  const editContent = (
    <>
      {conflictKeys.length > 0 && (
        <Callout status="warning" mb="3">
          {conflictKeys.length === 1 ? (
            <Trans>
              {conflictNames} is already defined by a parent config. A parent
              always wins, so remove it from the schema to save.
            </Trans>
          ) : (
            <Trans>
              {conflictNames} are already defined by a parent config. A parent
              always wins, so remove them from the schema to save.
            </Trans>
          )}
        </Callout>
      )}
      {saveError && (
        <Callout status="error" mb="3">
          <MarkdownLinks text={saveError} />
        </Callout>
      )}
      {twoColumns(
        <>
          <FeatureValueField
            id="config-json-value"
            // Fixed-height label row so both editors start at the same y.
            label={
              <Box
                style={{ display: "flex", alignItems: "center", minHeight: 40 }}
              >
                <Trans>Value</Trans>
              </Box>
            }
            value={valueText}
            setValue={setValueText}
            valueType="json"
            codeInputDefaultHeight={320}
            constantContext={constantContext}
          />
          {parseError && <HelperText status="error">{parseError}</HelperText>}
        </>,
        <>
          {schemaHeader}
          {editingProjection ? (
            // Editable named-source projection — derives the schema on save.
            projectionEditor
          ) : schemaPreviewSel ? (
            // Read-only preview of the current fields (e.g. a projection that's
            // since been removed); typed-code languages otherwise edit in place.
            renderReadonlySchema(
              schemaPreviewSel,
              fields,
              schemaToJsonString(schemaType, fields, extensible) ?? "",
              renderProjections,
            )
          ) : (
            <>
              {schemaCodeMode ? (
                // Remount per language: swapping Ace's mode in place can leave
                // the session unable to register keystrokes (TS most often).
                <CodeTextArea
                  key={schemaLang}
                  language={aceMode(schemaLang)}
                  value={schemaText}
                  setValue={setSchemaText}
                  minLines={12}
                  maxLines={40}
                  showCopyButton
                  showFullscreenButton
                  // The same editor as the value's beside it.
                  slimGutter
                  matchValueDisplay
                  // Format JSON only applies to the JSON Schema surface.
                  actions={
                    schemaLang === "json" ? (
                      <FormatJsonAction
                        value={schemaText}
                        setValue={setSchemaText}
                      />
                    ) : null
                  }
                  helpText={schemaCtas}
                />
              ) : (
                <Field
                  textarea
                  minRows={12}
                  value={schemaText}
                  onChange={(e) => setSchemaText(e.target.value)}
                  helpText={schemaCtas}
                />
              )}
              {schemaError && (
                <HelperText status="error">{schemaError}</HelperText>
              )}
              {schemaWarnings.length > 0 && (
                <HelperText status="warning" mt="2">
                  {schemaWarnings.map((w) => w.message).join("; ")}
                </HelperText>
              )}
            </>
          )}
        </>,
      )}
    </>
  );

  const previewContent = twoColumns(
    <>
      {columnHeader(t`Resolved value`)}
      {readonlyValue(resolvedValueString)}
    </>,
    readonlySchemaColumn(
      resolvedSchemaSel,
      setResolvedSchemaSel,
      effectiveSchema,
      effectiveSchemaString,
      t`Effective schema`,
    ),
  );

  const newProjectionModal = showNewProjection ? (
    <Modal
      open
      trackingEventModalType="config-new-projection"
      header={t`New projection`}
      cta={t`Create`}
      submit={handleNewProjection}
      close={() => {
        setShowNewProjection(false);
        setNewProjSource("");
        setNewProjLang("typescript");
      }}
    >
      <Field
        label={t`Source`}
        placeholder={t`e.g. checkout-service`}
        value={newProjSource}
        onChange={(e) => setNewProjSource(e.target.value)}
        helpText={t`A consumer/service name that identifies this projection.`}
      />
      <SelectField
        label={t`Language`}
        value={newProjLang}
        onChange={(v) => setNewProjLang(v as ProjectionLang)}
        sort={false}
        options={[
          { label: "TypeScript", value: "typescript" },
          { label: "Protobuf", value: "protobuf" },
          { label: "Python", value: "python" },
          { label: "Go", value: "go" },
          { label: "Rust", value: "rust" },
        ]}
      />
    </Modal>
  ) : null;

  const ribbon =
    holdsPage && ribbonEl
      ? createPortal(
          <StagedEditsBar
            // Value edits rewrite the schema, so they're discarded together.
            changes={
              <Text weight="medium">
                <Trans>Unsaved changes</Trans>
              </Text>
            }
            saving={saving}
            saveDisabled={!canSave}
            onDiscard={handleCancel}
            onSave={handleSave}
          />,
          ribbonEl,
        )
      : null;

  if (view === "preview") {
    return (
      <Box mt="3">
        {previewContent}
        {ribbon}
      </Box>
    );
  }

  // Off-draft: read-only view of this config's own stored value + schema.
  if (!canEdit) {
    return (
      <Box mt="3">
        {twoColumns(
          <>
            {columnHeader(
              t`Value`,
              onEditInDraft ? (
                <Button variant="outline" size="sm" onClick={onEditInDraft}>
                  <Trans>Edit</Trans>
                </Button>
              ) : null,
            )}
            {readonlyValue(prettyValue(valueJson))}
          </>,
          readonlySchemaColumn(
            ownSchemaSel,
            setOwnSchemaSel,
            ownFields,
            ownSchemaString,
            t`Schema`,
            { projections: renderProjections, emptyState: ownSchemaEmptyState },
          ),
        )}
      </Box>
    );
  }

  return (
    <Box mt="3">
      {editContent}
      {newProjectionModal}
      {ribbon}
    </Box>
  );
}
