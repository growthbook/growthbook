import { CONSTANT_REF_PATTERN } from "shared/validators";
import {
  FeatureInterface,
  FeatureValueType,
  SchemaField,
  SimpleSchema,
} from "shared/types/feature";
import {
  ComponentProps,
  ReactElement,
  ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Ace } from "ace-builds";
import { ConstantWithoutValue } from "shared/types/constant";
import {
  getValidation,
  parsePlainJSONObject,
  stripDefaultsForSparse,
  expandSparseToFull,
  getConfigBackingKey,
  getConfigBackingPatch,
  setConfigBacking,
  orderConfigsByLineage,
  isScopedConfig,
} from "shared/util";
import { FaRegTrashAlt } from "react-icons/fa";
import stringify from "json-stringify-pretty-compact";
import clsx from "clsx";
// eslint-disable-next-line no-restricted-imports -- the bare checkbox, inline beside a field label; @/ui/Checkbox brings its own label and layout
import { Box, Checkbox as RadixCheckbox, Flex } from "@radix-ui/themes";
import { PiCaretDownFill, PiPlusBold } from "react-icons/pi";
import Link from "@/ui/Link";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuGroup,
} from "@/ui/DropdownMenu";
import { formatJSON } from "@/services/features";
import Field from "@/components/Forms/Field";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import SelectField from "@/components/Forms/SelectField";
import MultiSelectField from "@/ui/MultiSelectField";
import Modal from "@/components/Modal";
import { GBAddCircle } from "@/components/Icons";
import Tooltip from "@/components/Tooltip/Tooltip";
import TextField from "@/ui/TextField";
import RadioGroup from "@/ui/RadioGroup";
import ConfigOverrideEditor, {
  hasNoOverrides,
} from "@/components/Features/ConfigOverrideEditor";
import ConfigOptionLabel from "@/components/Configs/ConfigOptionLabel";
import SchemaValueForm from "@/components/Features/SchemaValueForm";
import SegmentedControl from "@/ui/SegmentedControl";
import CodeTextArea, {
  FIVE_LINES_HEIGHT,
  LineMark,
} from "@/components/Forms/CodeTextArea";
import FormatJsonAction from "@/components/Features/FormatJsonAction";
import FieldIndicator, {
  CopyFieldIndicator,
  FieldIndicatorCorner,
} from "@/ui/FieldIndicator";
import { EditIcon } from "@/ui/ActionIcons";
import UITooltip from "@/ui/Tooltip";
import Text from "@/ui/Text";
import useEasedHeight from "@/hooks/useEasedHeight";
import SparsePatchToggle from "@/components/Features/SparsePatchToggle";
import EmptyStringConfirm from "@/components/Features/EmptyStringConfirm";
import SparseValueEditor from "@/components/Features/SparseValueEditor";
import InsertConstantButton, {
  UsedConstantTags,
} from "@/components/Constants/InsertConstantButton";
import {
  addJsonConstantExtends,
  insertRefAtCursor,
} from "@/components/Constants/jsonConstantInsert";
import { ConfigEnvironmentsBadge } from "./ConfigValueBadges";
import { useEditorDiffLines } from "./ValueDiffContext";

export interface Props {
  valueType?: FeatureValueType;
  label?: string | ReactNode;
  value: string;
  setValue: (v: string) => void;
  id: string;
  helpText?: ReactNode;
  type?: string;
  placeholder?: string;
  feature?: FeatureInterface;
  // Used to scope the "Insert constant" picker. Defaults to the feature's project.
  project?: string;
  // Enables the constant picker when editing a constant's own value (rather than
  // a feature value). `excludeKeys` scrubs the constant itself + cycle-creating
  // options.
  constantContext?: { project?: string; excludeKeys?: string[] };
  renderJSONInline?: boolean;
  disabled?: boolean;
  useDropdown?: boolean;
  codeInputDefaultHeight?: number;
  // Number fields fill their container rather than sitting at a fixed width.
  fullWidth?: boolean;
  // A JSON editor opens focused.
  autoFocus?: boolean;
  // Marks in a JSON editor's gutter.
  lineMarks?: LineMark[];
  // A slim bar inside a JSON editor, above its first line.
  editorHeader?: ReactNode;
  // Which form of the value a JSON editor's text is, when it switches.
  editorView?: string;
  // Lines of a JSON editor's text that a sparse value changes, highlighted.
  patchLines?: number[];
  // In a table cell: smaller constant tags.
  compact?: boolean;
  size?: ComponentProps<typeof Field>["size"];
  // JSON features only. Whether this rule value is a sparse patch (merged onto
  // the feature default). When `setSparse` is provided and the feature default
  // is a plain object, the sparse switch renders in the editor's bar.
  sparse?: boolean;
  setSparse?: (sparse: boolean) => void;
  // Tighter sparse editor layout for embedded contexts (e.g. ramp step editors).
  condensed?: boolean;
  // A sparse value opens showing the full value, for one that's being created.
  sparseStartsFull?: boolean;
  // JSON features only. Offers a "Use a config" picker: instead of authoring the
  // value directly, back it with a config (its base JSON + schema), with the
  // value acting as an override patch. Serializes to an internal `@config:` ref.
  allowConfigBacking?: boolean;
  // When set, restricts the config-backing picker to these config keys (e.g. a
  // rule may only override with the feature default's config or its children).
  configBackingOptionKeys?: string[];
  // Rule mode: keep the override-patch editor visible even when a config is
  // selected (a rule layers its own patch on top of the chosen config). When
  // false (default-value mode), selecting a config hides the editor.
  configBackingShowPatch?: boolean;
  // Rule mode: require a config (no "None" option) — a rule on a config-backed
  // feature always serves the default's config or a compatible child.
  lockConfigBacking?: boolean;
  // Among other values (variations): a Config's override editor waits behind
  // an "Add overrides" link until there's an override to show.
  collapseEmptyOverrides?: boolean;
  confirmEmptyString?: boolean;
  emptyStringConfirmed?: boolean;
  setEmptyStringConfirmed?: (confirmed: boolean) => void;
  // False to edit a value as JSON even where its schema has a form.
  schemaForm?: boolean;
}

