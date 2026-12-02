import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Box, Flex } from "@radix-ui/themes";
import { PiBracketsCurly } from "react-icons/pi";
import isEqual from "lodash/isEqual";
import { SchemaField, SimpleSchema } from "shared/types/feature";
import { CONSTANT_EXTENDS_KEY } from "shared/constants";
import {
  deepMergePatch,
  diffMergePatch,
  getRestatedPaths,
  formatConfigValuePath,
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
import CodeTextArea, {
  CodeTextAreaFrame,
  LineMark,
} from "@/components/Forms/CodeTextArea";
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
import DeepMergeBar from "@/components/Configs/DeepMergeBar";
import KeptKeysWarning from "@/components/Features/KeptKeysWarning";
import {
  SparseFullControl,
  SparsePatchBar,
  SparsePatchIndicator,
} from "@/components/Features/SparsePatchToggle";
import { getDifferingPaths } from "@/components/Features/jsonDiffPaths";
import {
  getJsonPathsLines,
  jsonPathLineFinder,
} from "@/components/Features/jsonFieldLines";
import useEasedHeight from "@/hooks/useEasedHeight";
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
  // What the Config resolves to before its own value, as a JSON object, which
  // Full shows the value merged onto. With the names of the Configs that supply
  // it and the inherited fields: its parents and mixins.
  inherited: { valueJson: string; valueFrom: string[]; schemaFrom: string[] };
  effectiveSchema: SchemaField[];
  schemaType: SimpleSchema["type"];
  // Family extensibility ("Allow extra fields"); drives the schema's
  // `additionalProperties`. Draft-aware (reflects the displayed revision).
  extensible: boolean;
  constantContext: { project?: string; excludeKeys?: string[] };
  canEdit: boolean;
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

// A Config's own `$extends` layers aren't part of the merge, so they're set
// aside and put back.
function splitLayers(value: Record<string, unknown>) {
  const { [CONSTANT_EXTENDS_KEY]: layers, ...keys } = value;
  return {
    layers: layers === undefined ? {} : { [CONSTANT_EXTENDS_KEY]: layers },
    keys,
  };
}

function mergeOntoInherited(
  inherited: Record<string, unknown>,
  ownText: string,
): string {
  const own = parsePlainObject(ownText);
  if (!own) return ownText;
  const { layers, keys } = splitLayers(own);
  return JSON.stringify(
    { ...layers, ...(deepMergePatch(inherited, keys) as object) },
    null,
    2,
  );
}

// Text that doesn't parse stays in its view: the other can't show it.
const VIEW_SWITCH_BLOCKED = "Fix the error below to switch views.";

function listNames(names: string[]): string {
  return new Intl.ListFormat("en", { type: "conjunction" }).format(names);
}

// The lines of a JSON Schema that declare the given fields, or require them.
function schemaFieldLines(code: string, keys: Iterable<string>): number[] {
  const fields = new Set(keys);
  const required = parsePlainObject(code)?.required;
  return getJsonPathsLines(code, [
    ...(Array.isArray(required) ? required : []).flatMap((key, i) =>
      typeof key === "string" && fields.has(key)
        ? [["required", String(i)]]
        : [],
    ),
    ...[...fields].map((key) => ["properties", key]),
  ]);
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
  inherited: {
    valueJson: inheritedValueJson,
    valueFrom: inheritedValueFrom,
    schemaFrom: inheritedSchemaFrom,
  },
  effectiveSchema,
  schemaType,
  extensible,
  constantContext,
  canEdit,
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

  const parsedSchema = useMemo(
    () => parseSchemaText(schemaText, schemaLang),
    [schemaText, schemaLang],
  );
  const fields = parsedSchema.fields;

  // Recompile the current fields into the target language so existing
  // definitions carry over (no blank slate / lost work).
  const switchSchemaLang = (next: SchemaLang) => {
    if (next === schemaLang) return;
    // A buffer with a parse error yields empty fields — switching now would
    // wipe the draft. Keep the current language until the error is fixed.
    if (shownSchemaError || parsedSchema.error) return;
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

  // Full shows the value merged onto what the Config inherits. It's edited
  // there too, and only the difference is kept as the Config's own value.
  const inherited = useMemo(
    () => parsePlainObject(inheritedValueJson) ?? {},
    [inheritedValueJson],
  );
  const inheritsValue = Object.keys(inherited).length > 0;
  const [fullValue, setFullValue] = useState(false);
  const showFullValue = fullValue && inheritsValue;
  const [fullText, setFullText] = useState("");
  const [seededOwn, setSeededOwn] = useState<string | null>(null);
  const [seededInherited, setSeededInherited] = useState(inheritedValueJson);
  // What the Config set when Full was seeded. Those keys stay set even where
  // they match the inherited value, which can change.
  const [pinnedValue, setPinnedValue] = useState<unknown>(null);
  // A merge can't drop a key, so the ones deleted in Full are called out.
  const [removedKeys, setRemovedKeys] = useState<string[][]>([]);
  if (
    showFullValue &&
    (seededOwn !== valueText || seededInherited !== inheritedValueJson)
  ) {
    setSeededOwn(valueText);
    setSeededInherited(inheritedValueJson);
    setPinnedValue(parsePlainObject(valueText));
    setFullText(mergeOntoInherited(inherited, valueText));
    setRemovedKeys([]);
  }
  const toggleFullValue = (next: boolean) => {
    setFullValue(next);
    setSeededOwn(null);
  };
  const fullObject = useMemo(
    () => (showFullValue ? parsePlainObject(fullText) : null),
    [showFullValue, fullText],
  );
  const setFromFull = (text: string) => {
    setFullText(text);
    const typed = parsePlainObject(text);
    if (!typed) return;
    const { layers, keys } = splitLayers(typed);
    const { patch, removed } = diffMergePatch(inherited, keys, pinnedValue);
    const own = { ...layers, ...(patch as object) };
    // The same value in another key order isn't a change.
    const ownText = isEqual(own, parsePlainObject(pristineValue))
      ? pristineValue
      : JSON.stringify(own, null, 2);
    setRemovedKeys(removed);
    setSeededOwn(ownText);
    setValueText(ownText);
  };
  const ownValueLines = useMemo(() => {
    if (!fullObject) return undefined;
    const { layers, keys } = splitLayers(fullObject);
    const { patch } = diffMergePatch(inherited, keys, pinnedValue);
    // Everything the Config sets: what differs, and what it restates.
    return getJsonPathsLines(fullText, [
      ...getDifferingPaths([inherited, keys]),
      ...getRestatedPaths(inherited, patch),
      ...Object.keys(layers).map((k) => [k]),
    ]);
  }, [fullObject, fullText, inherited, pinnedValue]);
  const valueError =
    showFullValue && !fullObject ? "Value must be a JSON object" : parseError;

  const ownFieldKeys = useMemo(
    () => new Set(ownFields.map((f) => f.key)),
    [ownFields],
  );
  const inheritedFields = useMemo(
    () => effectiveSchema.filter((f) => !ownFieldKeys.has(f.key)),
    [effectiveSchema, ownFieldKeys],
  );
  // Full shows the schema with the inherited fields too. It's edited there,
  // and only the Config's own fields are kept: a parent's can't be changed.
  const inheritsSchema = inheritedFields.length > 0;
  const [fullSchema, setFullSchema] = useState(false);
  const showFullSchema = fullSchema && inheritsSchema && !schemaPreviewSel;
  const schemaBox = useEasedHeight<HTMLDivElement>(showFullSchema);
  const inheritedSchemaKey = useMemo(
    () => JSON.stringify(inheritedFields),
    [inheritedFields],
  );
  const [fullSchemaText, setFullSchemaText] = useState("");
  const [seededSchema, setSeededSchema] = useState<string | null>(null);
  const [seededInheritedSchema, setSeededInheritedSchema] =
    useState(inheritedSchemaKey);
  if (
    showFullSchema &&
    canEdit &&
    (seededSchema !== schemaText ||
      seededInheritedSchema !== inheritedSchemaKey)
  ) {
    setSeededSchema(schemaText);
    setSeededInheritedSchema(inheritedSchemaKey);
    setFullSchemaText(
      compileFieldsToText(
        [...inheritedFields, ...fields],
        schemaType,
        extensible,
        schemaLang,
      ),
    );
  }
  const toggleFullSchema = (next: boolean) => {
    setFullSchema(next);
    setSeededSchema(null);
  };
  const fullParsedSchema = useMemo(
    () =>
      showFullSchema && canEdit
        ? parseSchemaText(fullSchemaText, schemaLang)
        : null,
    [showFullSchema, canEdit, fullSchemaText, schemaLang],
  );
  const fullSchemaUnparsed = !!fullParsedSchema?.error;
  // Live assist (draft only): a key the author types that the saved value lacks
  // gets an optional best-guess property in the schema, once. Saved keys stay
  // undeclared where extra fields are allowed. JSON Schema only.
  const savedKeys = useMemo(
    () => new Set(Object.keys(parsePlainObject(valueJson) ?? {})),
    [valueJson],
  );
  useEffect(() => {
    if (!canEdit) return;
    const valueObj = parsePlainObject(valueText);
    if (!valueObj) {
      setParseError(valueText.trim() ? "Value must be a JSON object" : null);
      return;
    }
    setParseError(null);
    // Adding to the schema reseeds Full, which would replace text that doesn't
    // parse yet.
    if (schemaLang !== "json" || fullSchemaUnparsed) return;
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
  }, [
    valueText,
    savedKeys,
    ancestorOwned,
    canEdit,
    schemaLang,
    fullSchemaUnparsed,
  ]);

  // The inherited fields as the editor's language gives them back, to tell
  // which of them the text has changed or dropped.
  const inheritedAsParsed = useMemo(
    () =>
      new Map(
        (showFullSchema && canEdit
          ? parseSchemaText(
              compileFieldsToText(
                inheritedFields,
                schemaType,
                extensible,
                schemaLang,
              ),
              schemaLang,
            ).fields
          : []
        ).map((f) => [f.key, f]),
      ),
    [
      showFullSchema,
      canEdit,
      inheritedFields,
      schemaType,
      extensible,
      schemaLang,
    ],
  );
  const lockedFieldKeys = useMemo(() => {
    if (!fullParsedSchema || fullParsedSchema.error) return [];
    const typed = new Map(fullParsedSchema.fields.map((f) => [f.key, f]));
    return [...inheritedAsParsed].flatMap(([key, field]) =>
      isEqual(typed.get(key), field) ? [] : [key],
    );
  }, [fullParsedSchema, inheritedAsParsed]);
  const shownParsedSchema = fullParsedSchema ?? parsedSchema;
  const shownSchemaError = shownParsedSchema.error;
  const shownSchemaWarnings = shownParsedSchema.warnings;
  // Issues are marked on their line too, where the text has one.
  const shownSchemaText = showFullSchema ? fullSchemaText : schemaText;
  const schemaLineMarks = useMemo<LineMark[]>(() => {
    if (schemaLang !== "json") return [];
    const lineOf = jsonPathLineFinder(shownSchemaText);
    const required = parsePlainObject(shownSchemaText)?.required;
    const mark = (
      path: string[],
      text: string,
      type: LineMark["type"] = "warning",
    ): LineMark[] => {
      const line = lineOf(path);
      return line === null ? [] : [{ line, text, type }];
    };
    const { error, errorPath, warnings } = shownParsedSchema;
    return [
      ...(error && errorPath !== undefined
        ? mark(["properties", errorPath], error, "error")
        : []),
      ...warnings.flatMap((w) => {
        const i = Array.isArray(required) ? required.indexOf(w.path) : -1;
        return i < 0 ? [] : mark(["required", String(i)], w.message);
      }),
      ...lockedFieldKeys.flatMap((key) => {
        const typed = fullParsedSchema?.fields.find((f) => f.key === key);
        const base = inheritedAsParsed.get(key);
        if (!typed || !base) return [];
        const text = "A Config can't change a field it inherits.";
        const i = Array.isArray(required) ? required.indexOf(key) : -1;
        return [
          ...(typed.required === base.required
            ? []
            : mark(i < 0 ? ["required"] : ["required", String(i)], text)),
          ...(isEqual({ ...typed, required: base.required }, base)
            ? []
            : mark(["properties", key], text)),
        ];
      }),
    ];
  }, [
    schemaLang,
    shownSchemaText,
    shownParsedSchema,
    lockedFieldKeys,
    fullParsedSchema,
    inheritedAsParsed,
  ]);
  const setFromFullSchema = (text: string) => {
    setFullSchemaText(text);
    const typed = parseSchemaText(text, schemaLang);
    if (typed.error) return;
    const own = typed.fields.filter((f) => !inheritedAsParsed.has(f.key));
    // The same fields aren't a change, however the text spells them.
    const ownText = isEqual(own, fields)
      ? schemaText
      : isEqual(own, parseSchemaText(pristineSchema, schemaLang).fields)
        ? pristineSchema
        : compileFieldsToText(own, schemaType, extensible, schemaLang);
    setSeededSchema(ownText);
    setSchemaText(ownText);
  };
  const setShownSchemaText = showFullSchema ? setFromFullSchema : setSchemaText;
  // Full marks the Config's own fields among the inherited ones.
  const ownSchemaLines = (
    lang: string,
    code: string,
    keys: Iterable<string>,
  ) => (showFullSchema && lang === "json" ? schemaFieldLines(code, keys) : []);
  const fullSchemaLines = useMemo(
    () =>
      showFullSchema && schemaLang === "json"
        ? schemaFieldLines(
            fullSchemaText,
            fields.map((f) => f.key),
          )
        : [],
    [showFullSchema, schemaLang, fullSchemaText, fields],
  );
  const schemaBar = (legend: boolean, ownCount: number) =>
    inheritsSchema ? (
      <SparsePatchBar
        legend={legend}
        status={
          <SparsePatchIndicator
            label={`Saves only own fields${ownCount > 0 ? "" : " (none)"}`}
            help={`A Config declares only the fields it adds. The rest come from ${listNames(inheritedSchemaFrom)}, and can't be changed here.`}
          />
        }
      >
        <SparseFullControl
          full={fullSchema}
          setFull={toggleFullSchema}
          blocked={shownSchemaError ? VIEW_SWITCH_BLOCKED : undefined}
        />
      </SparsePatchBar>
    ) : undefined;

  const canSave =
    canEdit &&
    dirty &&
    !valueError &&
    (editingProjection
      ? !parsedProjection?.error
      : !shownSchemaError && !parsedSchema.error) &&
    conflictKeys.length === 0 &&
    !saving;

  // Full text that doesn't parse yet is unsaved work too, though none of it
  // has been kept.
  const unparsedFull = (showFullValue && !fullObject) || fullSchemaUnparsed;
  const holdsPage = canEdit && (dirty || unparsedFull);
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
    setSeededOwn(null);
    setSeededSchema(null);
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
      setSaveError(e instanceof Error ? e.message : "Failed to save");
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
        e instanceof Error ? e.message : "Failed to remove projection",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleNewProjection = async () => {
    const source = newProjSource.trim();
    if (!source) throw new Error("Enter a source name");
    if (renderProjections?.[source]) {
      throw new Error(`A projection for "${source}" already exists`);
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
  // `ownKeys` puts the Sparse | Full bar on the editor.
  const readonlySchemaEditor = (
    lang: string,
    code: string,
    ownKeys?: Iterable<string>,
  ): ReactNode => {
    const own = [...(ownKeys ?? [])];
    const lines = ownSchemaLines(lang, code, own);
    return (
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
        header={ownKeys ? schemaBar(lines.length > 0, own.length) : undefined}
        highlightLines={lines}
      />
    );
  };

  // A projection reproduces named types.
  const readonlyCodeSchema = (
    lang: string,
    schemaFields: SchemaField[],
    projection?: SchemaProjection,
    ownKeys?: Iterable<string>,
  ): ReactNode =>
    readonlySchemaEditor(
      lang,
      (CODE_RENDERERS[lang] ?? fieldsToTsType)(schemaFields, {
        additionalProperties: extensible,
        projection,
      }),
      ownKeys,
    );

  // A child with no own schema still inherits its parent's; say so rather than
  // the bare "No schema defined."
  const ownSchemaEmptyState: ReactNode =
    parentKey && parentName ? (
      <Text size="md" color="text-low" as="div">
        No additional schema defined — inherits the base schema from{" "}
        <Link href={`/configs/${parentKey}`}>{parentName}</Link>.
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
        label: "Named projections",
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
                      <Tooltip content="Differs from the published version">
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
    ownKeys?: Iterable<string>,
  ): ReactNode => {
    if (sel.startsWith("proj:")) {
      const projection = projections?.[sel.slice("proj:".length)];
      // A projection that's gone renders as TypeScript.
      return readonlyCodeSchema(
        projection?.language ?? "typescript",
        schemaFields,
        projection,
        ownKeys,
      );
    }
    if (sel in CODE_RENDERERS) {
      return readonlyCodeSchema(sel, schemaFields, undefined, ownKeys);
    }
    return readonlySchemaEditor("json", prettyValue(jsonString), ownKeys);
  };

  // A Config that inherits fields always gets the editor, which carries the
  // switch to them, even with none of its own.
  const readonlySchemaColumn = (): ReactNode => {
    const schemaFields = showFullSchema ? effectiveSchema : ownFields;
    const jsonString = showFullSchema ? effectiveSchemaString : ownSchemaString;
    return (
      <>
        {columnHeader(
          "Schema",
          schemaFields.length > 0
            ? schemaFormatSelect(
                ownSchemaSel,
                setOwnSchemaSel,
                renderProjections,
              )
            : null,
        )}
        {!inheritsSchema &&
        (schemaFields.length === 0 || jsonString === null) ? (
          (ownSchemaEmptyState ?? (
            <Text size="md" color="text-low" as="div">
              No schema defined.
            </Text>
          ))
        ) : (
          <Box ref={schemaBox}>
            {renderReadonlySchema(
              ownSchemaSel,
              schemaFields,
              jsonString ?? emptySchemaText(extensible),
              renderProjections,
              inheritsSchema ? ownFieldKeys : undefined,
            )}
          </Box>
        )}
      </>
    );
  };

  const valueBar = inheritsValue ? (
    <DeepMergeBar
      help={`Only the keys this Config sets are saved. The rest come from ${listNames(inheritedValueFrom)}. Nested objects merge onto the inherited value; arrays and scalars replace it.`}
      legend={!!ownValueLines?.length}
      showAllKeys={fullValue}
      setShowAllKeys={toggleFullValue}
      blocked={valueError ? VIEW_SWITCH_BLOCKED : undefined}
    />
  ) : undefined;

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
        {schemaCodeMode ? "Use text editor" : "Use code editor"}
      </Link>
    </Flex>
  );

  const schemaHeader = columnHeader(
    "Schema",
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
        trigger={<MoreMenuTrigger label="Schema actions" />}
      >
        <DropdownMenuItem onClick={() => setShowNewProjection(true)}>
          New projection
        </DropdownMenuItem>
        {editingProjection && (
          <DropdownMenuItem
            color="red"
            onClick={() => {
              if (!saving) handleRemoveProjection();
            }}
          >
            Remove projection
          </DropdownMenuItem>
        )}
      </DropdownMenu>
    </Flex>,
  );

  // The plain text area in the code editor's place. The bar goes with it too,
  // so the view it's in is in sight and can be switched.
  const schemaTextArea = (helpText?: ReactNode) => (
    <Field
      textarea
      minRows={12}
      // As tall as the code editor grows.
      maxRows={40}
      value={shownSchemaText}
      onChange={(e) => setShownSchemaText(e.target.value)}
      helpText={helpText}
      containerStyle={helpText ? undefined : { marginBottom: 0 }}
    />
  );
  const schemaTextEditor = inheritsSchema ? (
    <Field
      helpText={schemaCtas}
      render={() => (
        <CodeTextAreaFrame header={schemaBar(false, fields.length)}>
          {schemaTextArea()}
        </CodeTextAreaFrame>
      )}
    />
  ) : (
    schemaTextArea(schemaCtas)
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
          Editing <code>{projectionSource}</code>
          {
            " updates the Config’s schema and recaptures this projection’s named types."
          }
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

  const editContent = (
    <>
      {conflictKeys.length > 0 && (
        <Callout status="warning" mb="3">
          {conflictKeys.map((k) => `"${k}"`).join(", ")}{" "}
          {conflictKeys.length === 1 ? "is" : "are"} already defined by a parent
          config. A parent always wins, so remove{" "}
          {conflictKeys.length === 1 ? "it" : "them"} from the schema to save.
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
                Value
              </Box>
            }
            value={showFullValue ? fullText : valueText}
            setValue={showFullValue ? setFromFull : setValueText}
            valueType="json"
            codeInputDefaultHeight={320}
            constantContext={constantContext}
            editorHeader={valueBar}
            editorView={showFullValue ? "full" : "sparse"}
            patchLines={ownValueLines}
          />
          {valueError && <HelperText status="error">{valueError}</HelperText>}
          {showFullValue && (
            <KeptKeysWarning
              patch="A sparse patch"
              source="inherited value"
              keys={removedKeys.map(formatConfigValuePath)}
            />
          )}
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
                <Box ref={schemaBox}>
                  {/* Remount per language: swapping Ace's mode in place can
                  leave the session unable to register keystrokes (TS most
                  often). Sparse and Full share the editor. */}
                  <CodeTextArea
                    key={schemaLang}
                    language={aceMode(schemaLang)}
                    value={shownSchemaText}
                    setValue={setShownSchemaText}
                    historyKey={showFullSchema ? "full" : "sparse"}
                    minLines={12}
                    maxLines={40}
                    showCopyButton
                    showFullscreenButton
                    // The same editor as the value's beside it.
                    slimGutter
                    matchValueDisplay
                    header={schemaBar(
                      fullSchemaLines.length > 0,
                      fields.length,
                    )}
                    highlightLines={fullSchemaLines}
                    lineMarks={schemaLineMarks}
                    // Format JSON only applies to the JSON Schema surface.
                    actions={
                      schemaLang === "json" ? (
                        <FormatJsonAction
                          value={shownSchemaText}
                          setValue={setShownSchemaText}
                        />
                      ) : null
                    }
                    helpText={schemaCtas}
                  />
                </Box>
              ) : (
                schemaTextEditor
              )}
              {shownSchemaError && (
                <HelperText status="error">{shownSchemaError}</HelperText>
              )}
              {shownSchemaWarnings.length > 0 && (
                <HelperText status="warning" mt="2">
                  {shownSchemaWarnings.map((w) => w.message).join("; ")}
                </HelperText>
              )}
              {lockedFieldKeys.length > 0 && (
                <HelperText status="warning" size="sm" mt="1">
                  A Config can&apos;t change or remove a field it inherits. Kept
                  as inherited: {lockedFieldKeys.join(", ")}
                </HelperText>
              )}
            </>
          )}
        </>,
      )}
    </>
  );

  const newProjectionModal = showNewProjection ? (
    <Modal
      open
      trackingEventModalType="config-new-projection"
      header="New projection"
      cta="Create"
      submit={handleNewProjection}
      close={() => {
        setShowNewProjection(false);
        setNewProjSource("");
        setNewProjLang("typescript");
      }}
    >
      <Field
        label="Source"
        placeholder="e.g. checkout-service"
        value={newProjSource}
        onChange={(e) => setNewProjSource(e.target.value)}
        helpText="A consumer/service name that identifies this projection."
      />
      <SelectField
        label="Language"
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
            changes={<Text weight="medium">Unsaved changes</Text>}
            saving={saving}
            saveDisabled={!canSave}
            onDiscard={handleCancel}
            onSave={handleSave}
          />,
          ribbonEl,
        )
      : null;

  // Off-draft: read-only view of this config's own stored value + schema.
  if (!canEdit) {
    return (
      <Box mt="3">
        {twoColumns(
          <>
            {columnHeader(
              "Value",
              onEditInDraft ? (
                <Button variant="outline" size="sm" onClick={onEditInDraft}>
                  Edit
                </Button>
              ) : null,
            )}
            <CodeTextArea
              language="json"
              value={showFullValue ? fullText : pristineValue}
              setValue={() => undefined}
              readOnly
              resizable
              defaultHeight={320}
              showCopyButton
              showFullscreenButton
              slimGutter
              matchValueDisplay
              header={valueBar}
              highlightLines={ownValueLines}
            />
          </>,
          readonlySchemaColumn(),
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