export default function FeatureValueField(props: Props) {
  const {
    valueType,
    label,
    value,
    setValue,
    id,
    helpText,
    placeholder,
    feature,
    project,
    constantContext,
    renderJSONInline,
    disabled = false,
    useDropdown = false,
    codeInputDefaultHeight,
    fullWidth = false,
    autoFocus = false,
    lineMarks,
    editorHeader,
    editorView,
    patchLines,
    compact = false,
    size,
    sparse,
    setSparse,
    condensed = false,
    sparseStartsFull = false,
    allowConfigBacking = false,
    configBackingOptionKeys,
    configBackingShowPatch = false,
    lockConfigBacking = false,
    collapseEmptyOverrides = false,
    confirmEmptyString = false,
    emptyStringConfirmed = false,
    setEmptyStringConfirmed,
    schemaForm = true,
  } = props;
  const { hasCommercialFeature } = useUser();
  const { configs } = useDefinitions();
  const hasJsonValidator = hasCommercialFeature("json-validation");
  const { simpleSchema, validationEnabled } = feature
    ? getValidation(feature)
    : { simpleSchema: null, validationEnabled: null };

  // Constant-picker wiring. Only offered in a feature context (where `@const:`
  // references get resolved at payload build time) — not for standalone
  // experiment values. `pickerProject` scopes which constants are offered.
  const constantsResolve = !!feature || !!constantContext;
  const showConstantPicker = constantsResolve && !disabled;
  const pickerProject = constantContext?.project ?? project ?? feature?.project;
  const pickerExcludeKeys = constantContext?.excludeKeys;
  // Tags for the constants the value references, shown under the field even
  // when it's read-only; none at all without a reference.
  const usedConstantTags =
    constantsResolve &&
    (valueType === "string" || valueType === "json") &&
    new RegExp(CONSTANT_REF_PATTERN).test(value) ? (
      <UsedConstantTags
        value={value}
        valueType={valueType}
        project={pickerProject}
        compact={compact}
      />
    ) : null;
  const jsonEditorRef = useRef<Ace.Editor | null>(null);
  const [schemaView, setSchemaView] = useState<"form" | "json">("form");
  // The sparse switch swaps a tall editor for a short one, or back.
  const jsonEditorBox = useEasedHeight<HTMLDivElement>(!!sparse);
  const stringInputRef = useRef<HTMLTextAreaElement | null>(null);

  // Insert `{{ @const:key }}` at the cursor of the plain string field. Uses
  // execCommand so the edit lands in the textarea's native undo/redo history
  // (and its input event drives the controlled onChange); falls back to a direct
  // splice if execCommand is unavailable.
  const insertStringConstant = (constant: ConstantWithoutValue): boolean => {
    const ref = `{{ @const:${constant.key} }}`;
    const el = stringInputRef.current;
    if (!el) {
      setValue(value + ref);
      return true;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? start;
    el.focus();
    el.setSelectionRange(start, end);
    if (!document.execCommand("insertText", false, ref)) {
      setValue(value.slice(0, start) + ref + value.slice(end));
      requestAnimationFrame(() => {
        el.focus();
        const pos = start + ref.length;
        el.setSelectionRange(pos, pos);
      });
    }
    return true;
  };

  // Cursor-aware insertion into the JSON code editor: a JSON constant becomes a
  // new object entry; a string constant is interpolated into the current string
  // literal. Clicks in an invalid context are ignored.
  const insertJsonConstant = (constant: ConstantWithoutValue): boolean => {
    const editor = jsonEditorRef.current;
    if (!editor) return false;
    try {
      const text = editor.getValue();
      // JSON constants are objects composed via `$extends`, so add the ref to
      // the value's `$extends` array (rebuilding the whole value, which also
      // normalizes it to one key/element per line). String constants are
      // interpolated into the string literal at the cursor.
      if (constant.type === "json") {
        const next = addJsonConstantExtends(text, constant.key);
        if (next === null) return false;
        editor.setValue(next, -1);
        editor.focus();
        return true;
      }
      return insertRefAtCursor(editor, `{{ @const:${constant.key} }}`);
    } catch {
      // The Ace editor can be torn down (e.g. tab unmount) — fail gracefully.
      return false;
    }
  };

  // A whole-value JSON code editor marks the fields that differ from its
  // sibling values; a sparse patch's editor does its own.
  const codeEditorDiffLines = useEditorDiffLines(
    valueType === "json" && !sparse && !allowConfigBacking ? value : null,
  );

  // Local buffer for the config-backed override editor. The stored value
  // round-trips through JSON parse/recompose (to inject the `@config:` ref),
  // which would normalize/clobber in-progress text on every keystroke. The
  // buffer preserves exactly what the user typed and is only re-derived when the
  // stored value changes from outside this editor (e.g. switching configs).
  const [configPatchDraft, setConfigPatchDraft] = useState<string | null>(null);
  const [overridesOpen, setOverridesOpen] = useState(false);
  const [lastComposedValue, setLastComposedValue] = useState<string | null>(
    null,
  );
  // The config the value was last backed by. While editing, a momentarily
  // invalid-JSON patch makes getConfigBackingKey(value) return null; without
  // this, a locked rule would silently fall back to the subtree root (the base)
  // and recompose against it — changing the served value on a keystroke.
  const [lastBackingKey, setLastBackingKey] = useState<string | null>(null);

  // A config-backed default value serves the config as-is — this mode has no
  // patch editor (configBackingShowPatch off). Strip any orphaned override keys
  // left behind from JSON authored before a config was selected; otherwise they
  // merge in invisibly (and fail the config's schema) with no way to clear them.
  useEffect(() => {
    if (valueType !== "json" || !allowConfigBacking || configBackingShowPatch) {
      return;
    }
    const key = getConfigBackingKey(value);
    if (!key) return;
    const existingPatch = getConfigBackingPatch(value);
    if (existingPatch === "{}" || existingPatch === "") return;
    const cleaned = setConfigBacking(key, "{}");
    if (cleaned !== value) setValue(cleaned);
  }, [value, valueType, allowConfigBacking, configBackingShowPatch, setValue]);

  // Sparse patch mode: the value is a partial object merged onto the default.
  // Without an object default there's nothing to merge onto, so it replaces it.
  const defaultValue = feature?.defaultValue ?? "";
  const defaultObject = useMemo(
    () => parsePlainJSONObject(defaultValue),
    [defaultValue],
  );
  const defaultIsObject = defaultObject !== null;
  const sparseToggle =
    valueType === "json" && setSparse && !disabled ? (
      <SparsePatchToggle
        checked={!!sparse}
        defaultIsObject={defaultIsObject}
        onChange={(checked) => {
          // Switching modes rewrites the value, so the editor isn't left with a
          // default-laden patch (on) or a bare patch shown as the full value (off).
          const def = feature?.defaultValue ?? "";
          setValue(
            checked
              ? stripDefaultsForSparse(value, def)
              : expandSparseToFull(value, def),
          );
          setSparse(checked);
        }}
      />
    ) : null;

  // A sparse value is a patch of an object, which only an object's form shows.
  const sparseBase =
    sparse && simpleSchema?.type === "object" ? defaultObject : null;
  if (
    schemaForm &&
    validationEnabled &&
    hasJsonValidator &&
    valueType === "json" &&
    simpleSchema &&
    (!sparse || simpleSchema.type === "object")
  ) {
    if (simpleSchema.type === "object" && renderJSONInline) {
      return (
        <>
          <SchemaFormFrame
            label={label}
            // The JSON editor holds the switch in its own bar.
            start={
              schemaView === "form" && defaultIsObject ? sparseToggle : null
            }
            view={schemaView}
            setView={setSchemaView}
          >
            {schemaView === "form" ? (
              <SchemaValueForm
                fields={simpleSchema.fields}
                value={value}
                setValue={setValue}
                base={sparseBase}
                disabled={disabled}
              />
            ) : (
              <FeatureValueField
                {...props}
                schemaForm={false}
                label={undefined}
                helpText={undefined}
              />
            )}
          </SchemaFormFrame>
          {helpText && (
            <Text as="p" size="sm" color="text-low">
              {helpText}
            </Text>
          )}
        </>
      );
    }
    return (
      <>
        {/* The schema's form has no bar to hold the switch. */}
        {sparseToggle && defaultIsObject ? (
          <Box mb="1">{sparseToggle}</Box>
        ) : null}
        <SimpleSchemaEditor
          schema={simpleSchema}
          base={sparseBase}
          value={value}
          setValue={setValue}
          renderInline={renderJSONInline}
          label={label}
          placeholder={placeholder}
          disabled={disabled}
        />
        {helpText && (
          <Text as="p" size="sm" color="text-low">
            {helpText}
          </Text>
        )}
      </>
    );
  }
  if (valueType === "boolean" && useDropdown) {
    return (
      <SelectField
        options={[
          { label: "TRUE", value: "true" },
          { label: "FALSE", value: "false" },
        ]}
        isSearchable={false}
        value={value}
        onChange={(v) => {
          setValue(v);
        }}
        label={label}
        disabled={disabled}
        size={size}
      />
    );
  }

  if (valueType === "boolean" && !useDropdown) {
    return (
      <div className={clsx("form-group", { "mb-0": label === undefined })}>
        {label !== undefined && (
          <Text as="label" weight="semibold">
            {label}
          </Text>
        )}
        <div>
          <RadioGroup
            disabled={disabled}
            options={[
              {
                label: "TRUE",
                value: "true",
              },
              {
                label: "FALSE",
                value: "false",
              },
            ]}
            value={value}
            setValue={(v) => {
              setValue(v);
            }}
          />
        </div>
        {helpText && (
          <Text as="p" size="sm" color="text-low">
            {helpText}
          </Text>
        )}
      </div>
    );
  }

  if (valueType === "json" && allowConfigBacking) {
    // Configs eligible to back this value: JSON-typed, in scope, not archived,
    // and not an env/project flavor (those are variants of another config, never
    // an independent base). A caller may further restrict (e.g. to a subtree).
    const backingProject = project ?? feature?.project ?? "";
    const optionKeySet = configBackingOptionKeys
      ? new Set(configBackingOptionKeys)
      : null;
    const eligibleConfigs = configs.filter(
      (c) =>
        !c.archived &&
        !isScopedConfig(c) &&
        (!c.project || !backingProject || c.project === backingProject) &&
        (!optionKeySet || optionKeySet.has(c.key)),
    );
    const backedKey = getConfigBackingKey(value);
    // No live configs in scope (and not already backed) → skip the picker
    // entirely and fall through to the plain JSON editor below.
    if (eligibleConfigs.length > 0 || backedKey !== null) {
      // When locked (config-backed default/rules) and the value doesn't name its
      // own config, resolve to the base — the first `configBackingOptionKeys`
      // entry (getConfigSubtree lists the root first), which `eligibleConfigs`
      // (in definitions order) does NOT preserve. Fall back to any eligible.
      const eligibleKeys = new Set(eligibleConfigs.map((c) => c.key));
      const baseOptionKey =
        configBackingOptionKeys?.find((k) => eligibleKeys.has(k)) ??
        eligibleConfigs[0]?.key ??
        null;
      // Mid-edit with an unparseable patch, `backedKey` reads null even though
      // the backing hasn't changed — hold the last one so a locked rule doesn't
      // silently re-point to the base. Only trust it while this editor owns the
      // value (our own compose round-trip), else the value changed from outside.
      const editingOwnValue =
        configPatchDraft !== null && value === lastComposedValue;
      const preservedKey = editingOwnValue ? lastBackingKey : null;
      const configKey =
        backedKey ?? preservedKey ?? (lockConfigBacking ? baseOptionKey : null);
      const isBacked = configKey !== null;
      // When backed, the value's own keys are an override patch on the config;
      // otherwise the whole value is authored directly (and becomes the patch if a
      // config is later attached). The extracted patch is compact JSON (storage
      // form) — expand it for the editor so objects don't collapse onto one line.
      const rawStoredPatch =
        backedKey !== null ? getConfigBackingPatch(value) : value;
      const storedPatch =
        valueType === "json"
          ? (formatJSON(rawStoredPatch) ?? rawStoredPatch)
          : rawStoredPatch;
      // Prefer the local draft while editing (preserves raw text through the
      // recompose round-trip); fall back to the stored patch when the value
      // changed from outside this editor.
      const patch =
        configPatchDraft !== null && value === lastComposedValue
          ? configPatchDraft
          : storedPatch;
      // Compose the patch back with the config ref and emit, buffering raw text.
      const emitPatch = (p: string) => {
        setConfigPatchDraft(p);
        // Remember the backing as-of-emit so the next render can hold it if `p`
        // is momentarily unparseable (getConfigBackingKey would read null).
        setLastBackingKey(configKey);
        const composed = isBacked ? setConfigBacking(configKey, p) : p;
        setLastComposedValue(composed);
        setValue(composed);
      };
      // Rule mode keeps the patch editor visible alongside the config picker;
      // default-value mode hides it once a config is chosen.
      const showPatchEditor = configBackingShowPatch || !isBacked;
      // With no overrides to add, the value is the Config itself, so the
      // picker sits on the field's own label.
      const isExactConfig = isBacked && !configBackingShowPatch;
      const overridesEmpty = isBacked && hasNoOverrides(patch);
      // Once shown, the editor stays, so removing the last override doesn't
      // fold it away mid-edit.
      if (collapseEmptyOverrides && !overridesEmpty && !overridesOpen) {
        setOverridesOpen(true);
      }
      const overridesCollapsed =
        collapseEmptyOverrides && overridesEmpty && !overridesOpen;

      // Selecting a config wraps the current patch as the override; clearing it
      // (unlocked only) unwraps the patch back into a plain value. In default-value
      // mode (no patch editor) the config serves as-is, so drop any prior keys
      // rather than stranding them as a hidden patch.
      const selectConfig = (key: string | null) => {
        const nextPatch = key && !configBackingShowPatch ? "{}" : patch;
        const composed = key ? setConfigBacking(key, nextPatch) : patch;
        setLastComposedValue(composed);
        setValue(composed);
      };
      // The current backing config may be archived (or out of scope), so it's
      // absent from `eligibleConfigs` — fall back to the full list so an existing
      // backing still displays instead of collapsing to "None". Flag the archived
      // state so the degraded backing reads honestly.
      const selectedConfig =
        eligibleConfigs.find((c) => c.key === configKey) ??
        (configKey ? (configs.find((c) => c.key === configKey) ?? null) : null);
      const selectedConfigLabel = selectedConfig
        ? selectedConfig.archived
          ? `${selectedConfig.name} (archived)`
          : selectedConfig.name
        : "None";

      return (
        <Box mb="4">
          {label !== undefined && !isExactConfig && (
            <Box mb="1" mt="3">
              <Text as="label" weight="semibold">
                {label}
              </Text>
            </Box>
          )}
          <Box
            className={
              configBackingShowPatch ? "bg-highlight rounded" : undefined
            }
            p={configBackingShowPatch ? "3" : undefined}
            mt={isExactConfig && label !== undefined ? "3" : undefined}
          >
            <Flex align="center" gap="2">
              {isExactConfig ? (
                <Text as="label" weight="semibold" mb="0">
                  {typeof label === "string"
                    ? `${label}:`
                    : (label ?? "Config:")}
                </Text>
              ) : (
                <Text as="label" weight="medium" mb="0">
                  Based on Config:
                </Text>
              )}
              {disabled ? (
                <Text>{selectedConfigLabel}</Text>
              ) : (
                <DropdownMenu
                  trigger={
                    <Link
                      type="button"
                      style={{ color: "var(--color-text-high)" }}
                    >
                      <Flex as="span" align="center" gap="1">
                        <Text>{selectedConfigLabel}</Text>
                        <PiCaretDownFill />
                      </Flex>
                    </Link>
                  }
                  menuPlacement="start"
                  variant="soft"
                >
                  <DropdownMenuGroup>
                    {!lockConfigBacking && (
                      <DropdownMenuItem onClick={() => selectConfig(null)}>
                        None
                      </DropdownMenuItem>
                    )}
                    {orderConfigsByLineage(eligibleConfigs).map(
                      ({ config: c, depth }) => (
                        <DropdownMenuItem
                          key={c.key}
                          onClick={() => selectConfig(c.key)}
                        >
                          <ConfigOptionLabel
                            name={c.name}
                            configKey={c.key}
                            depth={depth}
                          />
                        </DropdownMenuItem>
                      ),
                    )}
                  </DropdownMenuGroup>
                </DropdownMenu>
              )}
              {configKey ? (
                <ConfigEnvironmentsBadge
                  configKey={configKey}
                  project={backingProject}
                />
              ) : null}
              {overridesCollapsed && showPatchEditor && !disabled ? (
                <Box ml="auto">
                  <Link type="button" onClick={() => setOverridesOpen(true)}>
                    <Flex as="span" align="center" gap="1">
                      <PiPlusBold /> Add overrides
                    </Flex>
                  </Link>
                </Box>
              ) : null}
            </Flex>
            {showPatchEditor && !overridesCollapsed && (
              <Box mt="3">
                {isBacked && configKey && valueType === "json" ? (
                  <ConfigOverrideEditor
                    configKey={configKey}
                    patch={patch}
                    setPatch={emitPatch}
                    constantContext={{
                      project: pickerProject,
                      excludeKeys: pickerExcludeKeys,
                    }}
                    disabled={disabled}
                  />
                ) : (
                  <FeatureValueField
                    valueType={valueType}
                    value={patch}
                    setValue={emitPatch}
                    id={id}
                    placeholder={placeholder}
                    feature={feature}
                    project={project}
                    constantContext={constantContext}
                    renderJSONInline={renderJSONInline}
                    disabled={disabled}
                    codeInputDefaultHeight={codeInputDefaultHeight}
                    sparse={configBackingShowPatch ? sparse : undefined}
                  />
                )}
              </Box>
            )}
          </Box>
          {helpText && (
            <Text as="p" size="sm" color="text-low">
              {helpText}
            </Text>
          )}
        </Box>
      );
    }
  }

  const labelText =
    label !== undefined ? (
      <Text as="label" weight="semibold" mb="0">
        {label}
      </Text>
    ) : null;

  if (valueType === "json") {
    const isSparse = !!sparse;

    // Cursor-aware insertion targets the Ace editor (the whole-value editor or
    // the sparse one), among its own buttons.
    const editorInsertButton = showConstantPicker ? (
      <InsertConstantButton
        valueType="json"
        project={pickerProject}
        excludeKeys={pickerExcludeKeys}
        onInsert={insertJsonConstant}
      />
    ) : null;

    const labelRow = labelText ? <Box mb="1">{labelText}</Box> : null;

    const codeEditorHelpText =
      helpText || usedConstantTags ? (
        <Box style={{ minWidth: 0 }}>
          {helpText}
          {usedConstantTags}
        </Box>
      ) : undefined;

    // One editor for both states of the switch, so flipping it keeps the bar
    // and the cursor where they are.
    if (isSparse || sparseToggle) {
      return (
        <Box mb="3" ref={jsonEditorBox}>
          {labelRow}
          <SparseValueEditor
            sparse={isSparse}
            barStart={sparseToggle}
            actions={editorInsertButton}
            value={value}
            setValue={setValue}
            defaultValue={feature?.defaultValue}
            label={label}
            placeholder={placeholder}
            disabled={disabled}
            defaultHeight={codeInputDefaultHeight}
            condensed={condensed}
            startFull={sparseStartsFull}
            onEditorLoad={(e) => (jsonEditorRef.current = e)}
            helpText={isSparse ? usedConstantTags : codeEditorHelpText}
            highlightLines={isSparse ? undefined : codeEditorDiffLines}
            lineMarks={lineMarks}
            autoFocus={autoFocus}
          />
        </Box>
      );
    }

    return (
      <Box mb="3">
        <CodeTextArea
          label={label}
          language="json"
          value={value}
          setValue={setValue}
          helpText={codeEditorHelpText}
          actions={
            disabled ? null : (
              <>
                {editorInsertButton}
                <FormatJsonAction value={value} setValue={setValue} />
              </>
            )
          }
          placeholder={placeholder}
          disabled={disabled}
          resizable={true}
          defaultHeight={codeInputDefaultHeight}
          showCopyButton
          showFullscreenButton
          slimGutter
          onEditorLoad={(e) => (jsonEditorRef.current = e)}
          highlightLines={patchLines ?? codeEditorDiffLines}
          lineMarks={lineMarks}
          header={editorHeader}
          historyKey={editorView}
          matchValueDisplay
          autoFocus={autoFocus}
        />
      </Box>
    );
  }

  const emptyStringConfirmField = confirmEmptyString ? (
    <EmptyStringConfirm
      id={`${id}-empty-string`}
      valueType={valueType}
      value={value}
      checked={emptyStringConfirmed}
      setChecked={(checked) => setEmptyStringConfirmed?.(checked)}
    />
  ) : null;

  // Schema-aware input for string/number flags; values are raw scalars, so bypass JSON encoding.
  if (
    validationEnabled &&
    hasJsonValidator &&
    (valueType === "string" || valueType === "number") &&
    simpleSchema?.type === "primitive"
  ) {
    const field = simpleSchema.fields[0];
    const typeMatches =
      !!field &&
      (valueType === "string"
        ? field.type === "string"
        : field.type === "integer" || field.type === "float");
    if (field && typeMatches) {
      return (
        <>
          <SimpleSchemaPrimitiveEditor
            field={field}
            value={
              valueType === "number"
                ? value === ""
                  ? undefined
                  : parseFloat(value)
                : value
            }
            setValue={(v) => setValue(v == null ? "" : String(v))}
            label={label}
            showDescription={true}
            disabled={disabled}
          />
          {helpText && (
            <Text as="p" size="sm" color="text-low">
              {helpText}
            </Text>
          )}
          {emptyStringConfirmField}
        </>
      );
    }
  }

  const stringInsertButton =
    valueType === "string" && showConstantPicker ? (
      <InsertConstantButton
        valueType="string"
        project={pickerProject}
        excludeKeys={pickerExcludeKeys}
        onInsert={insertStringConstant}
      />
    ) : null;

  const field =
    valueType === "string" ? (
      <TextField
        multiline
        ref={stringInputRef}
        label={label}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          setValue(e.target.value);
        }}
        helpText={
          helpText || usedConstantTags ? (
            <>
              {helpText}
              {usedConstantTags}
            </>
          ) : undefined
        }
        append={
          <Flex align="center" style={{ margin: "0 -6px 0 -4px" }}>
            {stringInsertButton}
            <CopyFieldIndicator value={value} reveal />
          </Flex>
        }
        disabled={disabled}
      />
    ) : (
      <Field
        size={size}
        ref={stringInputRef}
        label={label}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          setValue(e.target.value);
        }}
        {...(valueType === "number" && {
          type: "number",
          step: "any",
          min: "any",
          max: "any",
        })}
        helpText={helpText}
        style={
          valueType === undefined
            ? { width: 80 }
            : valueType === "number" && !fullWidth
              ? { width: 120 }
              : undefined
        }
        disabled={disabled}
      />
    );

  return (
    <>
      {field}
      {emptyStringConfirmField}
    </>
  );
}

function SimpleSchemaPrimitiveEditor<T = unknown>({
  field,
  value,
  setValue,
  label,
  showDescription,
  disabled = false,
}: {
  field: SchemaField;
  value: T;
  setValue: (value: T) => void;
  label?: ReactNode;
  showDescription?: boolean;
  disabled?: boolean;
}): ReactElement {
  const uuid = useId();

  const isset = value !== null && value !== undefined;

  let containerClassName = "";
  let labelClassName = "";
  if (!field.required) {
    const checkbox = (
      <UITooltip content="Whether or not to include this optional field">
        <RadixCheckbox
          size="1"
          aria-label="Include this optional field"
          name={`${uuid}_required`}
          style={{
            verticalAlign: "middle",
            marginLeft: "var(--space-1)",
            marginRight: "var(--space-2)",
          }}
          checked={isset}
          disabled={disabled}
          onCheckedChange={(checked) => {
            if (!isset && checked === true) {
              setValue(
                (field.type === "boolean"
                  ? false
                  : field.type === "string"
                    ? ""
                    : 0) as T,
              );
            } else if (checked !== true) {
              setValue(undefined as T);
            }
          }}
        />
      </UITooltip>
    );

    if (!label) {
      containerClassName = "d-flex align-items-center";
      labelClassName = "mb-0";
    }

    label = (
      <>
        {label} {checkbox}
      </>
    );
  }

  const helpText =
    showDescription && field.description ? field.description : "";

  if (field.enum?.length && field.type !== "boolean") {
    return (
      <SelectField
        options={field.enum.map((v) => ({
          label: v,
          value: v,
        }))}
        value={(value ?? "") + ""}
        onChange={(v) => {
          // If the field is a number, we need to convert the value to a number
          if (field.type === "float" || field.type === "integer") {
            setValue(parseFloat(v) as T);
          } else {
            setValue(v as T);
          }
        }}
        containerClassName={containerClassName}
        labelClassName={labelClassName}
        label={label}
        disabled={(!field.required && !isset) || disabled}
        helpText={helpText}
      />
    );
  }

  switch (field.type) {
    case "boolean":
      return label ? (
        <div className={clsx("form-group", containerClassName)}>
          <label htmlFor={uuid} className={labelClassName}>
            {label}
          </label>
          <div>
            <RadioGroup
              options={[
                {
                  label: "TRUE",
                  value: "true",
                },
                {
                  label: "FALSE",
                  value: "false",
                },
              ]}
              value={value ? "true" : "false"}
              setValue={(v) => {
                setValue((v === "true") as T);
              }}
              disabled={(!field.required && !isset) || disabled}
            />
          </div>
          {helpText && (
            <small className="form-text text-muted">{helpText}</small>
          )}
        </div>
      ) : (
        <>
          <div>
            <RadioGroup
              options={[
                {
                  label: "TRUE",
                  value: "true",
                },
                {
                  label: "FALSE",
                  value: "false",
                },
              ]}
              value={value ? "true" : "false"}
              setValue={(v) => {
                setValue((v === "true") as T);
              }}
              disabled={(!field.required && !isset) || disabled}
            />
          </div>
          {helpText && (
            <small className="form-text text-muted">{helpText}</small>
          )}
        </>
      );
    case "string":
      return (
        <Field
          containerClassName={containerClassName}
          labelClassName={labelClassName}
          label={label}
          value={(value ?? "") + ""}
          onChange={(e) => {
            setValue(e.target.value as T);
          }}
          minLength={field.min}
          maxLength={field.max}
          required={field.required}
          style={{ minWidth: 120 }}
          disabled={(!field.required && !isset) || disabled}
          helpText={helpText}
        />
      );
    case "integer":
    case "float":
      return (
        <NumberSchemaField
          field={field}
          value={value}
          setValue={setValue}
          label={label}
          labelClassName={labelClassName}
          containerClassName={containerClassName}
          helpText={helpText}
          disabled={(!field.required && !isset) || disabled}
        />
      );
  }
}

function parseNumberInput(
  value: string,
): { valid: true; value: number | undefined } | { valid: false } {
  if (value === "") {
    return { valid: true, value: undefined };
  }

  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? { valid: true, value: parsed }
    : { valid: false };
}

// Keeps in-progress text in local state so typing e.g. "1.05" isn't reformatted mid-keystroke.
function NumberSchemaField<T = unknown>({
  field,
  value,
  setValue,
  label,
  labelClassName,
  containerClassName,
  helpText,
  disabled = false,
}: {
  field: SchemaField;
  value: T;
  setValue: (value: T) => void;
  label?: ReactNode;
  labelClassName?: string;
  containerClassName?: string;
  helpText?: ReactNode;
  disabled?: boolean;
}): ReactElement {
  const numericValue =
    (value ?? null) === null ? undefined : (value as unknown as number);

  const [text, setText] = useState(
    numericValue === undefined ? "" : String(numericValue),
  );

  useEffect(() => {
    setText((currentText) => {
      const parsed = parseNumberInput(currentText);
      if (parsed.valid && parsed.value === numericValue) return currentText;
      return numericValue === undefined ? "" : String(numericValue);
    });
  }, [numericValue]);

  return (
    <Field
      containerClassName={containerClassName}
      labelClassName={labelClassName}
      label={label}
      value={text}
      onChange={(e) => {
        const raw = e.target.value;
        const parsed = parseNumberInput(raw);
        setText(raw);
        if (parsed.valid) {
          setValue(parsed.value as T);
        }
      }}
      type="number"
      step={field.type === "integer" ? "1" : "any"}
      min={field.min}
      max={field.max}
      required={field.required}
      style={{ minWidth: 80 }}
      disabled={disabled}
      helpText={helpText}
    />
  );
}

// The Config editor's frame around a schema's form: what goes with the form on
// the left, Form | JSON on the right.
function SchemaFormFrame({
  label,
  start,
  view,
  setView,
  children,
}: {
  label?: ReactNode;
  start?: ReactNode;
  view: "form" | "json";
  setView: (view: "form" | "json") => void;
  children: ReactNode;
}) {
  return (
    <Box mb="3">
      {label ? (
        <Box mb="1">
          <Text as="label" weight="semibold">
            {label}
          </Text>
        </Box>
      ) : null}
      <Box
        className="bg-highlight"
        p="3"
        style={{ borderRadius: "var(--radius-2)" }}
      >
        <Flex align="center" justify="between" gap="3" mb="2">
          <Box>{start}</Box>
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
        </Flex>
        {children}
      </Box>
    </Box>
  );
}

function SimpleSchemaEditor({
  schema,
  base,
  value,
  setValue,
  renderInline,
  label,
  placeholder,
  disabled = false,
}: {
  schema: SimpleSchema;
  // What a sparse value of an object merges onto.
  base?: Record<string, unknown> | null;
  value: string;
  setValue: (value: string) => void;
  renderInline?: boolean;
  label?: string | ReactNode;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [tempValue, setTempValue] = useState(value);

  const fallback = (
    <JSONCodeEditor
      value={value}
      setValue={setValue}
      label={label}
      placeholder={placeholder}
      disabled={disabled}
    />
  );

  let valueParsed: unknown = null;
  try {
    valueParsed = value ? JSON.parse(value) : null;
  } catch (e) {
    // Ignore
  }

  // Single primitive value
  if (schema.type === "primitive") {
    const field = schema.fields[0];
    if (!field) return fallback;

    return (
      <SimpleSchemaPrimitiveEditor
        field={field}
        value={valueParsed}
        setValue={(v) => setValue(JSON.stringify(v))}
        label={label}
        showDescription={true}
        disabled={disabled}
      />
    );
  }
  // Array of primitive values (using multi-select)
  if (schema.type === "primitive[]") {
    const field = schema.fields[0];
    if (!field) return fallback;
    // Don't really know what to render for an array of booleans
    if (field.type === "boolean") return fallback;
    if (!valueParsed) valueParsed = [];
    if (!Array.isArray(valueParsed)) return fallback;

    const options = field.enum.length
      ? field.enum.map((v) => ({
          label: v,
          value: v,
        }))
      : valueParsed.map((v) => ({
          label: v + "",
          value: v + "",
        }));

    return (
      <MultiSelectField
        options={options}
        value={valueParsed.map((v) => v + "")}
        onChange={(v) => {
          // If the field is a number, we need to convert the value to a number
          if (field.type === "float" || field.type === "integer") {
            setValue(
              JSON.stringify(
                v.map((v) => parseFloat(v)).filter((v) => !isNaN(v)),
              ),
            );
          } else {
            setValue(JSON.stringify(v));
          }
        }}
        placeholder="Select options"
        creatable={!field.enum.length}
        label={label}
        disabled={disabled}
      />
    );
  }

  if (!renderInline) {
    return (
      <>
        {open ? (
          <Modal
            trackingEventModalType=""
            open={true}
            header="Edit Value"
            size="lg"
            close={() => {
              setOpen(false);
            }}
            submit={async () => {
              setValue(tempValue);
            }}
            cta="Save"
            // Render with a higher z-index so it sits on top of other open modals
            increasedElevation={true}
          >
            <SimpleSchemaObjectArrayEditor
              type={schema.type}
              base={base}
              value={tempValue}
              setValue={setTempValue}
              fields={schema.fields}
              label={label}
              placeholder={placeholder}
              disabled={disabled}
            />
          </Modal>
        ) : null}
        <Box mb="3" className="gb-field-indicator-host">
          <Field
            textarea
            value={stringify(valueParsed)}
            maxRows={5}
            disabled
            label={label}
            containerClassName="mb-0"
          />
          {!disabled && (
            <FieldIndicatorCorner>
              <FieldIndicator
                label="Edit value"
                onClick={() => {
                  setTempValue(value);
                  setOpen(true);
                }}
              >
                <EditIcon />
              </FieldIndicator>
            </FieldIndicatorCorner>
          )}
        </Box>
      </>
    );
  }

  // Render inline
  return (
    <SimpleSchemaObjectArrayEditor
      type={schema.type}
      value={value}
      setValue={setValue}
      fields={schema.fields}
      label={label}
      placeholder={placeholder}
      disabled={disabled}
    />
  );
}

// A schema form's raw JSON view.
function JSONCodeEditor({
  label,
  labelClassName,
  editAsForm,
  value,
  setValue,
  placeholder,
  disabled = false,
}: {
  label?: string | ReactNode;
  labelClassName?: string;
  editAsForm?: () => void;
  value: string;
  setValue: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <Box mb="2">
      <CodeTextArea
        labelClassName={editAsForm ? "d-flex w-100" : labelClassName}
        label={
          editAsForm ? (
            <>
              <div>{label}</div>
              <div className="ml-auto">
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    editAsForm();
                  }}
                >
                  Edit as Form
                </a>
              </div>
            </>
          ) : (
            label
          )
        }
        language="json"
        value={value}
        setValue={setValue}
        placeholder={placeholder}
        disabled={disabled}
        resizable
        defaultHeight={FIVE_LINES_HEIGHT}
        slimGutter
        showCopyButton
        showFullscreenButton
        matchValueDisplay
        actions={
          disabled ? null : (
            <FormatJsonAction value={value} setValue={setValue} />
          )
        }
      />
    </Box>
  );
}

function SimpleSchemaObjectArrayEditor({
  type,
  base,
  value,
  fields,
  setValue,
  label,
  placeholder,
  disabled = false,
}: {
  type: "object" | "object[]";
  base?: Record<string, unknown> | null;
  value: string;
  setValue: (value: string) => void;
  fields: SchemaField[];
  label?: string | ReactNode;
  placeholder?: string;
  disabled?: boolean;
}) {
  let valueParsed: unknown;
  try {
    valueParsed = value === "" ? {} : JSON.parse(value);
  } catch (e) {
    // Ignore
  }
  const simpleEditorAllowed = !!valueParsed;

  const [rawJSONInput, setRawJSONInput] = useState(!simpleEditorAllowed);

  const fallback = (
    <JSONCodeEditor
      label={label}
      value={value}
      setValue={setValue}
      editAsForm={
        simpleEditorAllowed
          ? () => {
              setRawJSONInput(false);
            }
          : undefined
      }
      placeholder={placeholder}
      disabled={disabled}
    />
  );

  if (type === "object") {
    return (
      <SchemaFormFrame
        label={label}
        view={rawJSONInput ? "json" : "form"}
        setView={(view) => setRawJSONInput(view === "json")}
      >
        {rawJSONInput ? (
          <JSONCodeEditor
            value={value}
            setValue={setValue}
            placeholder={placeholder}
            disabled={disabled}
          />
        ) : (
          <SchemaValueForm
            fields={fields}
            value={value}
            setValue={setValue}
            base={base}
            disabled={disabled}
          />
        )}
      </SchemaFormFrame>
    );
  }

  if (rawJSONInput || !simpleEditorAllowed) return fallback;

  // Array of Objects - Render as a table
  if (type === "object[]") {
    let items = (valueParsed as Record<string, unknown>[]) || [];
    if (!items || !Array.isArray(items)) items = [];
    return (
      <div className="form-group">
        <div className="d-flex">
          <label>{label}</label>
          <a
            href="#"
            className="ml-auto"
            onClick={(e) => {
              e.preventDefault();
              setRawJSONInput(true);
            }}
          >
            Edit as JSON
          </a>
        </div>
        <div style={{ overflowX: "auto" }} className="mb-3">
          <table
            className="table w-auto mb-0 bg-light border"
            style={{ minWidth: "100%" }}
          >
            <thead>
              <tr>
                <th></th>
                {fields.map((field) => (
                  <th key={field.key}>
                    {field.key}{" "}
                    {field.description ? (
                      <Tooltip body={field.description} />
                    ) : null}
                  </th>
                ))}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={fields.length + 2}>
                    <em>No items</em>
                  </td>
                </tr>
              ) : null}
              {items.map((item, i) => {
                return (
                  <tr key={i}>
                    <td className="px-0 text-right">
                      <div style={{ paddingTop: 6 }}>{i + 1}</div>
                    </td>
                    {fields.map((field) => (
                      <td key={field.key}>
                        <SimpleSchemaPrimitiveEditor
                          field={field}
                          value={item[field.key]}
                          setValue={(v) => {
                            const newItems = [...items];
                            newItems[i] = {
                              ...newItems[i],
                              [field.key]: v,
                            };
                            setValue(JSON.stringify(newItems));
                          }}
                        />
                      </td>
                    ))}
                    <td className="px-0">
                      <a
                        className="text-danger"
                        href="#"
                        style={{
                          verticalAlign: "middle",
                          fontSize: "1.2em",
                          paddingTop: 2,
                          display: "block",
                        }}
                        onClick={(e) => {
                          e.preventDefault();
                          const newItems = [...items];
                          newItems.splice(i, 1);
                          setValue(JSON.stringify(newItems));
                        }}
                      >
                        <FaRegTrashAlt />
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="d-flex">
          <a
            href="#"
            className="text-purple"
            onClick={(e) => {
              e.preventDefault();
              setValue(
                JSON.stringify([
                  ...items,
                  Object.fromEntries(
                    fields.map((field) => [
                      field.key,
                      field.default
                        ? JSON.parse(field.default)
                        : field.type === "boolean"
                          ? false
                          : field.type === "string"
                            ? ""
                            : 0,
                    ]),
                  ),
                ]),
              );
            }}
          >
            <GBAddCircle className="mr-1" /> Add Row
          </a>
          <a
            href="#"
            className="ml-auto text-danger"
            onClick={(e) => {
              e.preventDefault();
              setValue("[]");
            }}
          >
            Clear All
          </a>
        </div>
      </div>
    );
  }

  return fallback;
}
