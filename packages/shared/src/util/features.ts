import Ajv, { ValidateFunction } from "ajv";
import { differenceInDays, subMonths, subWeeks } from "date-fns";
import { jsonrepair } from "jsonrepair";
import stringify from "json-stringify-pretty-compact";
import cloneDeep from "lodash/cloneDeep";
import difference from "lodash/difference";
import isEqual from "lodash/isEqual";
import isPlainObject from "lodash/isPlainObject";
import uniq from "lodash/uniq";
import { evalCondition } from "@growthbook/growthbook";
import {
  ContextualBanditRefRule,
  ExperimentRefRule,
  RevisionMetadata,
  RevisionChanges,
  ApiFeature,
} from "shared/validators";
import {
  FeatureInterface,
  FeaturePrerequisite,
  FeatureRule,
  ForceRule,
  RolloutRule,
  SchemaField,
  SimpleSchema,
  ScheduleRule,
  JSONSchemaDef,
  FeatureValueType,
} from "shared/types/feature";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import {
  OrganizationSettings,
  RequireReview,
  TargetingReviewRule,
  Environment,
  SDKAttributeSchema,
} from "shared/types/organization";
import { ProjectInterface } from "shared/types/project";
import { GroupMap } from "shared/types/saved-group";
// Direct file import (not the `shared/validators` barrel) to avoid a runtime
// import cycle: the barrel pulls safe-rollout-snapshot → enterprise → util.
import { assertValidExtendsEntries } from "../validators/constant";
import { RampScheduleInterface, RampTarget } from "../validators/ramp-schedule";
import { hasTargetingConfigured } from "../experiments/targeting";
import { getValidDate } from "../dates";
import {
  createV1SavedGroupsOperatorHandler,
  describeSavedGroupError,
  EXTENDS_KEY,
} from "../sdk-versioning";
import {
  threeWayMerge,
  ThreeWayMergeConfig,
  ThreeWayMergeResult,
} from "./threeWayMerge";
import {
  resolveProjectScopedRule,
  projectsWithOwnRule,
  RuleCombiners,
} from "./projectScopedRules";
import { formatJsonMultilineObjects } from "./format-json";
import { stemRuleId } from "./ruleId";
import {
  getMatchingRules,
  getRulesForEnvironment,
  includeExperimentInPayload,
  naiveFlattenV1Rules,
  recursiveWalk,
} from ".";

export const DRAFT_REVISION_STATUSES = [
  "draft",
  "approved",
  "changes-requested",
  "pending-review",
];

export function getValidation(feature: Pick<FeatureInterface, "jsonSchema">) {
  try {
    if (!feature?.jsonSchema) {
      return {
        jsonSchema: null,
        validationEnabled: false,
        schemaDateUpdated: null,
        simpleSchema: null,
      };
    }

    const schemaString =
      feature.jsonSchema.schemaType === "schema"
        ? feature.jsonSchema.schema
        : simpleToJSONSchema(feature.jsonSchema.simple);

    const jsonSchema = JSON.parse(schemaString);
    const validationEnabled = feature.jsonSchema.enabled;
    const schemaDateUpdated = feature?.jsonSchema.date;
    return {
      jsonSchema,
      schemaString,
      validationEnabled,
      schemaDateUpdated,
      simpleSchema:
        feature.jsonSchema.schemaType === "simple"
          ? feature.jsonSchema.simple
          : null,
    };
  } catch (e) {
    // log an error?
    return {
      jsonSchema: null,
      validationEnabled: false,
      schemaDateUpdated: null,
      simpleSchema: null,
    };
  }
}

/**
 * View-only JIT migration of a v1 feature snapshot (rules under
 * `environmentSettings[env].rules`) to v2 (top-level `feature.rules`).
 *
 * Used at the front-end model boundary for audit log snapshots, cached
 * responses, fixtures. Idempotent. Does NOT merge content-identical rules
 * across envs — naive stamp with `allEnvironments: false` +
 * `environments: [env]`. For persistence use `normalizeRulesInputToV2`.
 */
export function toV2FeatureSnapshot<T extends Partial<FeatureInterface>>(
  snapshot: T,
): T {
  if (!snapshot) return snapshot;
  // Already v2 — trust the top-level array (empty is meaningful).
  if (Array.isArray(snapshot.rules)) return snapshot;

  const envSettings = snapshot.environmentSettings;
  if (!envSettings || typeof envSettings !== "object") return snapshot;

  // v2 `FeatureEnvironment` has no `rules` field; cast is load-bearing
  // for historical audit snapshots.
  const rulesByEnv: Record<string, FeatureRule[]> = {};
  let sawV1Rules = false;
  for (const [env, setting] of Object.entries(envSettings)) {
    const legacyRules = (setting as unknown as { rules?: FeatureRule[] })
      ?.rules;
    if (Array.isArray(legacyRules)) {
      sawV1Rules = true;
      rulesByEnv[env] = legacyRules;
    }
  }
  if (!sawV1Rules) return snapshot;

  const flat = naiveFlattenV1Rules(rulesByEnv);

  const strippedEnvSettings: Record<string, unknown> = {};
  for (const [env, setting] of Object.entries(envSettings)) {
    if (setting && typeof setting === "object" && "rules" in setting) {
      const { rules: _stripped, ...rest } = setting as unknown as {
        rules?: FeatureRule[];
      } & Record<string, unknown>;
      strippedEnvSettings[env] = rest;
    } else {
      strippedEnvSettings[env] = setting;
    }
  }

  return {
    ...snapshot,
    rules: flat,
    environmentSettings: strippedEnvSettings,
  } as T;
}

export function mergeRevision(
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  environments: string[],
) {
  const newFeature = cloneDeep(feature);

  newFeature.defaultValue = revision.defaultValue;

  // A revision carries the full intended rule set; replace wholesale when
  // present. `undefined` means the revision didn't touch rules.
  if (revision.rules !== undefined) {
    newFeature.rules = naiveFlattenV1Rules(revision.rules);
  }

  const envSettings = newFeature.environmentSettings;
  environments.forEach((env) => {
    envSettings[env] = envSettings[env] || { enabled: false };
    envSettings[env].enabled = envSettings[env].enabled || false;

    if (revision.environmentsEnabled && env in revision.environmentsEnabled) {
      envSettings[env].enabled = revision.environmentsEnabled[env];
    }
  });

  if (revision.prerequisites !== undefined) {
    newFeature.prerequisites = revision.prerequisites;
  }

  if (revision.archived !== undefined) {
    newFeature.archived = revision.archived;
  }

  if ("holdout" in revision) {
    newFeature.holdout = revision.holdout ?? undefined;
  }

  if (revision.metadata) {
    const m = revision.metadata;
    if (m.description !== undefined) newFeature.description = m.description;
    if (m.owner !== undefined) newFeature.owner = m.owner;
    if (m.project !== undefined) newFeature.project = m.project;
    if (m.targetingAllProjects !== undefined)
      newFeature.targetingAllProjects = m.targetingAllProjects;
    if (m.targetingProjects !== undefined)
      newFeature.targetingProjects = m.targetingProjects;
    if (m.tags !== undefined) newFeature.tags = m.tags;
    if (m.neverStale !== undefined) newFeature.neverStale = m.neverStale;
    if (m.customFields !== undefined)
      newFeature.customFields = m.customFields as Record<string, unknown>;
    if (m.jsonSchema !== undefined) newFeature.jsonSchema = m.jsonSchema;
    if (m.baseConfig !== undefined) newFeature.baseConfig = m.baseConfig;
    // Use draft valueType for preview so rule/defaultValue validation is accurate
    if (m.valueType !== undefined) newFeature.valueType = m.valueType;
  }

  return newFeature;
}

export function getJSONValidator() {
  return new Ajv({
    strictSchema: false,
  });
}

// Ajv compiles are expensive; cache by schema text. Each compile gets its own
// Ajv instance so schemas sharing an `$id` never collide in a registry.
const compiledValidators = new Map<string, ValidateFunction>();
const MAX_COMPILED_VALIDATORS = 1000;
export function getCompiledValidator(schemaString: string): ValidateFunction {
  const cached = compiledValidators.get(schemaString);
  if (cached) return cached;
  const validate = getJSONValidator().compile(JSON.parse(schemaString));
  if (compiledValidators.size >= MAX_COMPILED_VALIDATORS) {
    compiledValidators.clear();
  }
  compiledValidators.set(schemaString, validate);
  return validate;
}

export function validateJSONFeatureValue(
  // eslint-disable-next-line
  value: any,
  feature: Pick<FeatureInterface, "jsonSchema">,
  // Non-json flags hold a raw scalar; coerce instead of JSON-parsing (default keeps json behavior).
  valueType?: FeatureValueType,
  // For a sparse patch, the default value it's merged onto: what's checked is
  // what the patch serves.
  sparseBase?: string | null,
) {
  const { schemaString, validationEnabled } = getValidation(feature);
  if (!validationEnabled || !schemaString) {
    return { valid: true, enabled: validationEnabled, errors: [] };
  }
  try {
    const validate = getCompiledValidator(schemaString);
    let parsedValue;
    if (valueType === "string") {
      parsedValue = value;
    } else if (valueType === "number") {
      parsedValue = typeof value === "string" ? parseFloat(value) : value;
    } else if (typeof value === "string") {
      try {
        parsedValue = JSON.parse(value);
      } catch (e) {
        // If the JSON is invalid, try repairing it instead
        try {
          parsedValue = parseLooseJSON(value);
        } catch (e) {
          return {
            valid: false,
            enabled: validationEnabled,
            errors: [e instanceof Error ? e.message : String(e)],
          };
        }
      }
    } else {
      parsedValue = value;
    }

    // As resolveSparseJSONValue serves it: merged where both are objects.
    const baseObject = sparseBase ? parsePlainJSONObject(sparseBase) : null;
    if (baseObject && isPlainObject(parsedValue)) {
      parsedValue = { ...baseObject, ...parsedValue };
    }

    return {
      valid: validate(parsedValue),
      enabled: validationEnabled,
      errors:
        validate?.errors?.map((v) => {
          let prefix = "";
          if (v.schemaPath) {
            const matched = v.schemaPath.match(/^#\/([^/]*)\/?(.*)/);
            if (matched && matched.length > 2) {
              if (matched[1] === "required") {
                prefix = "Missing required field: ";
              } else if (matched[1] === "properties" && matched[2]) {
                prefix = "Invalid value for field: " + matched[2] + " ";
              }
            }
          }
          return prefix + v.message;
        }) ?? [],
    };
  } catch (e) {
    return {
      valid: false,
      enabled: validationEnabled,
      errors: [e instanceof Error ? e.message : String(e)],
    };
  }
}

// Rule values are stored as strings ("false", "10", '{"a":1}'); the SDK
// payload builder parses that string per the feature's value type. Anything
// that can carry a value as a raw JSON type (a ramp patch's `force` is typed
// that way) is brought to this form before it reaches a rule: strings pass
// through, anything else becomes its JSON text.
export function stringifyFeatureValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function validateFeatureValue(
  feature: Pick<FeatureInterface, "valueType" | "jsonSchema">,
  value: string,
  label?: string,
  // For a sparse patch, the default value it's merged onto. The patch is
  // returned; what it serves is what's checked against the schema.
  sparseBase?: string | null,
): string {
  const type = feature.valueType;
  const prefix = label ? label + ": " : "";
  if (type === "boolean") {
    if (!["true", "false"].includes(value)) {
      throw new Error(prefix + 'Must be "true" or "false"');
    }
  } else if (type === "number") {
    if (!value.match(/^-?[0-9]+(\.[0-9]+)?$/)) {
      throw new Error(prefix + "Must be a valid number");
    }
    const { valid, errors } = validateJSONFeatureValue(
      value,
      feature,
      "number",
    );
    if (!valid) {
      throw new Error(prefix + errors.join(", "));
    }
  } else if (type === "string") {
    const { valid, errors } = validateJSONFeatureValue(
      value,
      feature,
      "string",
    );
    if (!valid) {
      throw new Error(prefix + errors.join(", "));
    }
  } else if (type === "json") {
    if (value.trim() === "") {
      throw new Error(prefix + "A JSON value is required");
    }
    let parsedValue;
    let validJSON = true;
    try {
      parsedValue = JSON.parse(value);
    } catch (e) {
      // If the JSON is invalid, try repairing it instead
      validJSON = false;
      try {
        parsedValue = parseLooseJSON(value);
      } catch (e) {
        throw new Error(prefix + (e instanceof Error ? e.message : String(e)));
      }
    }
    // validate with JSON schema if set and enabled
    const { valid, errors } = validateJSONFeatureValue(
      parsedValue,
      feature,
      undefined,
      sparseBase,
    );
    if (!valid) {
      throw new Error(prefix + errors.join(", "));
    }
    // Reject malformed `$extends` entries (the resolver silently drops them).
    // Inline objects are allowed (advanced escape hatch); loose junk isn't.
    // Lenient for features: only enforce on arrays already used as a merge
    // directive (≥1 ref/inline object), so a pre-existing flag that used
    // `$extends` as a plain data key still saves.
    assertValidExtendsEntries(parsedValue, prefix, true);
    // If the JSON was invalid but could be repaired, return the fixed JSON
    if (!validJSON) {
      return stringify(parsedValue);
    }
  }

  return value;
}

// Whether a rule's values are sparse patches on the default value.
export function isSparseRule(rule: FeatureRule): boolean {
  return "sparse" in rule && !!rule.sparse;
}

// Repairs and parses JSON a user hand-wrote (single quotes, unquoted keys,
// trailing commas, comments). Throws when the input is too broken to repair.
export function parseLooseJSON(value: string): unknown {
  return JSON.parse(jsonrepair(value));
}

// Parses a string into a plain JSON object. Returns null when it doesn't parse
// or isn't a plain key/val object (array, null, primitive). The null result is
// how callers detect a feature whose default value can't support sparse rules.
export function parsePlainJSONObject(
  value: string,
): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value);
    if (
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof parsed === "object"
    ) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  return null;
}

// Merges a sparse `json` rule value onto the feature's default object. Only the
// keys present in the rule value override the default; the rest fall back to
// the default at evaluation time.
//
// The merge is TOP-LEVEL ONLY (a shallow spread) — it is not a deep merge. A key
// in the rule value replaces the default's value for that key wholesale, so a
// nested object in the patch overwrites the default's entire object for that key
// rather than merging into it. E.g. default `{"theme":{"a":1,"b":2}}` patched
// with `{"theme":{"a":9}}` resolves to `{"theme":{"a":9}}` ("b" is dropped).
//
// If either side isn't a plain object the rule value is returned parsed as-is, so
// a misconfigured sparse flag degrades to normal (full-value) behavior rather
// than producing surprising output.
export function resolveSparseJSONValue(
  ruleValueStr: string,
  defaultObj: Record<string, unknown> | null,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): any {
  const sparse = parsePlainJSONObject(ruleValueStr);
  if (!defaultObj || sparse === null) {
    try {
      return JSON.parse(ruleValueStr);
    } catch {
      return null;
    }
  }
  return { ...defaultObj, ...sparse };
}

// Reads the `$extends` constant-reference list off a parsed JSON object,
// ignoring non-string entries. Returns [] when absent or not an array.
function getExtendsRefs(obj: Record<string, unknown>): string[] {
  const list = obj[EXTENDS_KEY];
  return Array.isArray(list)
    ? list.filter((r): r is string => typeof r === "string")
    : [];
}

// The raw `$extends` array (string references plus any inline-object literals).
function getExtendsEntries(obj: Record<string, unknown>): unknown[] {
  const list = obj[EXTENDS_KEY];
  return Array.isArray(list) ? list : [];
}

// True when `$extends` carries an inline-object literal (the advanced escape
// hatch). Those entries are positional, so the string-ref diff/union below
// can't safely reorder them — we preserve the array verbatim instead.
function hasInlineExtendsObject(obj: Record<string, unknown>): boolean {
  return getExtendsEntries(obj).some(
    (e) => e !== null && typeof e === "object",
  );
}

// Rebuilds a JSON object string with `$extends` first (when non-empty) followed
// by the given own keys, one key per line.
function serializeExtendsObject(
  extendsEntries: unknown[],
  ownKeys: Record<string, unknown>,
): string {
  return formatJsonMultilineObjects(
    extendsEntries.length
      ? { [EXTENDS_KEY]: extendsEntries, ...ownKeys }
      : ownKeys,
  );
}

// Strips top-level keys from a full JSON value that are deep-equal to the
// feature default's value for that key, leaving the minimal sparse patch. Used
// when switching a JSON rule INTO sparse mode so the editor starts from a clean
// diff (often `{}`) instead of the full, default-laden object the rule was
// seeded with. Returns the input unchanged when either side isn't a plain
// object (no meaningful patch can be computed).
//
// `$extends` is a merge directive, not data: the patch keeps only the refs not
// already pulled in by the default's `$extends` (set difference), so the layered
// resolution doesn't double-apply them.
export function stripDefaultsForSparse(
  valueStr: string,
  defaultValueStr: string,
  // Keys the patch already sets, kept even where they match the default.
  pinned: string[] = [],
): string {
  const value = parsePlainJSONObject(valueStr);
  const defaultObj = parsePlainJSONObject(defaultValueStr);
  if (!value || !defaultObj) return valueStr;

  const patch: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (key === EXTENDS_KEY) continue;
    if (
      !(key in defaultObj) ||
      !isEqual(v, defaultObj[key]) ||
      pinned.includes(key)
    ) {
      patch[key] = v;
    }
  }

  // Inline-object `$extends` entries are positional and can't be ref-diffed
  // safely, so preserve the value's `$extends` array verbatim (lossless, just
  // not minimal). Only the all-string case gets the minimal set-difference.
  if (hasInlineExtendsObject(value) || hasInlineExtendsObject(defaultObj)) {
    return serializeExtendsObject(getExtendsEntries(value), patch);
  }

  const defaultRefs = new Set(getExtendsRefs(defaultObj));
  const patchRefs = getExtendsRefs(value).filter((r) => !defaultRefs.has(r));
  return serializeExtendsObject(patchRefs, patch);
}

// Expands a sparse patch back into the full value by merging it onto the feature
// default (the inverse of stripDefaultsForSparse). Used when switching a JSON
// rule OUT of sparse mode so the editor shows the whole object again. Returns
// the input unchanged when either side isn't a plain object.
//
// `$extends` arrays from the default and the patch are unioned (default's refs
// first) rather than letting the patch's array clobber the default's. Note: the
// flattened form can't perfectly reproduce the layered precedence when a
// patch-extended constant overrides one of the default's own keys (the resolver
// applies patch-`$extends` above default keys; the flattened object applies all
// `$extends` below them) — an accepted edge case for this editor convenience.
export function expandSparseToFull(
  valueStr: string,
  defaultValueStr: string,
): string {
  const patch = parsePlainJSONObject(valueStr);
  const defaultObj = parsePlainJSONObject(defaultValueStr);
  if (!patch || !defaultObj) return valueStr;

  const ownKeys: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(defaultObj)) {
    if (key !== EXTENDS_KEY) ownKeys[key] = v;
  }
  for (const [key, v] of Object.entries(patch)) {
    if (key !== EXTENDS_KEY) ownKeys[key] = v;
  }

  // With inline-object `$extends` entries the patch already carries the full
  // intended `$extends` (stripDefaultsForSparse preserved it verbatim), so use
  // it as-is rather than union-ing string refs.
  if (hasInlineExtendsObject(patch) || hasInlineExtendsObject(defaultObj)) {
    const entries = getExtendsEntries(patch).length
      ? getExtendsEntries(patch)
      : getExtendsEntries(defaultObj);
    return serializeExtendsObject(entries, ownKeys);
  }

  const mergedRefs = [...getExtendsRefs(defaultObj)];
  for (const ref of getExtendsRefs(patch)) {
    if (!mergedRefs.includes(ref)) mergedRefs.push(ref);
  }
  return serializeExtendsObject(mergedRefs, ownKeys);
}

type RampRulePatch = {
  ruleId?: string | null;
  coverage?: number | null;
  hashAttribute?: string | null;
};
type RampTargetAction = { targetId?: string | null; patch?: object | null };

// A partial-coverage patch for `ruleId` with no patch naming a hash attribute;
// on a force rule such a plan is refused at write and at fire time.
export function rampPlanLacksHashAttribute(
  plan: {
    startActions?: { patch?: RampRulePatch }[] | null;
    steps?: { actions?: { patch?: RampRulePatch }[] | null }[] | null;
    endActions?: { patch?: RampRulePatch }[] | null;
  },
  ruleId: string,
): boolean {
  const patches = [
    ...(plan.startActions ?? []),
    ...(plan.steps ?? []).flatMap((s) => s.actions ?? []),
    ...(plan.endActions ?? []),
  ]
    .map((a) => a.patch)
    .filter((p): p is RampRulePatch => !!p && (p.ruleId ?? ruleId) === ruleId);
  return (
    patches.some((p) => (p.coverage ?? 1) < 1) &&
    !patches.some((p) => p.hashAttribute)
  );
}

// Patch fields in rule terms; `force` is the rule's `value`.
export const RAMP_PATCH_RULE_FIELDS: Record<string, string> = {
  coverage: "coverage",
  condition: "condition",
  savedGroups: "savedGroups",
  prerequisites: "prerequisites",
  allEnvironments: "allEnvironments",
  environments: "environments",
  force: "value",
  enabled: "enabled",
};

// Rule fields a plan's steps or end state set on one target, with where each is
// first set ("step 2", "end state"). A publish refuses direct edits to these.
export function rampPlanControlledFields(
  plan: {
    steps?: { actions?: RampTargetAction[] | null }[] | null;
    endActions?: RampTargetAction[] | null;
  },
  targetId: string,
): Map<string, string> {
  const controlled = new Map<string, string>();
  const collect = (action: RampTargetAction, where: string) => {
    if (action.targetId !== targetId) return;
    for (const key of Object.keys(action.patch ?? {})) {
      const field = RAMP_PATCH_RULE_FIELDS[key];
      if (field && !controlled.has(field)) controlled.set(field, where);
    }
  };
  (plan.steps ?? []).forEach((step, i) =>
    (step.actions ?? []).forEach((a) => collect(a, `step ${i + 1}`)),
  );
  (plan.endActions ?? []).forEach((a) => collect(a, "end state"));
  return controlled;
}

// The attribute a new rollout buckets on when none is chosen: `id` when it is
// marked as a hash attribute, else the first marked one, else `id`.
export function getDefaultHashAttribute(
  attributeSchema: SDKAttributeSchema | undefined,
): string {
  const marked = (attributeSchema ?? [])
    .filter((a) => a.hashAttribute)
    .map((a) => a.property);
  return marked.includes("id") ? "id" : marked[0] || "id";
}

// Validate the values a revert restores against the value type / JSON schema
// that will be live afterward. Returns one warning per value that no longer
// parses/validates; callers surface these as a bypassable soft warning.
export function getRevertValueValidationWarnings(
  feature: Pick<FeatureInterface, "valueType" | "jsonSchema" | "defaultValue">,
  changes: Pick<MergeResultChanges, "defaultValue" | "rules" | "metadata">,
): string[] {
  // When the revert also restores a different valueType, take the schema from
  // the revert's metadata too (the current schema belongs to the old type).
  const revertsValueType = changes.metadata?.valueType !== undefined;
  const target: Pick<FeatureInterface, "valueType" | "jsonSchema"> = {
    valueType: changes.metadata?.valueType ?? feature.valueType,
    jsonSchema: revertsValueType
      ? changes.metadata?.jsonSchema
      : (changes.metadata?.jsonSchema ?? feature.jsonSchema),
  };

  const warnings: string[] = [];
  const sparseBase = changes.defaultValue ?? feature.defaultValue;
  const check = (value: string, label: string, sparse = false) => {
    try {
      validateFeatureValue(target, value, label, sparse ? sparseBase : null);
    } catch (e) {
      warnings.push(e instanceof Error ? e.message : String(e));
    }
  };

  if (changes.defaultValue !== undefined) {
    check(changes.defaultValue, "Default value");
  }

  (changes.rules ?? []).forEach((rule, i) => {
    const label = `Rule #${i + 1}`;
    switch (rule.type) {
      case "force":
      case "rollout":
        check(rule.value, label, rule.sparse);
        break;
      case "experiment":
        rule.values.forEach((v, j) =>
          check(v.value, `${label} variation #${j + 1}`),
        );
        break;
      case "experiment-ref":
        rule.variations.forEach((v, j) =>
          check(v.value, `${label} variation #${j + 1}`, rule.sparse),
        );
        break;
      case "contextual-bandit-ref":
        rule.variations.forEach((v, j) =>
          check(v.value, `${label} variation #${j + 1}`),
        );
        break;
      case "safe-rollout":
        check(rule.controlValue, `${label} control value`);
        check(rule.variationValue, `${label} variation value`);
        break;
    }
  });

  return warnings;
}

// Ensure a feature's enabled validation schema is compatible with its value type.
export function assertSchemaMatchesValueType(
  jsonSchema: Pick<
    JSONSchemaDef,
    "schemaType" | "schema" | "simple" | "enabled"
  >,
  valueType: FeatureValueType,
): void {
  if (!jsonSchema.enabled) return;

  // JSON flags accept any schema
  if (valueType === "json") return;

  if (valueType === "boolean") {
    throw new Error("Boolean features cannot have a validation schema.");
  }

  let parsed: unknown;
  try {
    const schemaString =
      jsonSchema.schemaType === "simple"
        ? simpleToJSONSchema(jsonSchema.simple)
        : jsonSchema.schema;
    parsed = JSON.parse(schemaString);
  } catch (e) {
    throw new Error(
      `Invalid validation schema: ${
        e instanceof Error ? e.message : String(e)
      }`,
    );
  }
  const schemaObj: Record<string, unknown> =
    parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const topType = schemaObj.type;

  // No top-level "type" is only allowed with an "enum" whose entries all match the value type
  if (topType === undefined) {
    const enumValues = schemaObj.enum;
    if (!Array.isArray(enumValues)) {
      throw new Error(
        `A ${valueType} feature's validation schema must have a top-level "type" or "enum".`,
      );
    }
    if (
      !enumValues.every((v) =>
        valueType === "number" ? typeof v === "number" : typeof v === "string",
      )
    ) {
      throw new Error(
        `All "enum" values in a ${valueType} feature's validation schema must be of type "${valueType}".`,
      );
    }
    return;
  }

  if (valueType === "number") {
    if (topType !== "number" && topType !== "integer") {
      throw new Error(
        'A number feature\'s validation schema must have a top-level type of "number" or "integer".',
      );
    }
  } else if (valueType === "string") {
    if (topType !== "string") {
      throw new Error(
        'A string feature\'s validation schema must have a top-level type of "string".',
      );
    }
  }
}

// Helper function to validate ISO timestamp format
// RFC 3339 date-time: what the API schemas accept. Storage is canonicalized to
// `toISOString()` at write time (addIdsToFlatRules), so the check here only has
// to reject garbage, not enforce one spelling.
const RFC3339_DATETIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i;
function isValidISOTimestamp(timestamp: string): boolean {
  return (
    RFC3339_DATETIME.test(timestamp) && !isNaN(new Date(timestamp).getTime())
  );
}

// A rule that already carries a schedule of either shape; plan gates treat
// changes to such a rule as edits, not as newly introduced scheduling.
export function isScheduledRule(
  rule: Pick<FeatureRule, "scheduleRules" | "scheduleType"> | undefined,
): boolean {
  if (!rule) return false;
  return (
    (rule.scheduleType ?? "none") !== "none" || !!rule.scheduleRules?.length
  );
}

// Validate scheduleRules business logic
export function validateScheduleRules(scheduleRules: ScheduleRule[]): void {
  // Optional field - no validation needed if empty
  if (!scheduleRules || scheduleRules.length === 0) {
    return;
  }

  // Rule 1: Must have exactly 2 elements (start and end rules)
  if (scheduleRules.length !== 2) {
    throw new Error(
      "scheduleRules must contain exactly 2 elements (start and end rules)",
    );
  }

  const [rule1, rule2] = scheduleRules;

  // Rule 2: One rule must be enabled=true, the other enabled=false
  if (rule1.enabled === rule2.enabled) {
    throw new Error(
      "scheduleRules must have one rule with enabled=true and one with enabled=false",
    );
  }

  // Rule 3: Only one rule can have timestamp=null
  const nullTimestampCount = scheduleRules.filter(
    (rule) => rule.timestamp === null,
  ).length;

  if (nullTimestampCount > 1) {
    throw new Error("Only one scheduleRule can have a null timestamp");
  }

  // Rule 4: Validate timestamp format for non-null timestamps
  for (const rule of scheduleRules) {
    if (rule.timestamp !== null && !isValidISOTimestamp(rule.timestamp)) {
      throw new Error(
        `Invalid timestamp format: "${rule.timestamp}". Must be an ISO 8601 date-time (e.g., "2025-06-23T16:09:37Z")`,
      );
    }
  }
}

export type StaleFeatureReason =
  | "error"
  | "never-stale"
  | "no-rules"
  | "rules-one-sided"
  | "abandoned-draft"
  | "recently-updated"
  | "active-draft"
  | "has-dependents"
  | "toggled-off"
  | "active-experiment"
  | "temp-rollout"
  | "old-temp-rollout"
  | "has-rules";

export const OLD_TEMP_ROLLOUT_DAYS = 30;

export type TempRolloutStaleReason = Extract<
  StaleFeatureReason,
  "temp-rollout" | "old-temp-rollout"
>;

export function getTempRolloutStaleReason(
  exp: { phases?: { dateEnded?: string | Date }[] },
  now: Date = new Date(),
): TempRolloutStaleReason {
  const dateEnded = exp.phases?.[exp.phases.length - 1]?.dateEnded;
  if (
    dateEnded &&
    differenceInDays(now, getValidDate(dateEnded)) > OLD_TEMP_ROLLOUT_DAYS
  ) {
    return "old-temp-rollout";
  }
  return "temp-rollout";
}

export type EnvStaleResult = {
  stale: boolean;
  reason?: StaleFeatureReason;
  evaluatesTo?: string; // set when all users receive the same value; same format as feature.defaultValue
  // Cleanup signal, independent of staleness. Most severe tier when several.
  tempRollout?: TempRolloutStaleReason;
};

export type IsFeatureStaleResult = {
  stale: boolean;
  reason?: StaleFeatureReason;
  envResults: Record<string, EnvStaleResult>;
};

// type guards
const isRolloutRule = (rule: FeatureRule): rule is RolloutRule =>
  rule.type === "rollout";
const isForceRule = (rule: FeatureRule): rule is ForceRule =>
  rule.type === "force";
const isExperimentRefRule = (rule: FeatureRule): rule is ExperimentRefRule =>
  rule.type === "experiment-ref";
const isContextualBanditRefRule = (
  rule: FeatureRule,
): rule is ContextualBanditRefRule => rule.type === "contextual-bandit-ref";

// A rule that unconditionally matches all users, blocking any rules after it.
const matchesEveryone = (rule: FeatureRule): boolean =>
  !hasTargetingConfigured(rule) && !rule.scheduleRules?.length;

export const isUnconditionalCatcher = (rule: FeatureRule): boolean => {
  if (!matchesEveryone(rule)) return false;
  if (isForceRule(rule)) return true;
  if (isRolloutRule(rule)) return (rule.coverage ?? 1) >= 1;
  return false;
};

// The SDK payload keeps the phase's targeting on a temp rollout's force rule,
// so it only serves everyone when neither the rule nor the phase targets.
const isUnconditionalTempRollout = (
  rule: FeatureRule,
  exp: ExperimentInterfaceStringDates,
): boolean => {
  if (!matchesEveryone(rule)) return false;
  const phase = exp.phases?.[exp.phases.length - 1];
  if (!phase) return true;
  if (hasTargetingConfigured(phase)) return false;
  if ((phase.coverage ?? 1) < 1) return false;
  if (phase.namespace?.enabled) return false;
  return true;
};

const areRulesOneSided = (
  rules: FeatureRule[], // can assume all rules are enabled
) => {
  // Bandits, safe rollouts and inline experiments split traffic. When unsure,
  // a flag is not called stale.
  if (
    rules.some(
      (r) =>
        r.type === "contextual-bandit-ref" ||
        r.type === "safe-rollout" ||
        r.type === "experiment",
    )
  ) {
    return false;
  }
  const rolloutRules = rules.filter(isRolloutRule);
  const forceRules = rules.filter(isForceRule);

  // Prerequisites target too: the rule serves only when the parent passes.
  const rolloutRulesOnesided =
    !rolloutRules.length ||
    rolloutRules.every(
      (r) => (r.coverage ?? 1) === 1 && !hasTargetingConfigured(r),
    );

  const forceRulesOnesided =
    !forceRules.length || forceRules.every((r) => !hasTargetingConfigured(r));

  return rolloutRulesOnesided && forceRulesOnesided;
};

interface IsFeatureStaleInterface {
  feature: FeatureInterface;
  features: FeatureInterface[];
  environments: string[];
  experiments?: ExperimentInterfaceStringDates[];
  dependentExperiments?: ExperimentInterfaceStringDates[];
  featuresMap?: Map<string, FeatureInterface>;
  experimentMap?: Map<string, ExperimentInterfaceStringDates>;
  reverseDependencyIndex?: ReverseDependencyIndex;
  experimentDependencyIndex?: ExperimentDependencyIndex;
  mostRecentDraftDate?: Date | null;
  // Most recent active draft per flag, for the dependents the walk visits
  draftDates?: Map<string, Date>;
}

// Priority order for picking an overall reason when envs disagree.
const REASON_PRIORITY: StaleFeatureReason[] = [
  "abandoned-draft",
  "no-rules",
  "rules-one-sided",
  "old-temp-rollout",
];

function pickOverallReason(
  reasons: (StaleFeatureReason | undefined)[],
): StaleFeatureReason | undefined {
  const defined = reasons.filter((r): r is StaleFeatureReason => r != null);
  if (!defined.length) return undefined;
  if (defined.every((r) => r === defined[0])) return defined[0];
  for (const p of REASON_PRIORITY) {
    if (defined.includes(p)) return p;
  }
  return defined[0];
}

// Per-env staleness breakdown.
function buildEnvResults(
  feature: FeatureInterface,
  environments: string[],
  experimentMap: Map<string, ExperimentInterfaceStringDates>,
  dependentFeatureIds: string[],
  dependentFeatures: Map<string, FeatureInterface>,
  dependentExperiments: ExperimentInterfaceStringDates[],
): Record<string, EnvStaleResult> {
  const envResults: Record<string, EnvStaleResult> = {};

  const hasActiveDependentExperiment = dependentExperiments.some((e) =>
    includeExperimentInPayload(e),
  );

  // Iterate the authoritative org environments list so every applicable env
  // is evaluated even if the feature has no settings entry for it yet.
  const envIds = environments.length
    ? environments
    : Object.keys(feature.environmentSettings ?? {});

  for (const envId of envIds) {
    const envSetting = feature.environmentSettings?.[envId];
    if (!envSetting?.enabled) {
      envResults[envId] = {
        stale: true,
        reason: "toggled-off",
        evaluatesTo: "null",
      };
      continue;
    }

    // Fall back to v1 `environmentSettings[env].rules` for test fixtures
    // that skip `migrateRawFeatureToV2`'s JIT upgrade.
    const v2RulesForEnv = getRulesForEnvironment(feature.rules, envId);
    const legacyRules = Array.isArray(feature.rules)
      ? []
      : ((envSetting as unknown as { rules?: FeatureRule[] }).rules ?? []);
    const rules = (v2RulesForEnv.length ? v2RulesForEnv : legacyRules).filter(
      (r) => r.enabled !== false,
    );

    const hasDependentsInEnv = () =>
      hasActiveDependentExperiment ||
      dependentFeatureIds.some((id) => {
        const f = dependentFeatures.get(id);
        if (!f) return false;
        // Global feature-level prerequisite
        if (f.prerequisites?.some((p) => p.id === feature.id)) return true;
        // Rule-level prerequisite in this specific environment (v2 or legacy)
        const depV2Rules = getRulesForEnvironment(f.rules, envId);
        const depLegacyRules = Array.isArray(f.rules)
          ? []
          : ((
              f.environmentSettings?.[envId] as unknown as {
                rules?: FeatureRule[];
              }
            )?.rules ?? []);
        const depRules = depV2Rules.length ? depV2Rules : depLegacyRules;
        return depRules.some(
          (r) => r.enabled && r.prerequisites?.some((p) => p.id === feature.id),
        );
      });

    if (rules.length === 0) {
      envResults[envId] = hasDependentsInEnv()
        ? {
            stale: false,
            reason: "has-dependents",
            evaluatesTo: feature.defaultValue,
          }
        : {
            stale: true,
            reason: "no-rules",
            evaluatesTo: feature.defaultValue,
          };
      continue;
    }

    // Walk rules in order; an unconditional catcher shadows everything after it.
    // A running experiment does not: users it skips fall through to later rules.
    // A recent temp rollout keeps the env non-stale (grace period). An old one
    // serves a constant, so it counts as one-sided. Either way it is reported
    // in `tempRollout` so it can be cleaned up.
    let activeExperimentReason: "active-experiment" | "temp-rollout" | null =
      null;
    let tempRollout: TempRolloutStaleReason | undefined;
    // First reachable unconditional temp rollout's released value, for `evaluatesTo`.
    let rolloutValue: { index: number; value: string } | undefined;
    // An old rollout that still targets a subset is real logic, not a constant.
    let hasTargetedOldRollout = false;
    for (const [index, rule] of rules.entries()) {
      if (isUnconditionalCatcher(rule)) break;
      if (isExperimentRefRule(rule)) {
        const exp = experimentMap.get(rule.experimentId);
        if (exp && includeExperimentInPayload(exp)) {
          if (exp.status === "stopped") {
            const tier = getTempRolloutStaleReason(exp);
            if (!tempRollout || tier === "old-temp-rollout") tempRollout = tier;
            const unconditional = isUnconditionalTempRollout(rule, exp);
            if (tier === "temp-rollout") activeExperimentReason ??= tier;
            else if (!unconditional) hasTargetedOldRollout = true;
            if (unconditional && !rolloutValue) {
              const released = rule.variations.find(
                (v) => v.variationId === exp.releasedVariationId,
              );
              if (released) rolloutValue = { index, value: released.value };
            }
          } else {
            activeExperimentReason = "active-experiment";
          }
        }
      }
    }
    const withTempRollout = (result: EnvStaleResult): EnvStaleResult =>
      tempRollout ? { ...result, tempRollout } : result;
    const oneSided = areRulesOneSided(rules);
    const oneSidedValue = (): string => {
      const firstValueRuleIndex = rules.findIndex(
        (r): r is ForceRule | RolloutRule =>
          r.type === "force" || r.type === "rollout",
      );
      const firstValueRule = rules[firstValueRuleIndex] as
        | ForceRule
        | RolloutRule
        | undefined;
      return rolloutValue &&
        (firstValueRuleIndex === -1 || rolloutValue.index < firstValueRuleIndex)
        ? rolloutValue.value
        : (firstValueRule?.value ?? feature.defaultValue);
    };

    if (activeExperimentReason) {
      envResults[envId] = withTempRollout({
        stale: false,
        reason: activeExperimentReason,
        ...(activeExperimentReason === "temp-rollout" &&
        oneSided &&
        rolloutValue &&
        !hasTargetedOldRollout
          ? { evaluatesTo: oneSidedValue() }
          : {}),
      });
      continue;
    }

    if (hasTargetedOldRollout) {
      envResults[envId] = withTempRollout({
        stale: false,
        reason: "has-rules",
      });
      continue;
    }

    if (oneSided) {
      const evaluatesTo = oneSidedValue();
      envResults[envId] = withTempRollout(
        hasDependentsInEnv()
          ? { stale: false, reason: "has-dependents", evaluatesTo }
          : {
              stale: true,
              reason:
                tempRollout === "old-temp-rollout"
                  ? "old-temp-rollout"
                  : "rules-one-sided",
              evaluatesTo,
            },
      );
      continue;
    }

    envResults[envId] = withTempRollout({ stale: false, reason: "has-rules" });
  }

  return envResults;
}

// Overall verdict from the per-env results. A disabled env doesn't keep a
// flag fresh or make it stale; a flag disabled everywhere serves nothing.
function getOverallVerdict(
  envResults: Record<string, EnvStaleResult>,
  hasAbandonedDraft: boolean,
): { stale: boolean; reason?: StaleFeatureReason } {
  const envValues = Object.values(envResults);
  const activeEnvValues = envValues.filter((e) => e.reason !== "toggled-off");
  if (envValues.length && !activeEnvValues.length) {
    return {
      stale: true,
      reason: hasAbandonedDraft ? "abandoned-draft" : "toggled-off",
    };
  }
  const stale =
    activeEnvValues.length > 0 && activeEnvValues.every((e) => e.stale);
  if (!stale) return { stale };
  return {
    stale,
    reason: hasAbandonedDraft
      ? "abandoned-draft"
      : pickOverallReason(activeEnvValues.map((e) => e.reason)),
  };
}

export function isFeatureStale({
  feature,
  features,
  environments,
  experiments = [],
  dependentExperiments,
  featuresMap: prebuiltFeaturesMap,
  experimentMap: prebuiltExperimentMap,
  reverseDependencyIndex,
  experimentDependencyIndex,
  mostRecentDraftDate,
  draftDates,
}: IsFeatureStaleInterface): IsFeatureStaleResult {
  const featuresMap =
    prebuiltFeaturesMap ??
    new Map<string, FeatureInterface>(features.map((f) => [f.id, f]));
  const experimentMap =
    prebuiltExperimentMap ??
    new Map<string, ExperimentInterfaceStringDates>(
      experiments.map((e) => [e.id, e]),
    );
  const twoWeeksAgo = subWeeks(new Date(), 2);
  const oneMonthAgo = subMonths(new Date(), 1);

  const getDependents = (f: FeatureInterface) =>
    features.length > 1
      ? getDependentFeatures(
          f,
          features,
          environments,
          reverseDependencyIndex,
          featuresMap,
        )
      : [];
  const hasLiveExperiment = (exps: ExperimentInterfaceStringDates[]) =>
    exps.some((e) => includeExperimentInPayload(e));
  // Reasons a flag is not stale, whatever its environments serve. Abandoned
  // drafts (>1 month) don't block stale; they only become its reason.
  const getExemption = (
    f: FeatureInterface,
    draftDate: Date | null | undefined,
  ): StaleFeatureReason | null => {
    if (f.neverStale) return "never-stale";
    if (getValidDate(f.dateUpdated) >= twoWeeksAgo) return "recently-updated";
    if (draftDate && draftDate >= oneMonthAgo) return "active-draft";
    return null;
  };

  // Each dependent is walked once, however many paths reach it. `null` marks
  // one still being walked, so a cycle reads as not stale.
  const dependentVerdicts = new Map<string, boolean | null>([
    [feature.id, null],
  ]);
  // A dependent needs only its verdict, so it stops at the first check that
  // settles one.
  const isDependentStale = (f: FeatureInterface): boolean => {
    if (getExemption(f, draftDates?.get(f.id))) return false;
    const exps = getDependentExperiments(
      f,
      experiments,
      experimentDependencyIndex,
    );
    if (hasLiveExperiment(exps)) return false;
    if (getDependents(f).some(isNonStaleDependent)) return false;
    const envResults = buildEnvResults(
      f,
      environments,
      experimentMap,
      [],
      featuresMap,
      [],
    );
    return getOverallVerdict(envResults, false).stale;
  };
  function isNonStaleDependent(id: string): boolean {
    const f = featuresMap.get(id);
    if (!f) return true;
    const known = dependentVerdicts.get(id);
    if (known !== undefined) return !known;
    dependentVerdicts.set(id, null);
    let stale = false;
    try {
      stale = isDependentStale(f);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("Error calculating stale feature", e);
    }
    dependentVerdicts.set(id, stale);
    return !stale;
  }

  try {
    // Every dependent is walked: the per-env results name the envs it protects.
    const nonStaleDependentIds =
      getDependents(feature).filter(isNonStaleDependent);
    const rootDependentExperiments =
      dependentExperiments ??
      getDependentExperiments(feature, experiments, experimentDependencyIndex);
    const envResults = buildEnvResults(
      feature,
      environments,
      experimentMap,
      nonStaleDependentIds,
      featuresMap,
      rootDependentExperiments,
    );

    const exemption = getExemption(feature, mostRecentDraftDate);
    if (exemption) return { stale: false, reason: exemption, envResults };
    if (
      nonStaleDependentIds.length ||
      hasLiveExperiment(rootDependentExperiments)
    ) {
      return { stale: false, reason: "has-dependents", envResults };
    }
    return {
      ...getOverallVerdict(envResults, (mostRecentDraftDate ?? null) !== null),
      envResults,
    };
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("Error calculating stale feature", e);
    return { stale: false, envResults: {} };
  }
}

export interface MergeConflict {
  name: string;
  key: string;
  resolved: boolean;
  base: string;
  live: string;
  revision: string;
}
export type MergeStrategy = "" | "overwrite" | "discard";
export type MergeResultChanges = {
  defaultValue?: string;
  rules?: FeatureRule[];
  environmentsEnabled?: Record<string, boolean>;
  prerequisites?: FeaturePrerequisite[];
  archived?: boolean;
  metadata?: RevisionMetadata;
  holdout?: { id: string; value: string } | null;
};
export type AutoMergeResult =
  | {
      success: true;
      conflicts: MergeConflict[];
      result: MergeResultChanges;
    }
  | {
      success: false;
      conflicts: MergeConflict[];
    };

export type RevisionFields = Pick<
  FeatureRevisionInterface,
  | "defaultValue"
  | "rules"
  | "version"
  | "environmentsEnabled"
  | "prerequisites"
  | "archived"
  | "metadata"
  | "holdout"
  | "rampActions"
>;

// Resolves the holdout a revision will publish under. Revisions store holdout
// sparsely: `undefined` (legacy revisions that predate the field) means
// carry-forward from the live feature, while an explicit `null` means the
// draft removes the holdout.
export function getEffectiveRevisionHoldout(
  revision: Pick<RevisionFields, "holdout">,
  feature: FeatureInterface,
): Exclude<RevisionFields["holdout"], undefined> {
  return revision.holdout !== undefined
    ? revision.holdout
    : (feature.holdout ?? null);
}

// The holdout a revert restores. Unlike getEffectiveRevisionHoldout, an absent
// value means "no holdout" rather than carrying the live one forward — carrying
// forward makes a holdout attached after this revision un-revertable, which
// reads as a revert that silently does nothing.
export function getRevertTargetHoldout(
  revision: Pick<RevisionFields, "holdout">,
): Exclude<RevisionFields["holdout"], undefined> {
  return revision.holdout ?? null;
}

// The archived state a revert restores. Revisions only record `archived` since
// they became full snapshots; a published revision from before that carries no
// value, and restoring it restores an active flag rather than carrying the live
// value forward. Same reasoning as the holdout above: carrying forward makes an
// archive published after this revision un-revertable — the revert reports
// nothing to revert, or lands with the flag still archived.
export function getRevertTargetArchived(
  revision: Pick<RevisionFields, "archived">,
): boolean {
  return revision.archived ?? false;
}

// An open draft that is already the feature's live version: a publish advanced
// the feature but never marked the revision published. Publishing it reconciles.
export function isStrandedLiveRevision({
  featureVersion,
  revisionVersion,
  revisionStatus,
  hasChanges,
}: {
  featureVersion: number;
  revisionVersion: number;
  revisionStatus: string;
  hasChanges: boolean;
}): boolean {
  return (
    !hasChanges &&
    revisionVersion === featureVersion &&
    revisionStatus !== "published" &&
    revisionStatus !== "discarded"
  );
}

// The metadata envelope as the live feature spells it. Revisions store metadata
// sparsely — absent keys inherit live — so baselines seed from this and
// snapshots write it; a field spelled in one place and absent from the other
// reads as an edit nobody made.
//
// Every key of `RevisionMetadata` is optional, so `CompleteMetadata` forces
// each key to be listed here (values may still be undefined).
type CompleteMetadata = {
  [K in keyof Required<RevisionMetadata>]: RevisionMetadata[K];
};

export function featureMetadataEnvelope(
  feature: FeatureInterface,
): CompleteMetadata {
  return {
    description: feature.description ?? "",
    owner: feature.owner ?? "",
    project: feature.project ?? "",
    // Persist defaults so a stored snapshot cannot inherit a later expansion
    // of live targeting when the revision is edited or published.
    targetingAllProjects: feature.targetingAllProjects ?? false,
    targetingProjects: feature.targetingProjects ?? [],
    tags: feature.tags ?? [],
    neverStale: feature.neverStale,
    customFields: feature.customFields,
    jsonSchema: feature.jsonSchema,
    valueType: feature.valueType,
    baseConfig: feature.baseConfig ?? null,
  };
}

// Per-field backfill for old/sparse revisions before passing to autoMerge.
// Fields not listed here are left as-is; sparse absence is meaningful for those.
const revisionFieldFillers: Partial<{
  [K in keyof RevisionFields]: (
    feature: FeatureInterface,
    current: RevisionFields[K],
  ) => RevisionFields[K];
}> = {
  // Fill missing envs from the live feature so new envs don't produce false diffs.
  environmentsEnabled: (feature, current) => ({
    ...Object.fromEntries(
      Object.entries(feature.environmentSettings ?? {}).map(([env, val]) => [
        env,
        !!val.enabled,
      ]),
    ),
    ...(current ?? {}),
  }),
  // Seed the whole envelope for old revisions that predate these fields, so a
  // legacy revision doesn't false-diff against the live baseline. Recorded keys
  // win; only the absent ones inherit.
  metadata: (feature, current) => ({
    ...featureMetadataEnvelope(feature),
    ...(current ?? {}),
  }),
  // Backfill envelope fields for legacy revisions that predate them. Without
  // this, revisionHasGlobalChange compares e.g. "false" !== undefined for
  // defaultValue and returns "all", bypassing env-scoped review checks even
  // for drafts that only touch non-gated environments.
  defaultValue: (feature, current) => current ?? feature.defaultValue,
  archived: (feature, current) => current ?? feature.archived ?? false,
  prerequisites: (feature, current) => current ?? feature.prerequisites ?? [],
  // Backfill holdout from feature so that removing a holdout is detected as a change.
  // Without this, comparing draft.holdout (null) vs base.holdout (undefined → null)
  // would show no change when the feature actually has a holdout.
  holdout: (feature, current) =>
    getEffectiveRevisionHoldout({ holdout: current }, feature),
};

// Backfills stale/missing fields on a revision before passing to autoMerge.
export function fillRevisionFromFeature(
  revision: RevisionFields,
  feature: FeatureInterface,
): RevisionFields {
  const result = { ...revision } as RevisionFields;
  for (const k of Object.keys(
    revisionFieldFillers,
  ) as (keyof RevisionFields)[]) {
    (result[k] as unknown) = revisionFieldFillers[k]!(
      feature,
      result[k] as never,
    );
  }
  return result;
}

// Builds a canonical RevisionFields snapshot from the live feature document.
// Use this (not fillRevisionFromFeature) when constructing the live baseline for diffs.
export function liveRevisionFromFeature(
  liveRevision: RevisionFields,
  feature: FeatureInterface,
): RevisionFields {
  return {
    ...liveRevision,
    defaultValue: feature.defaultValue,
    rules: feature.rules ?? [],
    environmentsEnabled: Object.fromEntries(
      Object.entries(feature.environmentSettings ?? {}).map(([env, val]) => [
        env,
        !!val.enabled,
      ]),
    ),
    archived: feature.archived ?? false,
    prerequisites: feature.prerequisites ?? [],
    holdout:
      "holdout" in (feature as object)
        ? ((feature as { holdout?: RevisionFields["holdout"] }).holdout ?? null)
        : (liveRevision.holdout ?? null),
    metadata: {
      ...featureMetadataEnvelope(feature),
      ...(liveRevision.metadata ?? {}),
    },
  };
}

// Overlays a draft's stored fields onto the live baseline.
export function buildEffectiveDraft(
  draftRevision: RevisionFields,
  filledLive: RevisionFields,
): RevisionFields {
  return {
    ...filledLive,
    defaultValue: draftRevision.defaultValue,
    rules: draftRevision.rules,
    ...(draftRevision.environmentsEnabled !== undefined && {
      environmentsEnabled: draftRevision.environmentsEnabled,
    }),
    ...(draftRevision.prerequisites !== undefined && {
      prerequisites: draftRevision.prerequisites,
    }),
    ...(draftRevision.archived !== undefined && {
      archived: draftRevision.archived,
    }),
    ...(draftRevision.metadata !== undefined && {
      metadata: { ...filledLive.metadata, ...draftRevision.metadata },
    }),
    ...("holdout" in draftRevision && {
      holdout: draftRevision.holdout,
    }),
  };
}

// Reconciles a raw (live, base) revision pair against the live feature document
// so every autoMerge caller compares against the same feature-model-anchored
// baseline. Passing raw revision snapshots straight into autoMerge lets drift
// between a snapshot and feature.environmentSettings/rules (e.g. from the legacy
// v1/v2 write bridge) hide or invent changes, and leaves callers out of unison.
export function reconcileMergeBaselines(
  feature: FeatureInterface,
  live: RevisionFields,
  base: RevisionFields,
): { live: RevisionFields; base: RevisionFields } {
  return {
    live: liveRevisionFromFeature(live, feature),
    base: fillRevisionFromFeature(base, feature),
  };
}

// Returns true if the draft differs from live across any tracked field.
export function draftDiffersFromLive(
  draftRevision: RevisionFields,
  liveRevision: RevisionFields,
  feature: FeatureInterface,
  envIds: string[],
): boolean {
  const filledLive = liveRevisionFromFeature(liveRevision, feature);
  const draft = buildEffectiveDraft(draftRevision, filledLive);

  if (draft.defaultValue !== filledLive.defaultValue) return true;
  if (draft.archived !== filledLive.archived) return true;
  // Whole-array diff is the canonical "did rules change" check; per-env
  // projection is only needed for UX/gating (see `getDraftAffectedEnvironments`).
  if (
    JSON.stringify(naiveFlattenV1Rules(draft.rules)) !==
    JSON.stringify(naiveFlattenV1Rules(filledLive.rules))
  )
    return true;
  if (
    envIds.some(
      (env) =>
        (draft.environmentsEnabled?.[env] ?? false) !==
        (filledLive.environmentsEnabled?.[env] ?? false),
    )
  )
    return true;
  if (
    JSON.stringify(draft.prerequisites ?? []) !==
    JSON.stringify(filledLive.prerequisites ?? [])
  )
    return true;
  if (draft.metadata) {
    const keys = new Set([
      ...Object.keys(draft.metadata),
      ...Object.keys(filledLive.metadata ?? {}),
    ]) as Set<keyof RevisionMetadata>;
    for (const k of keys) {
      if (
        !isEqual(
          normalizeMetadataValue(k, draft.metadata[k]),
          normalizeMetadataValue(k, filledLive.metadata?.[k]),
        )
      )
        return true;
    }
  }
  if (!isEqual(draft.holdout ?? null, filledLive.holdout ?? null)) return true;
  // Pending ramp actions (create/detach) are meaningful changes even if no feature content changed
  if ((draftRevision.rampActions ?? []).length > 0) return true;
  return false;
}

export function mergeResultHasChanges(mergeResult: AutoMergeResult): boolean {
  if (!mergeResult.success) return true;
  const r = mergeResult.result;
  if (r.defaultValue !== undefined) return true;
  // `autoMerge` sets `rules` only when they differ from base. Presence
  // (including an explicit `[]` meaning "all rules deleted") is meaningful.
  if (r.rules !== undefined) return true;
  if (Object.keys(r.environmentsEnabled || {}).length > 0) return true;
  if (r.prerequisites !== undefined) return true;
  if (r.archived !== undefined) return true;
  if ("holdout" in r) return true;
  if (r.metadata !== undefined && Object.keys(r.metadata).length > 0)
    return true;
  return false;
}

// A single field that the live feature changed relative to a draft's base
// version — i.e. a change "published since this draft was created". The `key`
// mirrors the conflict keys used by `autoMerge` (e.g. "rules",
// "environmentsEnabled.prod", "metadata.description") and `name` is a
// human-readable label suitable for UI/notifications.
export interface LiveChange {
  key: string;
  name: string;
}

// Compute the set of fields that differ between the current live revision and
// the revision a draft was branched from (its base). This powers the
// "published in live since this draft's base" panel and the divergence
// warning/count surfaced before publish, as well as REST API friction
// payloads. It is purely descriptive — it never resolves or merges anything.
export function getLiveChangesSinceBase(
  live: RevisionFields,
  base: RevisionFields,
  environments: string[],
): LiveChange[] {
  const changes: LiveChange[] = [];

  if (live.defaultValue !== base.defaultValue) {
    changes.push({ key: "defaultValue", name: "Default Value" });
  }

  if (
    !isEqual(naiveFlattenV1Rules(live.rules), naiveFlattenV1Rules(base.rules))
  ) {
    changes.push({ key: "rules", name: "Rules" });
  }

  for (const env of environments) {
    const liveVal = live.environmentsEnabled?.[env];
    const baseVal = base.environmentsEnabled?.[env];
    if (!isEqual(liveVal, baseVal)) {
      changes.push({
        key: `environmentsEnabled.${env}`,
        name: `Env Enabled - ${env}`,
      });
    }
  }

  if (!isEqual(live.prerequisites ?? [], base.prerequisites ?? [])) {
    changes.push({ key: "prerequisites", name: "Prerequisites" });
  }

  if ((live.archived ?? false) !== (base.archived ?? false)) {
    changes.push({ key: "archived", name: "Archived" });
  }

  if (!isEqual(live.holdout ?? null, base.holdout ?? null)) {
    changes.push({ key: "holdout", name: "Holdout" });
  }

  const metadataKeys = new Set<keyof RevisionMetadata>([
    ...((Object.keys(live.metadata ?? {}) as (keyof RevisionMetadata)[]) || []),
    ...((Object.keys(base.metadata ?? {}) as (keyof RevisionMetadata)[]) || []),
  ]);
  for (const k of metadataKeys) {
    if (
      !isEqual(
        normalizeMetadataValue(k, live.metadata?.[k]),
        normalizeMetadataValue(k, base.metadata?.[k]),
      )
    ) {
      changes.push({ key: `metadata.${k}`, name: `Metadata - ${k}` });
    }
  }

  return changes;
}

// Classifies how a draft relates to the current live version:
//   "current"  — built on the live version; nothing changed underneath it
//   "diverged" — live advanced since the draft's base, but changes auto-merge
//   "conflict" — live advanced with changes that conflict and need resolution
export type DivergenceClass = "current" | "diverged" | "conflict";

export interface PublishGovernanceInput {
  // Status of the draft revision being acted on.
  revisionStatus: FeatureRevisionInterface["status"];
  // The version the draft was branched from.
  baseVersion: number;
  // The current live version of the feature.
  liveVersion: number;
  // Whether autoMerge produced a result with no unresolved conflicts.
  mergeSuccess: boolean;
  // The set of fields live changed since the draft's base (descriptive only).
  liveChanges: LiveChange[];
  // The live version captured at the moment the draft was approved. Null for
  // legacy approvals created before this was tracked.
  approvedBaseVersion?: number | null;
  // Org setting: when true, a stale draft must be rebased before publishing.
  requireRebaseBeforePublish?: boolean;
}

export interface PublishGovernanceResult {
  diverged: boolean;
  divergence: DivergenceClass;
  liveChanges: LiveChange[];
  // An approved draft whose approval no longer reflects the current live state
  // because changes were published after approval.
  staleApproval: boolean;
  // Rebasing is advisable (divergence or a stale approval). UI should surface
  // a "Rebase with live" affordance.
  recommendRebase: boolean;
  // Rebasing/conflict-resolution is mandatory before publishing (hard conflict,
  // or org policy requires same-base merges, or a stale approval under policy).
  rebaseRequired: boolean;
  // Whether publishing is allowed in the current state.
  canPublish: boolean;
  // Human-readable reason publishing is blocked (null when allowed).
  blockReason: string | null;
}

// Central governance decision for publishing/reviewing a draft revision. Pure
// and side-effect free so it can be unit tested and shared between the publish
// UI (callouts + CTA gating) and back-end enforcement. It does NOT perform the
// merge itself — callers pass in the merge outcome and the live-vs-base delta.
export function evaluatePublishGovernance({
  revisionStatus,
  baseVersion,
  liveVersion,
  mergeSuccess,
  liveChanges,
  approvedBaseVersion = null,
  requireRebaseBeforePublish = false,
}: PublishGovernanceInput): PublishGovernanceResult {
  const diverged = liveVersion !== baseVersion;
  const divergence: DivergenceClass = !mergeSuccess
    ? "conflict"
    : diverged
      ? "diverged"
      : "current";

  // An approval is stale when live moved past the point it was approved
  // against. When we have a tracked approval point, compare against it
  // precisely; otherwise (legacy approvals) fall back to raw divergence.
  const staleApproval =
    revisionStatus === "approved" &&
    ((approvedBaseVersion ?? null) !== null
      ? liveVersion !== approvedBaseVersion
      : diverged);

  const recommendRebase = divergence !== "current" || staleApproval;

  const rebaseRequired =
    divergence === "conflict" ||
    (requireRebaseBeforePublish &&
      (divergence === "diverged" || staleApproval));

  let canPublish = true;
  let blockReason: string | null = null;
  if (divergence === "conflict") {
    canPublish = false;
    blockReason =
      "Resolve conflicts with the live version before publishing this draft.";
  } else if (rebaseRequired) {
    canPublish = false;
    blockReason = staleApproval
      ? "Changes were published after this draft was approved. Rebase with live and get re-approval before publishing."
      : "This draft is based on an older version. Rebase with live before publishing.";
  }

  return {
    diverged,
    divergence,
    liveChanges,
    staleApproval,
    recommendRebase,
    rebaseRequired,
    canPublish,
    blockReason,
  };
}

// ── Scheduled / deferred publish ────────────────────────────────────────────
// Single source of truth lives in shared/revisions/scheduledPublish; re-exported
// here so feature surfaces importing from shared/util keep working. Imported from
// the specific file (not a barrel) to avoid a runtime import cycle.
export {
  isScheduledPublishPending,
  pendingScheduleWarning,
  isScheduledPublishDue,
  isScheduledPublishLockActive,
  isRevisionEditLockedBySchedule,
  findPublishLockingScheduledRevision,
} from "../revisions/scheduledPublish";
export { getFeaturePageDefaultVersion } from "../revisions/featurePageVersion";

// True if publishing the draft would change anything outside the target
// ref rule(s) matched by `isTargetRef`. Compares effective post-publish state
// (live overlaid with draft-set fields) vs live, sidestepping autoMerge's
// phantom diffs from sparse legacy revisions. Skips environmentsEnabled
// (auto-toggled on link) and metadata (no SDK payload impact).
export function draftHasChangesOutsideTargetRef(
  draftRevision: RevisionFields,
  filledLive: RevisionFields,
  isTargetRef: (rule: FeatureRule) => boolean,
): boolean {
  const effective = buildEffectiveDraft(draftRevision, filledLive);

  if (effective.defaultValue !== filledLive.defaultValue) return true;
  if ((effective.archived ?? false) !== (filledLive.archived ?? false))
    return true;
  if (!isEqual(effective.prerequisites ?? [], filledLive.prerequisites ?? []))
    return true;
  if (!isEqual(effective.holdout ?? null, filledLive.holdout ?? null))
    return true;

  const stripTargetRefs = (rules: FeatureRule[] | undefined) =>
    (rules ?? []).filter((rule) => !isTargetRef(rule));
  const liveOther = stripTargetRefs(naiveFlattenV1Rules(filledLive.rules));
  const draftOther = stripTargetRefs(naiveFlattenV1Rules(effective.rules));
  if (!isEqual(liveOther, draftOther)) return true;

  return false;
}

// Normalize a metadata field value for comparison.
export function normalizeMetadataValue(
  k: keyof RevisionMetadata,
  v: RevisionMetadata[keyof RevisionMetadata],
): unknown {
  if (k === "tags" || k === "targetingProjects")
    return (v as string[] | null | undefined) ?? [];
  if (k === "targetingAllProjects") return !!v;
  if (k === "description" || k === "owner" || k === "project")
    return (v as string | null | undefined) ?? "";
  // Normalize unset/undefined to null so a non-config snapshot doesn't diff
  // against an explicit null.
  if (k === "baseConfig") return (v as string | null | undefined) ?? null;
  return v;
}

// Returns true if the revision contains a change that affects all environments
// (prerequisites, archived, holdout, defaultValue, or metadata).
// Used by getDraftAffectedEnvironments and checkIfRevisionNeedsReview.
function revisionHasGlobalChange(
  revision: RevisionFields,
  base: RevisionFields,
  { ignoreArchived = false }: { ignoreArchived?: boolean } = {},
): boolean {
  if (
    revision.prerequisites !== undefined &&
    !isEqual(revision.prerequisites, base.prerequisites || [])
  )
    return true;
  if (
    !ignoreArchived &&
    revision.archived !== undefined &&
    revision.archived !== base.archived
  )
    return true;
  if (
    "holdout" in revision &&
    !isEqual(revision.holdout ?? null, base.holdout ?? null)
  )
    return true;
  if (revision.defaultValue !== base.defaultValue) return true;
  if (
    revision.metadata &&
    (Object.keys(revision.metadata) as (keyof RevisionMetadata)[]).some(
      (k) =>
        !isEqual(
          normalizeMetadataValue(k, revision.metadata![k]),
          normalizeMetadataValue(k, base.metadata?.[k]),
        ),
    )
  )
    return true;
  return false;
}

// Returns true if the revision's only *global* change is metadata (no
// prerequisites, archived, holdout, or defaultValue changes). Says nothing
// about environment-scoped changes (rules, kill switches, ramp actions) that
// may ride in the same draft; see `getDraftEnvironmentScopedChanges`.
export function revisionHasMetadataOnlyGlobalChange(
  revision: RevisionFields,
  base: RevisionFields,
): boolean {
  const hasNonMetadata =
    (revision.prerequisites !== undefined &&
      !isEqual(revision.prerequisites, base.prerequisites || [])) ||
    (revision.archived !== undefined && revision.archived !== base.archived) ||
    ("holdout" in revision &&
      !isEqual(revision.holdout ?? null, base.holdout ?? null)) ||
    revision.defaultValue !== base.defaultValue;
  if (hasNonMetadata) return false;
  return (
    !!revision.metadata &&
    (Object.keys(revision.metadata) as (keyof RevisionMetadata)[]).some(
      (k) =>
        !isEqual(
          normalizeMetadataValue(k, revision.metadata![k]),
          normalizeMetadataValue(k, base.metadata?.[k]),
        ),
    )
  );
}

// Granular three-way merge of two diverged rule arrays (matched by id).
// Rules that only one side touched merge automatically. A rule that both
// sides changed differently — including delete-vs-modify — produces its own
// `rules.<ruleId>` conflict, resolvable independently via the strategies map
// (`overwrite` = take the draft's version, `discard` = take live's). When
// both sides reordered the surviving rules differently, a `rules.order`
// conflict is emitted with the competing id sequences. The blanket "rules"
// strategy key is honored as a fallback that applies to every rule-level
// conflict, preserving the older all-or-nothing resolution contract.
//
// Returns the conflicts found (resolved or not) and the merged array — or
// `merged: null` while any rule-level conflict remains unresolved.
// Mutually-exclusive pairs; merged independently they can contradict.
const RULE_MERGE_CHUNKS: string[][] = [
  ["environments", "allEnvironments"],
  ["projects", "allProjects"],
];

function ruleTypeFamily(type: string | undefined): string {
  return type === "force" || type === "rollout"
    ? "force-rollout"
    : (type ?? "");
}

export type RuleMergeResult = ThreeWayMergeResult<FeatureRule>;

export function featureRuleMergeConfig(
  yours: FeatureRule,
): ThreeWayMergeConfig<FeatureRule> {
  // Type follows coverage here, so resolve coverage and derive it.
  const derivesTypeFromCoverage =
    ruleTypeFamily(yours.type) === "force-rollout";
  return {
    chunks: RULE_MERGE_CHUNKS,
    // What absent means on legacy rules. allEnvironments is omitted: its
    // absent meaning depends on whether an environments list is present.
    absentDefaults: {
      enabled: true,
      allProjects: true,
      coverage: 1,
      hashAttribute: "id",
      hashVersion: 1,
    },
    family: (r) => ruleTypeFamily(r.type),
    ignoreFields: () => (derivesTypeFromCoverage ? ["id", "type"] : ["id"]),
    derive: derivesTypeFromCoverage
      ? (merged) => {
          const coverage = merged.coverage;
          merged.type =
            typeof coverage === "number" && coverage < 1 ? "rollout" : "force";
        }
      : undefined,
  };
}

export function threeWayMergeRule(
  base: FeatureRule,
  theirs: FeatureRule,
  yours: FeatureRule,
): RuleMergeResult {
  return threeWayMerge<FeatureRule>(
    base,
    theirs,
    yours,
    featureRuleMergeConfig(yours),
  );
}

function mergeRulesGranular(
  base: FeatureRule[],
  live: FeatureRule[],
  revision: FeatureRule[],
  strategies: Record<string, MergeStrategy>,
): { merged: FeatureRule[] | null; conflicts: MergeConflict[] } {
  // Defensive: callers route through `naiveFlattenV1Rules` which already
  // filters nullish slots, but the merge keys by `r.id` and a stray nullish
  // entry would collapse every other rule into the `undefined` map slot.
  // Skip them here too rather than corrupting the merge silently.
  const filterValid = (rules: FeatureRule[]) =>
    rules.filter(
      (r): r is FeatureRule => r != null && typeof r === "object" && !!r.id,
    );
  base = filterValid(base);
  live = filterValid(live);
  revision = filterValid(revision);

  const baseById = new Map(base.map((r) => [r.id, r]));
  const liveById = new Map(live.map((r) => [r.id, r]));
  const revById = new Map(revision.map((r) => [r.id, r]));

  const conflicts: MergeConflict[] = [];
  // Per-key strategy with the blanket "rules" key as a legacy fallback.
  const strategyFor = (key: string): MergeStrategy =>
    strategies[key] || strategies["rules"] || "";
  const stringifySide = (rule: FeatureRule | undefined): string =>
    rule === undefined ? "" : JSON.stringify(rule, null, 2);

  // Decide a winner per rule id: the rule's merged content, or null when the
  // winning side deleted it. Ids with unresolved conflicts get no entry.
  const winners = new Map<string, FeatureRule | null>();
  const allIds = new Set([
    ...base.map((r) => r.id),
    ...live.map((r) => r.id),
    ...revision.map((r) => r.id),
  ]);

  for (const id of allIds) {
    const baseRule = baseById.get(id);
    const liveRule = liveById.get(id);
    const revRule = revById.get(id);
    const liveChanged = !isEqual(liveRule, baseRule);
    const revChanged = !isEqual(revRule, baseRule);

    if (liveChanged && revChanged && !isEqual(liveRule, revRule)) {
      // Both sides changed the same rule differently (an absent side means
      // that side deleted it) — a genuine per-rule conflict.
      const sourceRule = revRule ?? liveRule ?? baseRule;
      const desc =
        typeof sourceRule?.description === "string"
          ? sourceRule.description.trim()
          : "";
      const conflictInfo: MergeConflict = {
        name: desc ? `Rule – ${desc}` : `Rule – ${id}`,
        key: `rules.${id}`,
        base: stringifySide(baseRule),
        live: stringifySide(liveRule),
        revision: stringifySide(revRule),
        resolved: false,
      };
      const strategy = strategyFor(conflictInfo.key);
      if (strategy === "overwrite") {
        conflictInfo.resolved = true;
        winners.set(id, revRule ?? null);
      } else if (strategy === "discard") {
        conflictInfo.resolved = true;
        winners.set(id, liveRule ?? null);
      }
      conflicts.push(conflictInfo);
      continue;
    }

    // At most one side changed (or both made the identical change): the
    // changed side wins. An absent winner is a deletion — honoring it here is
    // what keeps draft deletions from being silently resurrected and live
    // deletions from reappearing.
    winners.set(id, (revChanged ? revRule : liveRule) ?? null);
  }

  // Ordering: compare each side's relative order of the ids it shares with
  // base. If only the draft reordered, its order wins; if only live did (or
  // neither), live's order wins; if both reordered differently, that is an
  // order conflict the caller must resolve via `rules.order`.
  const relativeOrder = (
    rules: FeatureRule[],
    others: Map<string, FeatureRule>,
  ): string[] => rules.map((r) => r.id).filter((id) => others.has(id));
  const liveReordered = !isEqual(
    relativeOrder(live, baseById),
    relativeOrder(base, liveById),
  );
  const revReordered = !isEqual(
    relativeOrder(revision, baseById),
    relativeOrder(base, revById),
  );

  let useDraftOrder = revReordered && !liveReordered;
  if (liveReordered && revReordered) {
    const liveCommon = relativeOrder(live, revById);
    const revCommon = relativeOrder(revision, liveById);
    if (!isEqual(liveCommon, revCommon)) {
      const conflictInfo: MergeConflict = {
        name: "Rule Order",
        key: "rules.order",
        base: JSON.stringify(
          base.map((r) => r.id),
          null,
          2,
        ),
        live: JSON.stringify(
          live.map((r) => r.id),
          null,
          2,
        ),
        revision: JSON.stringify(
          revision.map((r) => r.id),
          null,
          2,
        ),
        resolved: false,
      };
      const strategy = strategyFor(conflictInfo.key);
      if (strategy === "overwrite") {
        conflictInfo.resolved = true;
        useDraftOrder = true;
      } else if (strategy === "discard") {
        conflictInfo.resolved = true;
      }
      conflicts.push(conflictInfo);
    }
  }

  if (conflicts.some((c) => !c.resolved)) {
    return { merged: null, conflicts };
  }

  // Walk the winning side's ordering pushing each id's winner, then append
  // winners only present on the other side (that side's additions).
  const primary = useDraftOrder ? revision : live;
  const secondary = useDraftOrder ? live : revision;
  const merged: FeatureRule[] = [];
  const placed = new Set<string>();
  for (const rule of [...primary, ...secondary]) {
    if (placed.has(rule.id)) continue;
    placed.add(rule.id);
    const winner = winners.get(rule.id);
    if (winner) merged.push(winner);
  }

  return { merged, conflicts };
}

// Pending ramp actions reference draft rules by id. After a rebase the
// referenced rule may no longer exist (e.g. live deleted a rule the draft
// never touched, so the merge dropped it) — such actions can never execute
// and would otherwise ride along silently until publish-time orphan cleanup.
// Returns the surviving actions plus the orphans so callers can persist the
// prune and record it in the audit log. Actions without a rule reference are
// kept as-is.
export function pruneOrphanedRampActions<T extends { ruleId?: string }>(
  rampActions: T[] | undefined,
  rules: FeatureRule[],
): { kept: T[]; pruned: T[] } {
  const ruleIds = new Set(rules.map((r) => r?.id).filter(Boolean));
  const kept: T[] = [];
  const pruned: T[] = [];
  for (const action of rampActions ?? []) {
    if (!action.ruleId || ruleIds.has(action.ruleId)) {
      kept.push(action);
    } else {
      pruned.push(action);
    }
  }
  return { kept, pruned };
}

// The record fields a rebase rewrites; a failed publish restores exactly these.
export const REBASED_REVISION_FIELDS = [
  "baseVersion",
  "defaultValue",
  "rules",
  "environmentsEnabled",
  "prerequisites",
  "archived",
  "metadata",
  "holdout",
] as const;

export type RebasedRevisionChanges = Required<
  Pick<RevisionChanges, (typeof REBASED_REVISION_FIELDS)[number]>
> &
  Pick<RevisionChanges, "rampActions">;

// A draft re-expressed on top of live, the way a rebase records it. A draft
// that goes on being edited also drops ramp actions whose rule the merge removed.
export function rebasedRevisionChanges({
  feature,
  revision,
  liveVersion,
  result,
  environmentIds,
  pruneRampActions = true,
}: {
  feature: FeatureInterface;
  revision: Pick<FeatureRevisionInterface, "rampActions">;
  liveVersion: number;
  result: MergeResultChanges;
  environmentIds: string[];
  pruneRampActions?: boolean;
}): { changes: RebasedRevisionChanges; logValue: string } {
  const rules = result.rules ?? feature.rules ?? [];
  const environmentsEnabled: Record<string, boolean> = {};
  environmentIds.forEach((env) => {
    environmentsEnabled[env] =
      result.environmentsEnabled?.[env] ??
      feature.environmentSettings?.[env]?.enabled ??
      false;
  });
  const liveMetadata = featureMetadataEnvelope(feature);
  const { kept, pruned } = pruneRampActions
    ? pruneOrphanedRampActions(revision.rampActions, rules)
    : { kept: revision.rampActions, pruned: [] };
  return {
    changes: {
      baseVersion: liveVersion,
      defaultValue: result.defaultValue ?? feature.defaultValue,
      rules,
      environmentsEnabled,
      prerequisites: result.prerequisites ?? feature.prerequisites ?? [],
      archived: result.archived ?? feature.archived ?? false,
      metadata: result.metadata
        ? { ...liveMetadata, ...result.metadata }
        : liveMetadata,
      holdout:
        "holdout" in result
          ? (result.holdout ?? null)
          : (feature.holdout ?? null),
      ...(pruned.length > 0 ? { rampActions: kept } : {}),
    },
    logValue: JSON.stringify(
      pruned.length > 0 ? { ...result, prunedRampActions: pruned } : result,
    ),
  };
}

// A missing entry means disabled; a missing map means the state is unknown.
function recordedEnvEnabled(
  revision: RevisionFields,
  env: string,
): boolean | undefined {
  if (!revision.environmentsEnabled) return undefined;
  return revision.environmentsEnabled[env] ?? false;
}

export function autoMerge(
  live: RevisionFields,
  base: RevisionFields,
  revision: RevisionFields,
  environments: string[],
  strategies: Record<string, MergeStrategy>,
): AutoMergeResult {
  const result: MergeResultChanges = {};
  const diverged = live.version !== base.version;

  // Normalize all three sides up front. Pre-migration audit logs / draft
  // revisions may still arrive in v1 shape (Record<env, FeatureRule[]>);
  // normalize to a canonical v2 FeatureRule[] before any merge reasoning.
  const liveRules = naiveFlattenV1Rules(live.rules);
  const baseRules = naiveFlattenV1Rules(base.rules);
  const revRules = naiveFlattenV1Rules(revision.rules);
  // `environments` is retained in the signature for call-site compatibility
  // and for the environmentsEnabled / override paths below, but rule merging
  // now operates on the flat v2 array — not a per-env projection.
  void environments;

  // No divergence path: only include revision changes that differ from base
  if (!diverged) {
    if (revision.defaultValue !== base.defaultValue) {
      result.defaultValue = revision.defaultValue;
    }

    if (revision.rules !== undefined && !isEqual(revRules, baseRules)) {
      result.rules = revRules;
    }

    // environmentsEnabled — anchor to the live feature model, not the base
    // snapshot. `base` and `live` share a version here, so they should match;
    // when they drift (e.g. a legacy v1 REST write that updated the feature doc
    // but not the revision), a stale base value that equals the draft would
    // otherwise swallow a real toggle and report "no changes to publish".
    // `live` is feature-model-sourced (liveRevisionFromFeature), matching
    // draftDiffersFromLive so the dashboard and REST publish gates stay in unison.
    if (revision.environmentsEnabled) {
      for (const env of Object.keys(revision.environmentsEnabled)) {
        const revVal = revision.environmentsEnabled[env];
        if (revVal !== recordedEnvEnabled(live, env)) {
          result.environmentsEnabled = result.environmentsEnabled || {};
          result.environmentsEnabled[env] = revVal;
        }
      }
    }

    // prerequisites
    if (
      revision.prerequisites !== undefined &&
      !isEqual(revision.prerequisites, base.prerequisites || [])
    ) {
      result.prerequisites = revision.prerequisites;
    }

    // archived
    if (
      revision.archived !== undefined &&
      revision.archived !== base.archived
    ) {
      result.archived = revision.archived;
    }

    // holdout — compared against live, not base. Membership lives on the feature
    // document, and a base revision snapshot can predate an attach that happened
    // outside a publish, in which case a draft's removal equals the stale base
    // and the change would be dropped. `live` is canonical (see
    // liveRevisionFromFeature), which also keeps this in step with
    // draftDiffersFromLive.
    if (
      "holdout" in revision &&
      !isEqual(revision.holdout ?? null, live.holdout ?? null)
    ) {
      result.holdout = revision.holdout;
    }

    // metadata — per-field comparison
    if (revision.metadata) {
      const metadataResult: RevisionMetadata = {};
      let hasMetadataChanges = false;
      for (const k of Object.keys(
        revision.metadata,
      ) as (keyof RevisionMetadata)[]) {
        const revNorm = normalizeMetadataValue(k, revision.metadata[k]);
        const baseNorm = normalizeMetadataValue(k, base.metadata?.[k]);
        if (!isEqual(revNorm, baseNorm)) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (metadataResult as any)[k] = revision.metadata[k];
          hasMetadataChanges = true;
        }
      }
      if (hasMetadataChanges) result.metadata = metadataResult;
    }

    return { success: true, result, conflicts: [] };
  }

  // Diverged path: three-way merge with conflict detection
  const conflicts: MergeConflict[] = [];

  // defaultValue
  if (
    revision.defaultValue !== base.defaultValue &&
    revision.defaultValue !== live.defaultValue
  ) {
    if (live.defaultValue !== base.defaultValue) {
      const conflictInfo: MergeConflict = {
        name: "Default Value",
        key: "defaultValue",
        base: base.defaultValue,
        live: live.defaultValue,
        revision: revision.defaultValue,
        resolved: false,
      };
      const strategy = strategies["defaultValue"];
      if (strategy === "overwrite") {
        conflictInfo.resolved = true;
        result.defaultValue = revision.defaultValue;
      } else if (strategy === "discard") {
        conflictInfo.resolved = true;
      }
      conflicts.push(conflictInfo);
    } else {
      result.defaultValue = revision.defaultValue;
    }
  }

  // rules (flat v2 array — granular per-rule merge)
  if (revision.rules !== undefined && !isEqual(revRules, baseRules)) {
    if (!isEqual(revRules, liveRules)) {
      if (!isEqual(liveRules, baseRules)) {
        // Both sides diverged from base. Merge rule-by-rule: untouched/
        // one-sided changes merge automatically, while rules both sides
        // changed differently surface as individual `rules.<ruleId>`
        // conflicts (plus `rules.order` for competing reorders), each
        // resolvable independently.
        const ruleMerge = mergeRulesGranular(
          baseRules,
          liveRules,
          revRules,
          strategies,
        );
        conflicts.push(...ruleMerge.conflicts);
        if (
          ruleMerge.merged !== null &&
          !isEqual(ruleMerge.merged, liveRules)
        ) {
          result.rules = ruleMerge.merged;
        }
      } else {
        // Only revision changed; adopt its rules wholesale.
        result.rules = revRules;
      }
    }
  }

  // environmentsEnabled (per-env boolean)
  if (revision.environmentsEnabled) {
    for (const env of Object.keys(revision.environmentsEnabled)) {
      const revVal = revision.environmentsEnabled[env];
      const baseVal = recordedEnvEnabled(base, env);
      const liveVal = recordedEnvEnabled(live, env);
      if (revVal === baseVal || revVal === liveVal) continue;

      if (liveVal !== baseVal && !isEqual(liveVal, revVal)) {
        const conflictInfo: MergeConflict = {
          name: `Env Enabled - ${env}`,
          key: `environmentsEnabled.${env}`,
          base: JSON.stringify(baseVal),
          live: JSON.stringify(liveVal),
          revision: JSON.stringify(revVal),
          resolved: false,
        };
        const strategy = strategies[conflictInfo.key];
        if (strategy === "overwrite") {
          conflictInfo.resolved = true;
          result.environmentsEnabled = result.environmentsEnabled || {};
          result.environmentsEnabled[env] = revVal;
        } else if (strategy === "discard") {
          conflictInfo.resolved = true;
        }
        conflicts.push(conflictInfo);
      } else {
        result.environmentsEnabled = result.environmentsEnabled || {};
        result.environmentsEnabled[env] = revVal;
      }
    }
  }

  // prerequisites (flat array)
  if (revision.prerequisites !== undefined) {
    const revVal = revision.prerequisites;
    const baseVal = base.prerequisites || [];
    const liveVal = live.prerequisites || [];
    if (!isEqual(revVal, baseVal) && !isEqual(revVal, liveVal)) {
      if (!isEqual(liveVal, baseVal) && !isEqual(liveVal, revVal)) {
        const conflictInfo: MergeConflict = {
          name: "Prerequisites",
          key: "prerequisites",
          base: JSON.stringify(baseVal, null, 2),
          live: JSON.stringify(liveVal, null, 2),
          revision: JSON.stringify(revVal, null, 2),
          resolved: false,
        };
        const strategy = strategies["prerequisites"];
        if (strategy === "overwrite") {
          conflictInfo.resolved = true;
          result.prerequisites = revVal;
        } else if (strategy === "discard") {
          conflictInfo.resolved = true;
        }
        conflicts.push(conflictInfo);
      } else {
        result.prerequisites = revVal;
      }
    }
  }

  // archived (simple boolean, same conflict pattern as environmentsEnabled)
  if (revision.archived !== undefined) {
    const revVal = revision.archived;
    const baseVal = base.archived;
    const liveVal = live.archived;
    if (revVal !== baseVal && revVal !== liveVal) {
      if (liveVal !== baseVal && liveVal !== revVal) {
        const conflictInfo: MergeConflict = {
          name: "Archived",
          key: "archived",
          base: JSON.stringify(baseVal),
          live: JSON.stringify(liveVal),
          revision: JSON.stringify(revVal),
          resolved: false,
        };
        const strategy = strategies["archived"];
        if (strategy === "overwrite") {
          conflictInfo.resolved = true;
          result.archived = revVal;
        } else if (strategy === "discard") {
          conflictInfo.resolved = true;
        }
        conflicts.push(conflictInfo);
      } else {
        result.archived = revVal;
      }
    }
  }

  // holdout (nullable object, same conflict pattern as archived) — differing
  // from live is what makes it a change, since membership lives on the feature
  // document and a base snapshot can predate an attach made outside a publish.
  // base is then only consulted to tell a conflict from a clean change.
  if ("holdout" in revision) {
    const revVal = revision.holdout ?? null;
    const baseVal = base.holdout ?? null;
    const liveVal = live.holdout ?? null;
    if (!isEqual(revVal, liveVal)) {
      if (!isEqual(liveVal, baseVal)) {
        const conflictInfo: MergeConflict = {
          name: "Holdout",
          key: "holdout",
          base: JSON.stringify(baseVal),
          live: JSON.stringify(liveVal),
          revision: JSON.stringify(revVal),
          resolved: false,
        };
        const strategy = strategies["holdout"];
        if (strategy === "overwrite") {
          conflictInfo.resolved = true;
          result.holdout = revVal;
        } else if (strategy === "discard") {
          conflictInfo.resolved = true;
        }
        conflicts.push(conflictInfo);
      } else {
        result.holdout = revVal;
      }
    }
  }

  // metadata (per-field)
  if (revision.metadata) {
    const metadataResult: RevisionMetadata = {};
    let hasMetadataChanges = false;
    for (const k of Object.keys(
      revision.metadata,
    ) as (keyof RevisionMetadata)[]) {
      const revVal = revision.metadata[k];
      const baseVal = base.metadata?.[k];
      const liveVal = live.metadata?.[k];
      const revNorm = normalizeMetadataValue(k, revVal);
      const baseNorm = normalizeMetadataValue(k, baseVal);
      const liveNorm = normalizeMetadataValue(k, liveVal);
      if (isEqual(revNorm, baseNorm) || isEqual(revNorm, liveNorm)) continue;

      if (!isEqual(liveNorm, baseNorm) && !isEqual(liveNorm, revNorm)) {
        const conflictInfo: MergeConflict = {
          name: `Metadata - ${k}`,
          key: `metadata.${k}`,
          base: JSON.stringify(baseVal),
          live: JSON.stringify(liveVal),
          revision: JSON.stringify(revVal),
          resolved: false,
        };
        const strategy = strategies[conflictInfo.key];
        if (strategy === "overwrite") {
          conflictInfo.resolved = true;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (metadataResult as any)[k] = revVal;
          hasMetadataChanges = true;
        } else if (strategy === "discard") {
          conflictInfo.resolved = true;
        }
        conflicts.push(conflictInfo);
      } else {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (metadataResult as any)[k] = revVal;
        hasMetadataChanges = true;
      }
    }
    if (hasMetadataChanges) result.metadata = metadataResult;
  }

  if (conflicts.some((c) => !c.resolved)) {
    return { success: false, conflicts };
  }

  return { success: true, conflicts, result };
}

export type ValidateConditionReturn = {
  success: boolean;
  empty: boolean;
  suggestedValue?: string;
  error?: string;
};
export function validateCondition(
  condition?: string,
  groupMap?: GroupMap,
  skipSavedGroupCycleCheck: boolean = false,
): ValidateConditionReturn {
  if (!condition || condition === "{}") {
    return { success: true, empty: true };
  }
  try {
    const res = JSON.parse(condition);
    if (!res || typeof res !== "object") {
      return { success: false, empty: false, error: "Must be object" };
    }

    const structureError = findMalformedConditionOperator(res);
    if (structureError) {
      return { success: false, empty: false, error: structureError };
    }

    const scrubbed = cloneDeep(res);
    recursiveWalk(
      scrubbed,
      createV1SavedGroupsOperatorHandler(groupMap || new Map()),
    );
    const savedGroupError = describeSavedGroupError(
      scrubbed,
      skipSavedGroupCycleCheck,
    );
    if (savedGroupError) {
      return {
        success: false,
        empty: false,
        // Without the groups, every referenced group would read as missing
        error: groupMap
          ? savedGroupError
          : "Saved Groups cannot be referenced inside this condition. Use Saved Group targeting instead.",
      };
    }

    // TODO: validate beyond just making sure it's valid JSON
    return { success: true, empty: false };
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : String(e);
    // See if it can be repaired automatically
    try {
      const fixed = parseLooseJSON(condition);
      return {
        success: false,
        empty: false,
        suggestedValue: JSON.stringify(fixed),
        error: errMsg,
      };
    } catch {
      return { success: false, empty: false, error: errMsg };
    }
  }
}

// Prerequisite conditions run against {"value": <flag_value>}, never the
// user's attributes, so a Saved Group's targeting has nothing to match there.
export function validatePrerequisiteCondition(
  condition?: string,
): ValidateConditionReturn {
  let usesSavedGroups = false;
  try {
    recursiveWalk(JSON.parse(condition || "{}"), ([key]) => {
      if (key === "$savedGroups") usesSavedGroups = true;
    });
  } catch {
    // validateCondition reports the syntax error
  }
  if (usesSavedGroups) {
    return {
      success: false,
      empty: false,
      error:
        '$savedGroups cannot be used in prerequisite conditions, which are evaluated against {"value": <flag_value>} rather than attributes. Use $inGroup to match the value against a Saved Group\'s list.',
    };
  }
  return validateCondition(condition);
}

const isNonNullObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object";

// Shapes that make evalCondition throw rather than return false: a null
// operand under a logical operator or $elemMatch.
function findMalformedConditionOperator(condition: unknown): string | null {
  if (!isNonNullObject(condition)) return null;
  for (const [key, value] of Object.entries(condition)) {
    if (key === "$and" || key === "$or" || key === "$nor") {
      if ((value ?? null) === null) return `${key} cannot be null`;
      if (!Array.isArray(value)) continue;
      for (const item of value) {
        if ((item ?? null) === null) return `${key} cannot contain null`;
        const err = findMalformedConditionOperator(item);
        if (err) return err;
      }
    } else if (key === "$not") {
      if ((value ?? null) === null) return "$not cannot be null";
      const err = findMalformedConditionOperator(value);
      if (err) return err;
    } else if (!key.startsWith("$")) {
      const err = findMalformedOperatorValue(value);
      if (err) return err;
    }
  }
  return null;
}

const isOperatorObject = (v: unknown): v is Record<string, unknown> => {
  if (!isNonNullObject(v) || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  return keys.length > 0 && keys.every((k) => k.startsWith("$"));
};

function findMalformedOperatorValue(value: unknown): string | null {
  if (!isOperatorObject(value)) return null;
  for (const [op, operand] of Object.entries(value)) {
    if (op === "$elemMatch") {
      if ((operand ?? null) === null) return "$elemMatch cannot be null";
      // As in the SDK, $or, $and, $nor, or $savedGroup make it a condition on
      // each item's fields rather than operators on each item
      const err =
        isOperatorObject(operand) &&
        !Object.keys(operand).some((k) =>
          ["$or", "$and", "$nor", "$savedGroup"].includes(k),
        )
          ? findMalformedOperatorValue(operand)
          : findMalformedConditionOperator(operand);
      if (err) return err;
    } else if (op === "$not" || op === "$size") {
      const err = findMalformedOperatorValue(operand);
      if (err) return err;
    } else if ((op === "$all" || op === "$alli") && Array.isArray(operand)) {
      for (const item of operand) {
        const err = findMalformedOperatorValue(item);
        if (err) return err;
      }
    }
  }
  return null;
}

export function validateAndFixCondition(
  condition: string | undefined,
  applySuggestion: (suggestion: string) => void,
  throwOnSuggestion: boolean = true,
  groupMap?: GroupMap,
  skipSavedGroupCycleCheck: boolean = false,
): ValidateConditionReturn {
  const res = validateCondition(condition, groupMap, skipSavedGroupCycleCheck);
  if (res.success) return res;
  if (res.suggestedValue) {
    applySuggestion(res.suggestedValue);
    if (!throwOnSuggestion) return res;
    throw new Error(
      "We fixed some syntax errors in your targeting condition JSON. Please verify the changes and save again.",
    );
  }
  throw new Error("Invalid targeting condition JSON: " + res.error);
}

// MongoDB-style logical operators whose values wrap nested sub-conditions
// rather than attribute keys. $and/$or/$nor take arrays; $not takes a single
// object (or inline operators).
const LOGICAL_CONDITION_OPS = new Set(["$and", "$or", "$nor", "$not"]);

// Walks a parsed targeting condition and returns the set of attribute field
// names referenced at the root (e.g. "userId" in { userId: { $eq: "x" } }).
// - Skips any $-prefixed operator keys (values are either nested conditions
//   or literal comparators, never attribute names).
// - Recurses into $and/$or/$nor/$not so nested targeting still surfaces its
//   attribute keys.
// - Dot-notation keys (e.g. "user.id") are reported as the full key; callers
//   that check against attributeSchema should compare against the root segment.
export function extractConditionAttributeKeys(condition: unknown): string[] {
  const found = new Set<string>();

  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const [key, value] of Object.entries(
      node as Record<string, unknown>,
    )) {
      if (LOGICAL_CONDITION_OPS.has(key)) {
        walk(value);
        continue;
      }
      if (key.startsWith("$")) {
        // Non-logical operators ($eq, $in, $elemMatch, $inGroup, ...) — their
        // values are comparison operands / nested conditions, not attribute keys.
        continue;
      }
      found.add(key);
    }
  };

  walk(condition);
  return Array.from(found);
}

// Canonical shape for the opt-in attribute registration check. The org
// setting is stored as either a legacy boolean (older orgs) or this object
// (new orgs / orgs that have toggled the new project-scoping switch). All
// readers should funnel through `getRequireRegisteredAttributesSettings`
// rather than poking at the raw setting so they handle both shapes.
export type RequireRegisteredAttributesSettings = {
  // Master switch — when false, all checks are skipped.
  isOn: boolean;
  // When true, attributes that exist but aren't scoped to the current
  // project are also rejected. When false, project-scope mismatches are
  // ignored and only truly-unknown attribute keys fail.
  requireProjectScoping: boolean;
};

// Normalizes the raw org setting into `{ isOn, requireProjectScoping }`.
// Legacy boolean `true` maps to `{ isOn: true, requireProjectScoping: true }`
// to preserve the strict behavior orgs were already getting before the
// project-scoping toggle existed. `false` / undefined / null map to off.
export function getRequireRegisteredAttributesSettings(
  raw: boolean | RequireRegisteredAttributesSettings | undefined | null,
): RequireRegisteredAttributesSettings {
  if (!raw) return { isOn: false, requireProjectScoping: false };
  if (typeof raw === "boolean") {
    return { isOn: true, requireProjectScoping: true };
  }
  return {
    isOn: !!raw.isOn,
    // Default to `true` when the object is missing the field — keeps strict
    // behavior the default for newly-created objects too.
    requireProjectScoping: raw.requireProjectScoping !== false,
  };
}

// Whether a scoped attribute must be in any of the projects reached, or all.
export type AttributeProjectMatch = "any" | "all";

export function getAttributeProjectMatch(
  settings: { matchAttributesToAllProjects?: boolean } | undefined | null,
): AttributeProjectMatch {
  return settings?.matchAttributesToAllProjects ? "all" : "any";
}

// No attribute projects means everywhere; an empty scope means nothing to check.
export function isAttributeInProjectScope(
  attributeProjects: string[] | undefined,
  scopeProjects: string[],
  match: AttributeProjectMatch,
): boolean {
  if (!scopeProjects.length || !attributeProjects?.length) return true;
  const available = (p: string) => attributeProjects.includes(p);
  return match === "all"
    ? scopeProjects.every(available)
    : scopeProjects.some(available);
}

// Splits `keys` into two buckets so callers can write a precise error:
//   - `unknown`: not declared in the schema at all (or archived) — typical typo.
//   - `outOfProject`: declared and active, but scoped to a different project
//     than the rule/experiment lives in. Catches the "attribute exists but
//     this project isn't on its scope list" case, which the user otherwise
//     reads as "Unknown attribute" and tries to re-create.
// Dot-notation keys are checked against their root segment, matching how
// attribute schema is declared.
export function categorizeUnregisteredAttributes(
  keys: string[],
  attributeSchema: SDKAttributeSchema | undefined,
  project?: string | string[],
  match: AttributeProjectMatch = "any",
): { unknown: string[]; outOfProject: string[] } {
  const projects = Array.isArray(project) ? project : project ? [project] : [];
  // root segment -> projects[] declared on the (active) attribute. Missing
  // entries mean the attribute isn't declared (or is archived).
  const declared = new Map<string, string[] | undefined>();
  for (const attr of attributeSchema ?? []) {
    if (attr.archived) continue;
    declared.set(attr.property, attr.projects);
  }

  const unknown: string[] = [];
  const outOfProject: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) continue;
    seen.add(key);
    const root = key.split(".")[0];
    if (!declared.has(root)) {
      unknown.push(key);
      continue;
    }
    const attrProjects = declared.get(root);
    if (!isAttributeInProjectScope(attrProjects, projects, match)) {
      outOfProject.push(key);
    }
  }
  return { unknown, outOfProject };
}

export function formatUnregisteredAttributesError(
  label: string,
  buckets: { unknown: string[]; outOfProject: string[] },
  match: AttributeProjectMatch = "any",
): string {
  const quote = (keys: string[]) => keys.map((k) => `"${k}"`).join(", ");
  const parts: string[] = [];
  if (buckets.unknown.length) {
    parts.push(
      `Unknown attribute key(s) on ${label}: ${quote(buckets.unknown)}.`,
    );
  }
  if (buckets.outOfProject.length) {
    parts.push(
      match === "all"
        ? `Attribute key(s) are not available in every Project this ${label} reaches: ${quote(buckets.outOfProject)}.`
        : `Attribute key(s) are not part of this project's scope: ${quote(buckets.outOfProject)}.`,
    );
  }
  return parts.join("\n");
}

export type AttributeParts = {
  hashAttribute?: string | null;
  fallbackAttribute?: string | null;
  condition?: string | null;
};

const parseConditionJSON = (condition: string | null | undefined): unknown => {
  try {
    return JSON.parse(condition || "{}");
  } catch {
    // Condition validation reports the JSON error.
    return condition;
  }
};

// Splits the attributes a save uses by whether it sets the field naming them.
export function getAttributeKeysByChange(
  parts: AttributeParts,
  existing?: AttributeParts,
): { changed: string[]; kept: string[] } {
  const changed: string[] = [];
  const kept: string[] = [];
  const bucket = (field: "hashAttribute" | "fallbackAttribute") =>
    existing && parts[field] === existing[field] ? kept : changed;

  if (parts.hashAttribute) bucket("hashAttribute").push(parts.hashAttribute);
  if (parts.fallbackAttribute) {
    bucket("fallbackAttribute").push(parts.fallbackAttribute);
  }
  const condition = parseConditionJSON(parts.condition);
  // The app's condition builder reformats the JSON it loads.
  const conditionKept =
    !!existing && isEqual(condition, parseConditionJSON(existing.condition));
  (conditionKept ? kept : changed).push(
    ...extractConditionAttributeKeys(condition),
  );
  return { changed, kept };
}

// Null when the save may go ahead. An attribute the save keeps is refused only
// when a change to the rule's Projects puts it out of scope, so a rule that
// already breaks the setting stays editable.
export function getUnregisteredAttributesError({
  label,
  parts,
  existing,
  attributeSchema,
  requireRegisteredAttributes,
  projects,
  match = "any",
}: {
  label: string;
  parts: AttributeParts;
  // `scopeProjects` is the scope before the save (null = everywhere); omit it
  // when the save cannot move the scope.
  existing?: AttributeParts & { scopeProjects?: string[] | null };
  attributeSchema: SDKAttributeSchema | undefined;
  requireRegisteredAttributes:
    | boolean
    | RequireRegisteredAttributesSettings
    | undefined
    | null;
  projects: string[] | null;
  match?: AttributeProjectMatch;
}): string | null {
  const { isOn, requireProjectScoping } =
    getRequireRegisteredAttributesSettings(requireRegisteredAttributes);
  if (!isOn) return null;

  const { changed, kept } = getAttributeKeysByChange(parts, existing);
  const scope = (requireProjectScoping && projects) || [];
  const { unknown, outOfProject } = categorizeUnregisteredAttributes(
    changed,
    attributeSchema,
    scope,
    match,
  );

  const previousScope = existing?.scopeProjects;
  if (previousScope !== undefined) {
    const outside = (projectIds: string[]) =>
      categorizeUnregisteredAttributes(kept, attributeSchema, projectIds, match)
        .outOfProject;
    // Under "any", a gained Project can only bring attributes into scope.
    const gained =
      match === "all" && previousScope ? difference(scope, previousScope) : [];
    outOfProject.push(
      ...difference(outside(scope), outside(previousScope ?? [])),
      ...outside(gained),
    );
  }

  if (!unknown.length && !outOfProject.length) return null;
  return formatUnregisteredAttributesError(
    label,
    { unknown, outOfProject: uniq(outOfProject) },
    match,
  );
}

// Returns the subset of `keys` that are NOT declared as active attributes in
// `attributeSchema`, including those scoped to other projects. Equivalent to
// `unknown ∪ outOfProject` from `categorizeUnregisteredAttributes`. Kept for
// backward compatibility; new callers that need a richer error should use
// `categorizeUnregisteredAttributes` directly.
export function findUnregisteredAttributes(
  keys: string[],
  attributeSchema: SDKAttributeSchema | undefined,
  project?: string | string[],
): string[] {
  const { unknown, outOfProject } = categorizeUnregisteredAttributes(
    keys,
    attributeSchema,
    project,
  );
  return [...unknown, ...outOfProject];
}

export function getDefaultPrerequisiteCondition(parentFeature?: {
  valueType?: "boolean" | "string" | "number" | "json";
}) {
  const valueType = parentFeature?.valueType || "boolean";
  if (valueType === "boolean") {
    return `{"value": true}`;
  }
  return `{"value": {"$exists": true}}`;
}

export function isFeatureCyclic(
  feature: FeatureInterface,
  featuresMap: Map<string, FeatureInterface>,
  revision?: FeatureRevisionInterface,
  envs?: string[],
): [boolean, string | null] {
  const visited = new Set<string>();
  const stack = new Set<string>();

  const newFeature = cloneDeep(feature);
  if (revision && revision.rules !== undefined) {
    // v2: overlay the revision's top-level rules onto the feature. Per-env
    // filtering happens downstream via `getRulesForEnvironment`.
    newFeature.rules = naiveFlattenV1Rules(revision.rules);
  }
  if (!envs) {
    envs = Object.keys(newFeature.environmentSettings || {});
  }

  const visit = (feature: FeatureInterface): [boolean, string | null] => {
    if (stack.has(feature.id)) return [true, feature.id];
    if (visited.has(feature.id)) return [false, null];

    stack.add(feature.id);
    visited.add(feature.id);

    const prerequisiteIds = (feature.prerequisites || []).map((p) => p.id);
    for (const eid of Object.keys(feature.environmentSettings || {})) {
      if (!envs?.includes(eid)) continue;
      // v2: project the flat top-level rules array to this env and inspect
      // each rule's `prerequisites[]`. Legacy test fixtures still carry v1
      // `environmentSettings[eid].rules` — fall back when v2 array is absent.
      const v2RulesForEnv = getRulesForEnvironment(feature.rules, eid);
      const legacyRulesForEnv = Array.isArray(feature.rules)
        ? []
        : ((
            feature.environmentSettings?.[eid] as unknown as {
              rules?: FeatureRule[];
            }
          )?.rules ?? []);
      const rulesForEnv = v2RulesForEnv.length
        ? v2RulesForEnv
        : legacyRulesForEnv;
      for (const rule of rulesForEnv) {
        if (rule?.prerequisites?.length) {
          const rulePrerequisiteIds = rule.prerequisites.map((p) => p.id);
          prerequisiteIds.push(...rulePrerequisiteIds);
        }
      }
    }

    for (const prerequisiteId of prerequisiteIds) {
      const parentFeature = featuresMap.get(prerequisiteId);
      if (parentFeature && visit(parentFeature)[0])
        return [true, prerequisiteId];
    }

    stack.delete(feature.id);
    return [false, null];
  };

  return visit(newFeature);
}

type PrerequisiteState = "deterministic" | "conditional" | "cyclic";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PrerequisiteValue = any;
export type PrerequisiteStateResult = {
  state: PrerequisiteState;
  value: PrerequisiteValue;
};
export function evaluatePrerequisiteState(
  feature: FeatureInterface,
  featuresMap: Map<string, FeatureInterface>,
  env: string,
  skipRootConditions: boolean = false,
  skipCyclicCheck: boolean = false,
): PrerequisiteStateResult {
  let isTopLevel = true;
  if (!skipCyclicCheck) {
    if (isFeatureCyclic(feature, featuresMap, undefined, [env])[0])
      return { state: "cyclic", value: null };
  }

  // Guard recursion even when payload generation skips the full cycle check.
  const visiting = new Set<string>();
  const visit = (feature: FeatureInterface): PrerequisiteStateResult => {
    if (visiting.has(feature.id)) return { state: "cyclic", value: null };

    // 1. Current environment toggles take priority
    if (!feature.environmentSettings[env]) {
      return { state: "deterministic", value: null };
    }
    if (!feature.environmentSettings[env].enabled) {
      return { state: "deterministic", value: null };
    }

    // 2. Determine default feature state
    //   - start with "deterministic" / defaultValue
    //   - force "conditional" if there are rules
    let state: PrerequisiteState = "deterministic";
    let value: PrerequisiteValue = feature.defaultValue;
    // cast value to correct format for evaluation
    if (feature.valueType === "boolean") {
      value = feature.defaultValue !== "false";
    } else if (feature.valueType === "number") {
      value = parseFloat(feature.defaultValue);
    } else if (feature.valueType === "json") {
      try {
        value = JSON.parse(feature.defaultValue);
      } catch (e) {
        // ignore
      }
    }

    if (!skipRootConditions || !isTopLevel) {
      // v2: project the flat top-level rules array to this env. Legacy test
      // fixtures still carry v1 `environmentSettings[env].rules`; fall back
      // to that shape when the v2 array is absent. Production readers JIT
      // upgrade at the model boundary so this fallback is test-only.
      const v2RulesForEnv = getRulesForEnvironment(feature.rules, env);
      const legacyRulesForEnv = Array.isArray(feature.rules)
        ? []
        : ((
            feature.environmentSettings[env] as unknown as {
              rules?: FeatureRule[];
            }
          ).rules ?? []);
      const rulesForEnv = v2RulesForEnv.length
        ? v2RulesForEnv
        : legacyRulesForEnv;
      if (rulesForEnv.some((r) => !!r.enabled)) {
        state = "conditional";
        value = undefined;
      }
    }

    // 3. If the feature has prerequisites, traverse all nodes (may override default state)
    //  - if any are "off", the feature is "off"
    //  - if any are "conditional", the feature is "conditional"
    isTopLevel = false;
    const prerequisites = feature.prerequisites || [];
    visiting.add(feature.id);
    for (const prerequisite of prerequisites) {
      const prerequisiteFeature = featuresMap.get(prerequisite.id);
      if (!prerequisiteFeature) {
        // todo: consider returning info about missing feature
        state = "deterministic";
        value = null;
        break;
      }
      const { state: prerequisiteState, value: prerequisiteValue } =
        visit(prerequisiteFeature);
      if (prerequisiteState === "cyclic") {
        return { state: "cyclic", value: null };
      }
      if (prerequisiteState === "deterministic") {
        const evaled = evalDeterministicPrereqValue(
          prerequisiteValue ?? null,
          prerequisite.condition,
        );
        if (evaled === "fail") {
          state = "deterministic";
          value = null;
          break;
        }
      } else if (prerequisiteState === "conditional") {
        // if no "off" prereqs, then any "conditional" prereq state overrides feature's default state (#2)
        state = "conditional";
        value = undefined;
      }
    }
    visiting.delete(feature.id);

    return { state, value };
  };
  return visit(feature);
}

export function evalDeterministicPrereqValue(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  value: any,
  condition: string,
  onError?: (e: unknown) => void,
): "pass" | "fail" {
  const parsedCondition = getParsedPrereqCondition(condition);
  if (!parsedCondition) return "fail";
  const evalObj = { value: value };
  try {
    return evalCondition(evalObj, parsedCondition) ? "pass" : "fail";
  } catch (e) {
    onError?.(e);
    return "fail";
  }
}

/** Maps each feature ID to the set of features that depend on it as a prerequisite. */
export type ReverseDependencyIndex = Map<string, Set<string>>;

export function buildReverseDependencyIndex(
  features: FeatureInterface[],
): ReverseDependencyIndex {
  const index: ReverseDependencyIndex = new Map();

  for (const f of features) {
    for (const p of f.prerequisites || []) {
      let set = index.get(p.id);
      if (!set) {
        set = new Set();
        index.set(p.id, set);
      }
      set.add(f.id);
    }
    for (const rule of f.rules ?? []) {
      if (!rule?.enabled || !rule.prerequisites?.length) continue;
      for (const p of rule.prerequisites) {
        let set = index.get(p.id);
        if (!set) {
          set = new Set();
          index.set(p.id, set);
        }
        set.add(f.id);
      }
    }
  }

  return index;
}

export function getDependentFeatures(
  feature: FeatureInterface,
  features: FeatureInterface[],
  environments: string[],
  reverseDependencyIndex?: ReverseDependencyIndex,
  featuresMap?: Map<string, FeatureInterface>,
): string[] {
  const isDependent = (f: FeatureInterface) => {
    if ((f.prerequisites || []).some((p) => p.id === feature.id)) return true;
    return (
      getMatchingRules(
        f,
        (r) =>
          !!r.enabled &&
          (r.prerequisites || []).some((p) => p.id === feature.id),
        environments,
      ).length > 0
    );
  };

  if (reverseDependencyIndex) {
    const candidates = reverseDependencyIndex.get(feature.id);
    if (!candidates || candidates.size === 0) return [];
    const lookup = featuresMap ?? new Map(features.map((f) => [f.id, f]));
    return [...candidates].filter((id) => {
      const f = lookup.get(id);
      return f && isDependent(f);
    });
  }

  return features.filter(isDependent).map((f) => f.id);
}

export type ExperimentDependencyIndex = Map<
  string,
  ExperimentInterfaceStringDates[]
>;

export function buildExperimentDependencyIndex(
  experiments: ExperimentInterfaceStringDates[],
): ExperimentDependencyIndex {
  const index: ExperimentDependencyIndex = new Map();
  for (const e of experiments) {
    const phase = e.phases.slice(-1)?.[0] ?? null;
    const seen = new Set<string>();
    for (const p of phase?.prerequisites ?? []) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      let arr = index.get(p.id);
      if (!arr) {
        arr = [];
        index.set(p.id, arr);
      }
      arr.push(e);
    }
  }
  return index;
}

export function getDependentExperiments(
  feature: FeatureInterface,
  experiments: ExperimentInterfaceStringDates[],
  experimentDependencyIndex?: ExperimentDependencyIndex,
): ExperimentInterfaceStringDates[] {
  if (experimentDependencyIndex) {
    // Copy so callers can't mutate the array stored in the index; also keeps
    // this path's aliasing contract identical to the `.filter()` scan below.
    return experimentDependencyIndex.get(feature.id)?.slice() ?? [];
  }
  return experiments.filter((e) => {
    const phase = e.phases.slice(-1)?.[0] ?? null;
    return phase?.prerequisites?.some((p) => p.id === feature.id);
  });
}

export function getMalformedPrereqConditionError(
  condition: string,
): string | null {
  return findMalformedConditionOperator(getParsedPrereqCondition(condition));
}

// Simplified version of mergeConditionAndSavedGroups() from: back-end/src/util/features.ts
export function getParsedPrereqCondition(condition: string) {
  if (condition && condition !== "{}") {
    try {
      const cond = JSON.parse(condition);
      if (cond) return cond;
    } catch (e) {
      // ignore condition parse errors here
    }
  }
  return undefined;
}

// approval flows
// Strict/loose review mode for one targeting project. Most-specific-wins; default strict.
export function getTargetingReviewMode(
  rules: TargetingReviewRule[] | undefined,
  projectId: string,
): "strict" | "loose" {
  if (!rules?.length) return "strict";
  const specific = rules.find((r) => r.projects.includes(projectId));
  if (specific) return specific.mode;
  const all = rules.find((r) => r.projects.length === 0);
  return all ? all.mode : "strict";
}

// The projects an all-projects feature can be governed by: only those named in
// a requireReviews rule can add a requirement beyond the primary. Lets us skip
// enumerating every org project just to intersect it back down.
function candidateReviewProjects(requireReviews: RequireReview[]): string[] {
  return projectsWithOwnRule(requireReviews).filter(Boolean);
}

// Projects whose review rules govern a change: primary + strict-mode targeting
// projects (pass current+staged union so de-scoping is governed too).
export function getGoverningReviewProjects(
  primary: string | undefined,
  targetingProjects: string[],
  targetingReviewMode: TargetingReviewRule[] | undefined,
): string[] {
  const strict = targetingProjects.filter(
    (p) => getTargetingReviewMode(targetingReviewMode, p) === "strict",
  );
  return Array.from(new Set([primary ?? "", ...strict]));
}

// Only `project` today; a tag or flag-id selector slots in as another layer.
export type ReviewRuleEntity = {
  project?: string;
};

// `projects` is the selector and `requireReviewOn` the override's own switch.
const INHERITABLE_FIELDS = [
  "environments",
  "resetReviewOnChange",
  "featureRequireEnvironmentReview",
  "featureRequireMetadataReview",
  "blockSelfApproval",
  "autopublishOnApproval",
  "requiredApproverTeams",
] as const;

// Stricter wins, so the outcome never depends on rule order. Autopublish loosens
// the flow, so it takes agreement rather than one vote.
const REVIEW_COMBINERS: RuleCombiners<RequireReview> = {
  requireReviewOn: (vals) => vals.some(Boolean),
  resetReviewOnChange: (vals) => vals.some(Boolean),
  blockSelfApproval: (vals) => vals.some(Boolean),
  // These two gate unless turned off, so an unset value is already strict.
  featureRequireEnvironmentReview: (vals) => vals.some((v) => v !== false),
  featureRequireMetadataReview: (vals) => vals.some((v) => v !== false),
  autopublishOnApproval: (vals) => vals.every(Boolean),
  // No list means every environment, so it swallows narrower ones. Sorted so the
  // fold is canonical rather than merely set-equal.
  environments: (vals) =>
    vals.some((v) => !v?.length)
      ? []
      : [...new Set(vals.flatMap((v) => v ?? []))].sort(),
  // One OR-group: separate lists would demand an approver from each.
  requiredApproverTeams: (vals) =>
    [...new Set(vals.flatMap((v) => v ?? []))].sort(),
};

// Most specific wins, inheriting unset fields from the layers beneath. With one
// rule it returns that rule unchanged. Mirrors getTargetingReviewMode.
export function getReviewSetting(
  requireReviewSettings: RequireReview[],
  entity: ReviewRuleEntity,
): RequireReview | undefined {
  return resolveProjectScopedRule(
    requireReviewSettings,
    entity.project,
    INHERITABLE_FIELDS,
    REVIEW_COMBINERS,
    (rule) => !!rule.requireReviewOn,
  );
}

// `entity` is any project-scoped entity (a feature, or a constant which mirrors
// the feature `project` field) — matched by its single project via
// `getReviewSetting`. Constants reuse this via `constantAutopublishOnApproval`.
export function getFeatureAutopublishOnApproval(
  requireReviews: boolean | RequireReview[] | undefined,
  entity: { project?: string },
): boolean {
  if (!Array.isArray(requireReviews)) return false;
  return !!getReviewSetting(requireReviews, entity)?.autopublishOnApproval;
}

export function checkEnvironmentsMatch(
  environments: string[],
  reviewSetting: RequireReview,
) {
  const gated = reviewSetting.environments ?? [];
  for (const env of gated) {
    if (environments.includes(env)) {
      return true;
    }
  }
  return gated.length === 0;
}
export function featureRequiresReview(
  feature: FeatureInterface,
  changedEnvironments: string[],
  defaultValueChanged: boolean,
  settings?: OrganizationSettings,
) {
  const requiresReviewSettings = settings?.requireReviews;
  //legacy check
  if (
    requiresReviewSettings === undefined ||
    requiresReviewSettings === true ||
    requiresReviewSettings === false
  ) {
    return !!requiresReviewSettings;
  }
  const targetingProjects = feature.targetingAllProjects
    ? candidateReviewProjects(requiresReviewSettings)
    : (feature.targetingProjects ?? []);
  return getGoverningReviewProjects(
    feature.project,
    targetingProjects,
    settings?.targetingReviewMode,
  ).some((project) => {
    const reviewSetting = getReviewSetting(requiresReviewSettings, { project });
    if (!reviewSetting?.requireReviewOn) return false;
    if (defaultValueChanged) return true;
    return checkEnvironmentsMatch(changedEnvironments, reviewSetting);
  });
}

// Constants are a drop-in for feature config and borrow the exact same
// `requireReviews` org settings. The generic `value` affects every environment,
// so a value change is the least-permissive case (always requires review, like
// a feature's defaultValue); per-environment overrides only require review when
// the changed environment is in the matched rule's scope. A pure-metadata edit
// follows the rule's `featureRequireMetadataReview` toggle.
export function constantRequiresReview(
  constant: { project?: string },
  {
    valueChanged,
    changedEnvironments,
    metadataOnly,
  }: {
    valueChanged: boolean;
    changedEnvironments: string[];
    metadataOnly: boolean;
  },
  settings?: OrganizationSettings,
): boolean {
  const requiresReviewSettings = settings?.requireReviews;
  if (
    requiresReviewSettings === undefined ||
    requiresReviewSettings === true ||
    requiresReviewSettings === false
  ) {
    return !!requiresReviewSettings;
  }
  const reviewSetting = getReviewSetting(requiresReviewSettings, constant);
  if (!reviewSetting || !reviewSetting.requireReviewOn) {
    return false;
  }
  // value affects all environments → always requires review
  if (valueChanged) {
    return true;
  }
  // an in-scope environment override changed
  if (
    changedEnvironments.length > 0 &&
    checkEnvironmentsMatch(changedEnvironments, reviewSetting)
  ) {
    return true;
  }
  // only metadata changed → governed by the metadata-review toggle
  if (metadataOnly) {
    return reviewSetting.featureRequireMetadataReview ?? true;
  }
  return false;
}

export type ReviewScope = { project: string | null; environments: string[] };

// What a team gates, resolved not raw: an override inherits or replaces teams.
export function reviewScopesRequiringTeam(
  teamId: string,
  settings?: OrganizationSettings,
): ReviewScope[] {
  const requireReviews = settings?.requireReviews;
  if (!Array.isArray(requireReviews)) return [];

  const demandingRule = (entity: ReviewRuleEntity) => {
    const rule = getReviewSetting(requireReviews, entity);
    return rule?.requireReviewOn && rule.requiredApproverTeams?.includes(teamId)
      ? rule
      : undefined;
  };

  const scopes: ReviewScope[] = [];
  const base = demandingRule({});
  if (base) {
    scopes.push({ project: null, environments: base.environments ?? [] });
  }
  const overridden = projectsWithOwnRule(requireReviews);
  for (const project of overridden) {
    const rule = demandingRule({ project });
    if (rule) {
      scopes.push({ project, environments: rule.environments ?? [] });
    }
  }
  return scopes;
}

// Config form — carries the flavor scope.
export function getConfigReviewRequirement(
  config: { project?: string },
  change: {
    valueChanged: boolean;
    changedEnvironments: string[];
    metadataOnly: boolean;
  },
  flavorEnvironments: string[] | null,
  settings?: OrganizationSettings,
): ReviewRequirement {
  if (!configRequiresReview(config, change, flavorEnvironments, settings)) {
    return { required: false, rules: [] };
  }
  const requireReviews = settings?.requireReviews;
  if (!Array.isArray(requireReviews)) return { required: true, rules: [] };
  const rule = getReviewSetting(requireReviews, config);
  return { required: true, rules: rule ? [rule] : [] };
}

export function getConstantReviewRequirement(
  constant: { project?: string },
  change: {
    valueChanged: boolean;
    changedEnvironments: string[];
    metadataOnly: boolean;
  },
  settings?: OrganizationSettings,
): ReviewRequirement {
  if (!constantRequiresReview(constant, change, settings)) {
    return { required: false, rules: [] };
  }
  const requireReviews = settings?.requireReviews;
  if (!Array.isArray(requireReviews)) return { required: true, rules: [] };
  const rule = getReviewSetting(requireReviews, constant);
  return { required: true, rules: rule ? [rule] : [] };
}

// Constant analogue of `resetReviewOnChange` + `getFeatureAutopublishOnApproval`
// — constants borrow the feature `requireReviews` model rather than the
// saved-group `approvalFlows` config, so they need their own accessors keyed off
// the matched review rule's project scope.

// Whether an approved constant revision should reset to pending-review when its
// proposed changes are subsequently modified. A `value` change affects every
// environment (always in scope); a per-environment override only counts when the
// changed environment is within the matched rule's scope.
export function constantResetReviewOnChange(
  constant: { project?: string },
  {
    valueChanged,
    changedEnvironments,
  }: { valueChanged: boolean; changedEnvironments: string[] },
  settings?: OrganizationSettings,
): boolean {
  const requiresReviewSettings = settings?.requireReviews;
  if (
    requiresReviewSettings === undefined ||
    typeof requiresReviewSettings === "boolean"
  ) {
    return false;
  }
  const reviewSetting = getReviewSetting(requiresReviewSettings, constant);
  if (
    !reviewSetting ||
    !reviewSetting.requireReviewOn ||
    !reviewSetting.resetReviewOnChange
  ) {
    return false;
  }
  if (valueChanged) {
    return true;
  }
  return (
    changedEnvironments.length > 0 &&
    checkEnvironmentsMatch(changedEnvironments, reviewSetting)
  );
}

// Configs borrow the same `requireReviews` model as features/constants, with one
// wrinkle: an env/project override "flavor" applies only to its scoped
// environments, so a flavor's value change should require review only when one of
// those environments is in the matched rule's scope — not unconditionally the way
// a base config's value change (which applies to every environment, like a
// feature's defaultValue) does. `flavorEnvironments` is the flavor's environment
// scope (`scopedConfig.environments`) or null for a base config; an empty array is
// a catch-all flavor and is treated as all-environments. These re-express a
// flavor's value change as an environment change and defer to the constant
// helpers (the single source of truth for the rule matching).
function toEnvScopedChange(
  change: {
    valueChanged: boolean;
    changedEnvironments: string[];
    metadataOnly: boolean;
  },
  flavorEnvironments: string[] | null,
): {
  valueChanged: boolean;
  changedEnvironments: string[];
  metadataOnly: boolean;
} {
  if (
    flavorEnvironments !== null &&
    change.valueChanged &&
    flavorEnvironments.length > 0
  ) {
    return {
      valueChanged: false,
      changedEnvironments: flavorEnvironments,
      metadataOnly: change.metadataOnly,
    };
  }
  return change;
}

export function configRequiresReview(
  config: { project?: string },
  change: {
    valueChanged: boolean;
    changedEnvironments: string[];
    metadataOnly: boolean;
  },
  flavorEnvironments: string[] | null,
  settings?: OrganizationSettings,
): boolean {
  return constantRequiresReview(
    config,
    toEnvScopedChange(change, flavorEnvironments),
    settings,
  );
}

export function configResetReviewOnChange(
  config: { project?: string },
  change: { valueChanged: boolean; changedEnvironments: string[] },
  flavorEnvironments: string[] | null,
  settings?: OrganizationSettings,
): boolean {
  const scoped = toEnvScopedChange(
    { ...change, metadataOnly: false },
    flavorEnvironments,
  );
  return constantResetReviewOnChange(
    config,
    {
      valueChanged: scoped.valueChanged,
      changedEnvironments: scoped.changedEnvironments,
    },
    settings,
  );
}

// Whether auto-publish-on-approval may be armed for a constant, per the matched
// review rule. Constants share the feature `requireReviews` model, so this is a
// thin wrapper over `getFeatureAutopublishOnApproval` (single source of truth).
export function constantAutopublishOnApproval(
  constant: { project?: string },
  settings?: OrganizationSettings,
): boolean {
  return getFeatureAutopublishOnApproval(settings?.requireReviews, constant);
}

// Whether self-approval is blocked for a constant per its matched `requireReviews`
// rule. Prefer the shared `isUserBlockedFromApproving`, which routes constants
// here automatically; this is its constant-specific implementation.
export function constantBlockSelfApproval(
  constant: { project?: string },
  settings?: OrganizationSettings,
): boolean {
  const requireReviews = settings?.requireReviews;
  if (!Array.isArray(requireReviews)) return false;
  return !!getReviewSetting(requireReviews, constant)?.blockSelfApproval;
}

// Returns which environments a revision affects relative to its base revision.
// Per-env changes (rules, environmentsEnabled) return specific env IDs.
// Global changes (prerequisites, archived, holdout, defaultValue, metadata) return "all".
// Used for both UI display and approval-gate determination.
// Strip UI-only metadata fields from a rule before diffing for review/affected-env
// purposes. These fields never affect SDK behaviour so they must not trigger a
// review requirement or show as "changed" environments.
function normalizeRuleForDiff(
  rule: FeatureRule,
): Omit<FeatureRule, "scheduleType"> {
  const { scheduleType: _scheduleType, ...rest } = rule as FeatureRule & {
    scheduleType?: unknown;
  };
  return rest as Omit<FeatureRule, "scheduleType">;
}

// The publish footprint for a live ramp-schedule action: the environments the
// schedule touches, with "all" resolved to every environment rather than an
// empty list (which would satisfy the environment check vacuously).
export function rampSchedulePublishEnvironments(
  schedule: Parameters<typeof getEnvsFromRampSchedule>[0],
  allEnvironments: string[],
): string[] {
  const envs = getEnvsFromRampSchedule(schedule);
  return envs === "all" ? allEnvironments : envs;
}

/**
 * Every rule id one ramp target can reach: its own, plus every `ruleId` its patches
 * name. The executor resolves what it writes from `patch.ruleId` and ignores the
 * target's, so anything deciding authority has to consider both.
 */
export function rampTargetRuleIds(
  schedule: Pick<
    RampScheduleInterface,
    "startActions" | "steps" | "endActions"
  >,
  target: { id: string; ruleId?: string | null },
): string[] {
  const ids = new Set<string>();
  if (target.ruleId) ids.add(target.ruleId);
  for (const patch of rampPatchesForTarget(schedule, target.id)) {
    if (patch.ruleId) ids.add(patch.ruleId);
  }
  return [...ids];
}

/**
 * The environments ONE ramp target is acted on in, given what its rules serve.
 *
 * Per-target on purpose: the union across targets would demand authority in
 * combinations the schedule never acts on, so callers do their own grouping
 * (the gate by feature, the control over the one feature it renders).
 */
export function rampTargetFootprint({
  schedule,
  target,
  currentRuleEnvs,
  allEnvironments,
}: {
  schedule: Pick<
    RampScheduleInterface,
    "startActions" | "steps" | "endActions"
  >;
  target: { id: string; ruleId?: string | null };
  /** What the target's rules serve now — `"all"` widens. */
  currentRuleEnvs: string[] | "all";
  allEnvironments: string[];
}): string[] {
  const envs = getEnvsForRampTarget(schedule, target.id, currentRuleEnvs);
  return envs === "all" ? [...allEnvironments] : envs;
}

/**
 * The footprint a live ramp CONTROL action answers for — the client's mirror of
 * `assertCanControlRampSchedule`.
 *
 * Per target, unioned, with each target measured against what its rule
 * currently serves. Not `rampSchedulePublishEnvironments`: that widens every
 * unscoped patch to "all", disabling controls for publishers scoped to the
 * only environments the ramp touches.
 *
 * A target whose rule the caller cannot resolve contributes "all" — fail-closed,
 * since the gate checks every target and the client may only hold one.
 */
export function rampControlFootprint({
  schedule,
  allEnvironments,
  ruleEnvsForTarget,
}: {
  schedule: Pick<
    RampScheduleInterface,
    "startActions" | "steps" | "endActions" | "targets"
  >;
  allEnvironments: string[];
  /** What the target's rule serves now, or undefined when it can't be resolved. */
  ruleEnvsForTarget: (target: {
    id: string;
    ruleId?: string | null;
    environment?: string | null;
    // So a caller holding one feature can widen for a target on another.
    entityId?: string;
  }) => string[] | "all" | undefined;
}): string[] {
  const targets = schedule.targets ?? [];
  if (!targets.length) {
    const envs = getEnvsFromRampSchedule(schedule);
    return envs === "all" ? [...allEnvironments] : envs;
  }

  const out = new Set<string>();
  for (const target of targets) {
    const current = ruleEnvsForTarget(target);
    if (current === undefined) return [...allEnvironments];
    for (const e of rampTargetFootprint({
      schedule,
      target,
      currentRuleEnvs: current,
      allEnvironments,
    })) {
      out.add(e);
    }
  }
  return [...out];
}

/**
 * Whether the schedule is acting on live traffic right now. Everything else —
 * not started yet, or already finished — is inert, which is what separates a
 * live ramp control from housekeeping.
 */
export function isRampScheduleServing(
  schedule: Pick<RampScheduleInterface, "status">,
): boolean {
  return schedule.status === "running" || schedule.status === "paused";
}

/**
 * Active rule targets with no start action to roll back to. Full rollback and
 * restart apply `startActions` to return the rule to its pre-ramp state, so an
 * unanchored target silently keeps whatever step it was on. Targets without a
 * `ruleId` are inert to the engine and need no anchor.
 */
export function unanchoredRampTargets(
  schedule: Pick<RampScheduleInterface, "targets" | "startActions">,
): RampTarget[] {
  const anchored = new Set(
    (schedule.startActions ?? []).map((a) => a.targetId),
  );
  return schedule.targets.filter(
    (t) => t.status === "active" && !!t.ruleId && !anchored.has(t.id),
  );
}

/**
 * Every patch a schedule aims at one target. Exported for the control gate,
 * which needs the patches' own `ruleId`s (see `rampTargetRuleIds`).
 */
export function rampPatchesForTarget(
  schedule: Pick<
    RampScheduleInterface,
    "startActions" | "steps" | "endActions"
  >,
  targetId: string,
) {
  return [
    ...(schedule.startActions ?? []),
    ...schedule.steps.flatMap((s) => s.actions),
    ...(schedule.endActions ?? []),
  ]
    .filter((a) => a.targetId === targetId)
    .map((a) => a.patch);
}

export function getEnvsForRampTarget(
  schedule: Pick<
    RampScheduleInterface,
    "startActions" | "steps" | "endActions"
  >,
  targetId: string,
  // The environments the target rule CURRENTLY serves. A patch's `environments`
  // REPLACES the rule's (`applyPatchToRule`), so narrowing a rule from
  // production to dev is a production change — the footprint unions patch envs
  // with current envs, the same rule `getDraftAffectedEnvironments` applies to
  // revision-embedded ramps.
  currentRuleEnvs?: string[] | "all",
): string[] | "all" {
  if (currentRuleEnvs === "all") return "all";
  const envs = new Set<string>();
  const patches = rampPatchesForTarget(schedule, targetId);
  for (const patch of patches) {
    if (patch.allEnvironments) return "all";
    const scoped = patch.environments ?? [];
    // A patch without environments retains the rule's current scope.
    for (const env of scoped) envs.add(env);
  }
  // Union the rule's own envs before the empty check below, so a target no
  // patch names keeps its known envs rather than widening.
  for (const env of currentRuleEnvs ?? []) envs.add(env);
  // Nothing known from either source. A target no patch names is still acted on
  // (start actions enable every active target), and an empty footprint SKIPS
  // the environment check rather than narrowing it — so widen.
  if (!envs.size) return "all";
  return Array.from(envs);
}

// The environments a ramp schedule's patches reach, or "all".
//
// A patch naming neither `environments` nor `allEnvironments` inherits the
// rule's scope at apply time, which can't be resolved here — so unscoped
// patches widen to "all". Returning [] would hand the permission layer an
// empty footprint, which SKIPS the environment check (NO_ENVIRONMENT_BINDING).
export function getEnvsFromRampSchedule(
  schedule: Pick<
    RampScheduleInterface,
    "startActions" | "steps" | "endActions"
  >,
): string[] | "all" {
  const envs = new Set<string>();
  const allPatches = [
    ...(schedule.startActions ?? []).map((a) => a.patch),
    ...schedule.steps.flatMap((s) => s.actions.map((a) => a.patch)),
    ...(schedule.endActions ?? []).map((a) => a.patch),
  ];
  for (const patch of allPatches) {
    if (patch.allEnvironments) return "all";
    const scoped = patch.environments ?? [];
    if (!scoped.length) return "all";
    for (const env of scoped) {
      envs.add(env);
    }
  }
  // A schedule with zero patches (armed with only a start date) skips the loop
  // but still fires and enables every attached target — widen, don't return [].
  if (!envs.size) return "all";
  return [...envs];
}

/** Whether this draft flips `archived` in either direction. */
export function revisionFlipsArchived(
  revision: RevisionFields,
  base: RevisionFields,
): boolean {
  return revision.archived !== undefined && revision.archived !== base.archived;
}

// The environments an `archived` flip actually touches: the ones the flag
// serves in. Archiving a flag that is live nowhere removes nothing from any
// payload, so it isn't treated as affecting every environment the way other
// global changes are.
export function archiveAffectedEnvironments(
  revision: RevisionFields,
  base: RevisionFields,
  allEnvironments: string[],
): string[] {
  return allEnvironments.filter(
    (env) =>
      (base.environmentsEnabled?.[env] ?? false) ||
      (revision.environmentsEnabled?.[env] ?? false),
  );
}

export function getDraftAffectedEnvironments(
  revision: RevisionFields,
  baseRevision: RevisionFields,
  allEnvironments: string[],
  liveRampScheduleEnvs?: Map<string, string[] | "all">,
): string[] | "all" {
  // A global change other than `archived` reaches every environment.
  if (revisionHasGlobalChange(revision, baseRevision, { ignoreArchived: true }))
    return "all";
  return getDraftEnvironmentScopedChanges(
    revision,
    baseRevision,
    allEnvironments,
    liveRampScheduleEnvs,
  );
}

// The environments reached by the draft's environment-scoped changes alone
// (archive flip, per-environment rules, kill switches, ramp actions), ignoring
// the global fields other than `archived`. A metadata edit makes
// `getDraftAffectedEnvironments` answer "all" without looking at these, so
// review gating asks for them separately.
function getDraftEnvironmentScopedChanges(
  revision: RevisionFields,
  baseRevision: RevisionFields,
  allEnvironments: string[],
  liveRampScheduleEnvs?: Map<string, string[] | "all">,
): string[] | "all" {
  // An `archived` flip only reaches the environments the flag serves in, so it
  // seeds the set rather than short-circuiting to "all".
  const envs = new Set<string>(
    revisionFlipsArchived(revision, baseRevision)
      ? archiveAffectedEnvironments(revision, baseRevision, allEnvironments)
      : [],
  );

  // Per-environment changes. v2 `rules` is a flat array, so derive the per-env
  // projection via `getRulesForEnvironment`. This preserves the env-granular
  // "affected envs" semantic used by the review-gating UI: a rule with
  // `allEnvironments: true` counts as touching every allowed env; a v2 rule
  // with `environments: ["prod"]` counts only as touching prod.
  const revRulesAll = naiveFlattenV1Rules(revision.rules);
  const baseRulesAll = naiveFlattenV1Rules(baseRevision.rules);
  for (const env of allEnvironments) {
    const revRules = getRulesForEnvironment(revRulesAll, env).map(
      normalizeRuleForDiff,
    );
    const baseRules = getRulesForEnvironment(baseRulesAll, env).map(
      normalizeRuleForDiff,
    );
    if (!isEqual(revRules, baseRules)) {
      envs.add(env);
    }
    // Base revisions that predate an environment have no key for it at all;
    // treat missing as false so a freshly-snapshotted `false` on the draft side
    // doesn't register as a kill-switch change.
    const effectiveBaseEnvVal =
      baseRevision.environmentsEnabled?.[env] ?? false;
    if (
      revision.environmentsEnabled?.[env] !== undefined &&
      revision.environmentsEnabled[env] !== effectiveBaseEnvVal
    ) {
      envs.add(env);
    }
  }
  // rampActions target a specific rule by ruleId; the environments that rule
  // is active in are affected by the ramp. Step patches can also widen the
  // scope if they explicitly set `environments` or `allEnvironments`.
  if ((revision.rampActions ?? []).length > 0) {
    for (const action of revision.rampActions!) {
      // Look up the rule in the draft rules first, then the base rules (e.g.
      // for a detach where the rule may already have been removed from draft).
      const rule =
        revRulesAll.find(
          (r) => stemRuleId(r.id ?? "") === stemRuleId(action.ruleId),
        ) ??
        baseRulesAll.find(
          (r) => stemRuleId(r.id ?? "") === stemRuleId(action.ruleId),
        );
      if (rule?.allEnvironments) return "all";
      for (const env of rule?.environments ?? []) {
        if (allEnvironments.includes(env)) envs.add(env);
      }
      if (action.mode !== "detach") {
        // For update actions, also include environments from the CURRENT live
        // schedule so that removing an env from the new steps is still detected.
        if (action.mode === "update" && liveRampScheduleEnvs) {
          const liveEnvs = liveRampScheduleEnvs.get(action.rampScheduleId);
          if (liveEnvs === "all") return "all";
          for (const env of liveEnvs ?? []) {
            if (allEnvironments.includes(env)) envs.add(env);
          }
        }
        const allPatches = [
          ...(action.startActions ?? []).map((a) => a.patch),
          ...action.steps.flatMap((s) => s.actions.map((a) => a.patch)),
          ...(action.endActions ?? []).map((a) => a.patch),
        ];
        for (const patch of allPatches) {
          if (patch.allEnvironments) return "all";
          for (const env of patch.environments ?? []) {
            if (allEnvironments.includes(env)) envs.add(env);
          }
        }
      }
    }
  }

  // Collapse to "all" when every environment is affected
  if (allEnvironments.length > 0 && envs.size === allEnvironments.length) {
    return "all";
  }
  return [...envs];
}

/** Draft experiments whose rules would go live when this revision is published. */
export function getNewDraftExperimentsToPublish({
  environments,
  feature,
  revision,
  experimentsMap,
}: {
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
  environments: Environment[];
  experimentsMap: Map<string, ExperimentInterfaceStringDates>;
}): ExperimentInterfaceStringDates[] {
  const environmentIds = environments.map((e) => e.id);

  const liveExperimentIds = new Set(
    getMatchingRules(
      feature,
      (rule) => rule.type === "experiment-ref",
      environmentIds,
    ).map((result) => (result.rule as ExperimentRefRule).experimentId),
  );

  function isExp(
    exp: ExperimentInterfaceStringDates | undefined,
  ): exp is ExperimentInterfaceStringDates {
    return !!exp;
  }

  const draftExperiments = getMatchingRules(
    feature,
    (rule) => {
      if (rule.enabled === false) return false;
      if (rule.type !== "experiment-ref") return false;

      const exp = experimentsMap.get(rule.experimentId);
      if (!exp) return false;

      if (liveExperimentIds.has(rule.experimentId)) return false;
      if (exp.status !== "draft") return false;
      if (exp.archived) return false;
      if (exp.hasVisualChangesets) return false;

      return true;
    },
    environmentIds,
    revision,
  )
    .map((result) =>
      experimentsMap.get((result.rule as ExperimentRefRule).experimentId),
    )
    .filter(isExp);

  return [...new Set(draftExperiments)];
}

// Only the field per-rule policy hangs off, so both rule families fit.
export type PolicyRule = { requiredApproverTeams?: string[] };

// `required` can be true with no rules: the legacy boolean setting has none.
export type ReviewRequirement = {
  required: boolean;
  rules: PolicyRule[];
  // Feature Flags only: strict-mode targeting projects whose OWN review rule
  // fired. Each must be signed off by one of its own reviewers, not only the
  // primary project's.
  approverProjects?: string[];
  // Feature Flags only: every governing project whose rule fired, with that
  // rule, so a rule's required teams are judged against approvals that count
  // for the project that imposed it.
  governing?: { project: string; rule: PolicyRule }[];
};

// Primary + strict targeting over current+staged, so adds and removes are both
// governed. All-projects uses the rule-named ones.
export function governingReviewProjectsForFeature({
  feature,
  revision,
  settings,
}: {
  feature: Pick<
    FeatureInterface,
    "project" | "targetingAllProjects" | "targetingProjects"
  >;
  revision: Pick<FeatureRevisionInterface, "metadata">;
  settings?: OrganizationSettings;
}): string[] {
  const requireReviews = Array.isArray(settings?.requireReviews)
    ? settings.requireReviews
    : [];
  const usesAllProjects =
    !!feature.targetingAllProjects || !!revision.metadata?.targetingAllProjects;
  const stagedTargeting =
    revision.metadata?.targetingProjects ?? feature.targetingProjects ?? [];
  const targetingUnion = usesAllProjects
    ? candidateReviewProjects(requireReviews)
    : Array.from(
        new Set([...(feature.targetingProjects ?? []), ...stagedTargeting]),
      );
  return getGoverningReviewProjects(
    feature.project,
    targetingUnion,
    settings?.targetingReviewMode,
  );
}

// Every project whose reviewers might be eligible to review this flag's
// drafts: the primary plus strict-mode targeting projects with a review rule
// of their own. With a revision, current and staged targeting both count.
// Without one (coarse gates that run before the revision is loaded) any such
// project might be staged, so all of them qualify; the precise, per-draft
// answer is `getRevisionReviewRequirement(...).approverProjects`.
export function featureReviewCandidateProjects(
  feature: Pick<
    FeatureInterface,
    "project" | "targetingAllProjects" | "targetingProjects"
  >,
  settings?: OrganizationSettings,
  revision?: Pick<FeatureRevisionInterface, "metadata">,
): string[] {
  const primary = feature.project ?? "";
  const requireReviews = settings?.requireReviews;
  if (!Array.isArray(requireReviews)) return [primary];
  const ownRule = projectsWithOwnRule(requireReviews).filter(
    (project) =>
      project &&
      project !== primary &&
      !!getReviewSetting(requireReviews, { project })?.requireReviewOn,
  );
  const targeting = revision
    ? governingReviewProjectsForFeature({ feature, revision, settings }).filter(
        (project) => ownRule.includes(project),
      )
    : ownRule.filter(
        (project) =>
          getTargetingReviewMode(settings?.targetingReviewMode, project) ===
          "strict",
      );
  return [primary, ...targeting];
}

export function getRevisionReviewRequirement({
  feature,
  baseRevision,
  revision,
  orgEnvironments,
  settings,
  requireApprovalsLicensed = true,
  liveRampScheduleEnvs,
}: {
  feature: FeatureInterface;
  baseRevision: FeatureRevisionInterface;
  revision: FeatureRevisionInterface;
  orgEnvironments: Environment[];
  settings?: OrganizationSettings;
  requireApprovalsLicensed?: boolean;
  liveRampScheduleEnvs?: Map<string, string[] | "all">;
}): ReviewRequirement {
  // Filtered here, not by the caller: several paths once judged review against
  // environments the feature cannot serve.
  const allEnvironments = filterEnvironmentsByFeature(
    orgEnvironments,
    feature,
  ).map((e) => e.id);
  const none: ReviewRequirement = {
    required: false,
    rules: [],
    approverProjects: [],
  };
  if (!requireApprovalsLicensed) return none;
  const requireReviews = settings?.requireReviews;
  if (!Array.isArray(requireReviews)) {
    return requireReviews
      ? { required: true, rules: [], approverProjects: [] }
      : none;
  }

  const reviewSettings = governingReviewProjectsForFeature({
    feature,
    revision,
    settings,
  })
    .map((project) => ({
      project,
      setting: getReviewSetting(requireReviews, { project }),
    }))
    .filter(
      (entry): entry is { project: string; setting: RequireReview } =>
        !!entry.setting?.requireReviewOn,
    );
  if (!reviewSettings.length) return none;

  const affected = getDraftAffectedEnvironments(
    revision,
    baseRevision,
    allEnvironments,
    liveRampScheduleEnvs,
  );

  // Classify the change once; it's independent of which review rule is evaluated.
  const metadataOnlyGlobal =
    affected === "all"
      ? revisionHasMetadataOnlyGlobalChange(revision, baseRevision)
      : false;
  // A metadata edit makes `affected` "all" on its own, hiding any rule, kill
  // switch, or ramp changes in the same draft. Those still gate on their own
  // terms even when metadata is exempt, so recover them here.
  const scoped = metadataOnlyGlobal
    ? getDraftEnvironmentScopedChanges(
        revision,
        baseRevision,
        allEnvironments,
        liveRampScheduleEnvs,
      )
    : affected;
  // Archiving pulls the flag out of every environment it serves in at once, so
  // it gates like a rule change rather than a kill switch — it is not subject to
  // `featureRequireEnvironmentReview`. A flag serving nowhere yields no
  // environments here and so needs no approval.
  const archiveEnvs = revisionFlipsArchived(revision, baseRevision)
    ? archiveAffectedEnvironments(revision, baseRevision, allEnvironments)
    : [];
  let envsWithRuleChanges: string[] = [];
  let envKillSwitchChanges: string[] = [];
  if (scoped !== "all") {
    // Env-specific changes split into rules/values vs kill switches.
    // Rules/values always require approval; kill switches only when
    // `featureRequireEnvironmentReview` is true (default when unset).
    // Project rules per-env to account for `allEnvironments`/`environments` scopes.
    const revRulesAll = naiveFlattenV1Rules(revision.rules);
    const baseRulesAll = naiveFlattenV1Rules(baseRevision.rules);
    envsWithRuleChanges = scoped.filter((env) => {
      const revRules = getRulesForEnvironment(revRulesAll, env).map(
        normalizeRuleForDiff,
      );
      const baseRules = getRulesForEnvironment(baseRulesAll, env).map(
        normalizeRuleForDiff,
      );
      return !isEqual(revRules, baseRules);
    });
    envKillSwitchChanges = scoped.filter(
      (env) =>
        revision.environmentsEnabled?.[env] !== undefined &&
        revision.environmentsEnabled[env] !==
          (baseRevision.environmentsEnabled?.[env] ?? false),
    );
  }

  const needsReviewForSetting = (reviewSetting: RequireReview): boolean => {
    // Global changes other than metadata (prerequisites, archived, holdout,
    // defaultValue) always require review.
    if (affected === "all" && !metadataOnlyGlobal) return true;
    // The metadata part respects the featureRequireMetadataReview gate...
    if (
      metadataOnlyGlobal &&
      reviewSetting.featureRequireMetadataReview !== false
    )
      return true;
    // ...and whatever else rides in the same draft is judged as if the
    // metadata edit were not there.
    if (scoped === "all") return true;
    if (scoped.length === 0) return false;

    const gatedEnvs = reviewSetting.environments ?? [];

    if (archiveEnvs.length > 0) {
      if (gatedEnvs.length === 0) return true;
      if (archiveEnvs.some((env) => gatedEnvs.includes(env))) return true;
    }

    // Rules/values always gate
    if (envsWithRuleChanges.length > 0) {
      if (gatedEnvs.length === 0) return true;
      if (envsWithRuleChanges.some((env) => gatedEnvs.includes(env)))
        return true;
    }

    // Kill switch changes only gate when featureRequireEnvironmentReview is enabled
    const killSwitchGated = killSwitchReviewScope(reviewSetting);
    if (
      killSwitchGated !== "none" &&
      envKillSwitchChanges.some(
        (env) => killSwitchGated === "all" || killSwitchGated.has(env),
      )
    )
      return true;

    // Ramp actions (create/update/detach) change how the feature is rolled out
    // across environments. They are treated like rule changes and always require
    // approval when any of the targeted environments are gated.
    if ((revision.rampActions ?? []).length > 0) {
      const rampEnvs = scoped.filter(
        (env) =>
          !envsWithRuleChanges.includes(env) &&
          !envKillSwitchChanges.includes(env),
      );
      if (rampEnvs.length > 0) {
        if (gatedEnvs.length === 0) return true;
        if (rampEnvs.some((env) => gatedEnvs.includes(env))) return true;
      }
    }

    return false;
  };

  const triggering = reviewSettings.filter((entry) =>
    needsReviewForSetting(entry.setting),
  );
  // By content: merged rules are distinct objects, so identity would not dedupe.
  const seen = new Set<string>();
  const rules = triggering
    .map((entry) => entry.setting)
    .filter((r) => {
      const key = JSON.stringify(r);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  // Inherited org-wide rules give a targeting project no say of its own.
  const ownRule = new Set(projectsWithOwnRule(requireReviews));
  const primary = feature.project ?? "";
  const approverProjects = triggering
    .map((entry) => entry.project)
    .filter((project) => project !== primary && ownRule.has(project));
  return {
    required: rules.length > 0,
    rules,
    approverProjects,
    governing: triggering.map((entry) => ({
      project: entry.project,
      rule: entry.setting,
    })),
  };
}

// Whether review is required anywhere in the org: the legacy boolean, or any
// rule with its own switch on. Used to decide when writes that would skip the
// revision review flow altogether must be reserved for approval-bypass callers.
export function orgRequiresAnyReview(
  settings: Pick<OrganizationSettings, "requireReviews"> | undefined,
  requireApprovalsLicensed = true,
): boolean {
  if (!requireApprovalsLicensed) return false;
  const requireReviews = settings?.requireReviews;
  return Array.isArray(requireReviews)
    ? requireReviews.some((rule) => !!rule.requireReviewOn)
    : !!requireReviews;
}

// Boolean form, for callers that only ask whether review is needed.
// The environments where turning a flag on or off needs review under this
// setting: none when it doesn't gate kill switches, all when it names none.
export function killSwitchReviewScope(
  reviewSetting: RequireReview | null | undefined,
): Set<string> | "all" | "none" {
  if (!reviewSetting?.requireReviewOn) return "none";
  if (reviewSetting.featureRequireEnvironmentReview === false) return "none";
  const environments = reviewSetting.environments ?? [];
  return environments.length === 0 ? "all" : new Set(environments);
}

export function checkIfRevisionNeedsReview(
  args: Parameters<typeof getRevisionReviewRequirement>[0],
): boolean {
  return getRevisionReviewRequirement(args).required;
}

// Entity pairing a single governance `project` with a secondary targeting scope.
export type TargetingScopedEntity = {
  project?: string;
  targetingAllProjects?: boolean;
  targetingProjects?: string[];
};

// Project ids an entity targets (primary + targeting, deduped); null = all projects.
export function getTargetingProjectIds(
  entity: TargetingScopedEntity,
): string[] | null {
  if (entity.targetingAllProjects) return null;
  return Array.from(
    new Set([entity.project ?? "", ...(entity.targetingProjects ?? [])]),
  );
}

// Staged targeting fields from `FeatureRevisionInterface.metadata`;
// undefined = unchanged.
export type StagedTargetingScope = {
  project?: string;
  targetingAllProjects?: boolean;
  targetingProjects?: string[];
};

// Attribute scope = primary + targetingProjects, unioned across live and
// staged state while a draft is open. null = unscoped: the entity targets
// all projects (live or staged), or its primary project is empty.
export function getAttributeScopeProjectIds(
  entity: TargetingScopedEntity,
  staged?: StagedTargetingScope,
): string[] | null {
  if (entity.targetingAllProjects || staged?.targetingAllProjects) return null;
  const primaries = [
    entity.project ?? "",
    staged?.project ?? entity.project ?? "",
  ];
  if (primaries.some((p) => !p)) return null;
  return Array.from(
    new Set([
      ...primaries,
      ...(entity.targetingProjects ?? []),
      ...(staged?.targetingProjects ?? []),
    ]),
  ).filter(Boolean);
}

// A feature's attribute scope including every active draft's staged targeting.
// null short-circuits (any unscoped state = unscoped feature).
export function getFeatureAttributeScopeWithDrafts(
  feature: TargetingScopedEntity,
  stagedDrafts: Array<StagedTargetingScope | undefined>,
): string[] | null {
  let scope = getAttributeScopeProjectIds(feature);
  for (const staged of stagedDrafts) {
    if (scope === null) break;
    if (!staged) continue;
    const stagedScope = getAttributeScopeProjectIds(feature, staged);
    if (stagedScope === null) return null;
    scope = Array.from(new Set([...scope, ...stagedScope]));
  }
  return scope;
}

// Experiment scope: its project plus every linked feature's scope (targeting
// evaluates wherever a linked feature is served); null = unscoped. The
// persisted `attributeScopeAllProjects` picker preference never loosens this.
export function getExperimentAttributeScopeProjectIds(
  experiment: { project?: string },
  linkedFeatureScopes: Array<string[] | null>,
): string[] | null {
  if (!experiment.project) return null;
  const ids = new Set<string>([experiment.project]);
  for (const scope of linkedFeatureScopes) {
    if (scope === null) return null;
    scope.forEach((id) => ids.add(id));
  }
  return Array.from(ids);
}

// `enforcement` mirrors the back-end check (null when any linked feature is
// unscoped); `dropdown` is the stricter picker default where unscoped linked
// features contribute nothing.
export function getExperimentAttributeScopes(
  project: string | undefined,
  linkedFeatureScopes: Array<string[] | null>,
): { enforcement: string[] | null; dropdown: string[] | null } {
  return {
    enforcement: getExperimentAttributeScopeProjectIds(
      { project },
      linkedFeatureScopes,
    ),
    dropdown: getExperimentAttributeScopeProjectIds(
      { project },
      linkedFeatureScopes.filter((s) => s !== null),
    ),
  };
}

export function entityTargetsProject(
  entity: TargetingScopedEntity,
  projectId: string,
): boolean {
  if (entity.targetingAllProjects) return true;
  if ((entity.project ?? "") === projectId) return true;
  return (entity.targetingProjects ?? []).includes(projectId);
}

// Concrete project ids an entity delivers to, resolving "all projects" against
// the org's full project list. Used where a discrete id set is required.
export function resolveTargetingProjectIds(
  entity: TargetingScopedEntity,
  allProjectIds: string[],
): string[] {
  const ids = getTargetingProjectIds(entity);
  if (ids === null) return allProjectIds;
  return ids.filter((id) => !!id);
}

// Write-time normalization: drop blanks/dupes/the primary from the list; clear it when targeting all projects.
export function normalizeTargetingProjects(entity: TargetingScopedEntity): {
  targetingAllProjects: boolean;
  targetingProjects: string[];
} {
  if (entity.targetingAllProjects) {
    return { targetingAllProjects: true, targetingProjects: [] };
  }
  const primary = entity.project ?? "";
  const targetingProjects = Array.from(
    new Set((entity.targetingProjects ?? []).filter((p) => p && p !== primary)),
  );
  return { targetingAllProjects: false, targetingProjects };
}

// Normalize targeting fields in a partial update in place, resolving the primary
// against the update's project when changing (else current) so it's stripped correctly.
export function normalizeTargetingInUpdates(
  updates: TargetingScopedEntity,
  current: TargetingScopedEntity,
): void {
  const hasAll = "targetingAllProjects" in updates;
  const hasList = "targetingProjects" in updates;
  if (!hasAll && !hasList) return;
  const norm = normalizeTargetingProjects({
    project: "project" in updates ? updates.project : current.project,
    targetingAllProjects: hasAll
      ? updates.targetingAllProjects
      : current.targetingAllProjects,
    targetingProjects: hasList
      ? updates.targetingProjects
      : current.targetingProjects,
  });
  if (hasAll) updates.targetingAllProjects = norm.targetingAllProjects;
  if (hasList) updates.targetingProjects = norm.targetingProjects;
  // Keep the invariant that all-projects implies no explicit list: a partial
  // update turning all-projects on (without also sending the list) must clear
  // any stale stored list rather than leave it behind.
  if (
    norm.targetingAllProjects &&
    !hasList &&
    (current.targetingProjects?.length ?? 0) > 0
  ) {
    updates.targetingProjects = [];
  }
}

export function filterProjectsByEnvironment(
  projects: string[],
  environment?: Environment,
  applyEnvironmentProjectsToAll: boolean = false,
): string[] {
  if (!environment) return projects;
  const environmentHasProjects = (environment?.projects?.length ?? 0) > 0;
  if (
    applyEnvironmentProjectsToAll &&
    environmentHasProjects &&
    !projects.length
  ) {
    return environment.projects || projects;
  }
  return projects.filter((p) => {
    if (!environmentHasProjects) return true;
    return environment?.projects?.includes(p);
  });
}

export function filterProjectsByEnvironmentWithNull(
  projects: string[],
  environment?: Environment,
  applyEnvironmentProjectsToAll: boolean = false,
): string[] | null {
  let filteredProjects: string[] | null = filterProjectsByEnvironment(
    projects,
    environment,
    applyEnvironmentProjectsToAll,
  );
  // If projects were scrubbed by environment and nothing is left, then we should
  // return null (no projects) instead of [] (all projects)
  if (projects.length && !filteredProjects.length) {
    filteredProjects = null;
  }
  return filteredProjects;
}

export type EnvironmentApplicabilityScope = {
  project?: string;
  targetingProjects?: string[];
  targetingAllProjects?: boolean;
};

// The one definition of which environments can serve an entity. Publish and
// review expand "all environments" against this set, never the org's full list.
export function environmentAppliesToScope(
  environment: Environment,
  scope: EnvironmentApplicabilityScope,
): boolean {
  if (scope.targetingAllProjects) return true;
  const projects = [scope.project, ...(scope.targetingProjects ?? [])].filter(
    (p): p is string => !!p,
  );
  if (projects.length === 0) return true;
  return filterProjectsByEnvironment(projects, environment, true).length > 0;
}

export function getApplicableEnvIds(
  orgEnvs: Environment[],
  // A single project id (legacy callers) or a full targeting scope.
  scope?: string | EnvironmentApplicabilityScope,
): string[] {
  const resolved =
    typeof scope === "string" || scope == null
      ? { project: scope ?? undefined }
      : scope;
  return orgEnvs
    .filter((env) => environmentAppliesToScope(env, resolved))
    .map((env) => env.id);
}

export function featureHasEnvironment(
  feature: FeatureInterface,
  environment: Environment,
): boolean {
  return environmentAppliesToScope(environment, feature);
}

export function filterEnvironmentsByExperiment(
  environments: Environment[],
  experiment: ExperimentInterfaceStringDates,
): Environment[] {
  return environments.filter((env) =>
    experimentHasEnvironment(experiment, env),
  );
}

export function experimentHasEnvironment(
  experiment: ExperimentInterfaceStringDates,
  environment: Environment,
): boolean {
  const experimentProjects = experiment.project ? [experiment.project] : [];
  if (experimentProjects.length === 0) return true;
  const filteredProjects = filterProjectsByEnvironment(
    experimentProjects,
    environment,
    true,
  );
  return filteredProjects.length > 0;
}

export function filterEnvironmentsByFeature(
  environments: Environment[],
  feature: FeatureInterface,
): Environment[] {
  return environments.filter((env) => featureHasEnvironment(feature, env));
}

export function getDisallowedProjectIds(
  projects: string[],
  environment?: Environment,
) {
  if (!environment) return [];
  return projects.filter((p) => {
    if ((environment?.projects?.length ?? 0) === 0) return false;
    if (!environment?.projects?.includes(p)) return true;
    return false;
  });
}

export function getDisallowedProjects(
  allProjects: ProjectInterface[],
  projects: string[],
  environment?: Environment,
) {
  return allProjects.filter((p) =>
    getDisallowedProjectIds(projects, environment).includes(p.id),
  );
}

// Codify a single SimpleSchema field into its JSON Schema subschema (type +
// description + default + enum + min/max constraints + nullability). This is the
// per-field half of `simpleToJSONSchema`, exported so editors can faithfully
// seed a raw JSON Schema from simple-mode preferences. `nullable` is baked into
// the subschema here (widening the type to include `"null"`); `required` is a
// composition concern the parent object handles.
export function simpleSchemaFieldToJSONSchema(
  field: SchemaField,
): Record<string, unknown> {
  // A raw per-field schema (config-only) supersedes the simple type. Emit it
  // directly so object/array/nullable/advanced fields compile faithfully (the
  // simple-type path below can't represent them). Layer on the simple-mode
  // description/default only when the raw schema omits them.
  if (field.jsonSchema !== undefined) {
    try {
      const raw = JSON.parse(field.jsonSchema);
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const merged = { ...(raw as Record<string, unknown>) };
        if (field.description && merged.description === undefined) {
          merged.description = field.description;
        }
        if (field.default && merged.default === undefined) {
          merged.default = field.default;
        }
        // A bare nullable preset (e.g. {"type":["object","null"]}) is reduced by
        // normalizeField to a raw schema + the `nullable` flag, so re-apply the
        // flag here — otherwise the compiled schema drops `null` and rejects a
        // legitimate null value (and every export re-emits it non-nullable).
        if (
          field.nullable &&
          typeof merged.type === "string" &&
          merged.type !== "null"
        ) {
          merged.type = [merged.type, "null"];
        }
        return merged;
      }
    } catch {
      // Malformed raw schema — fall back to the simple-type compilation.
    }
  }

  const getValue = (value: string): string | number | boolean => {
    const type = field.type;
    // Validation
    if (field.type !== "boolean") {
      if (field.enum.length > 0 && !field.enum.includes(value)) {
        throw new Error(`Value '${value}' not in enum for field ${field.key}`);
      }
      if (field.type === "string" && !field.enum.length) {
        if (field.min !== undefined && value.length < field.min) {
          throw new Error(
            `Value '${value}' is shorter than min length for field ${field.key}`,
          );
        }
        if (field.max !== undefined && value.length > field.max) {
          throw new Error(
            `Value '${value}' is longer than max length for field ${field.key}`,
          );
        }
      } else if (!field.enum.length) {
        if (field.min !== undefined && parseFloat(value) < field.min) {
          throw new Error(
            `Value '${value}' is less than min value for field ${field.key}`,
          );
        }
        if (field.max !== undefined && parseFloat(value) > field.max) {
          throw new Error(
            `Value '${value}' is greater than max value for field ${field.key}`,
          );
        }
      }

      if (field.type === "integer" && !Number.isInteger(parseFloat(value))) {
        throw new Error(
          `Value '${value}' is not an integer for field ${field.key}`,
        );
      }
    }

    if (type === "string") return value;
    if (type === "float") return parseFloat(value);
    if (type === "integer") return parseInt(value);
    else return value !== "false";
  };

  const baseType = ["float", "integer"].includes(field.type)
    ? "number"
    : field.type;
  const schema: Record<string, unknown> = {
    // A nullable field widens the type to a `T | null` union.
    type: field.nullable ? [baseType, "null"] : baseType,
  };

  if (field.description) schema.description = field.description;

  if (field.default) schema.default = getValue(field.default);

  if (field.type !== "boolean" && field.enum.length) {
    // A nullable enum must also admit null — the type union allows it, so the
    // enum has to list it too or null would fail validation.
    schema.enum = [
      ...field.enum.map((v) => getValue(v)),
      ...(field.nullable ? [null] : []),
    ];
  }
  // Integer markers apply with or without an enum — dropping them on an enum
  // field would re-import `{type:"number", enum:[1,2]}` as a float.
  if (field.type === "integer") {
    schema.multipleOf = 1;
    schema.format = "number";
  }
  if (!schema.enum) {
    // Bounds are optional — emit only when set.
    const { min, max } = field;
    if (field.type === "string") {
      if (min !== undefined) schema.minLength = min;
      if (max !== undefined) schema.maxLength = max;
      if (
        (min !== undefined && min < 0) ||
        (min !== undefined && max !== undefined && max < min)
      ) {
        throw new Error(`Invalid min or max for field ${field.key}`);
      }
    } else if (field.type === "float" || field.type === "integer") {
      if (min !== undefined) schema.minimum = min;
      if (max !== undefined) schema.maximum = max;

      if (min !== undefined && max !== undefined && max < min) {
        throw new Error(`Invalid min or max for field ${field.key}`);
      }
    }
  }
  return schema;
}

export function simpleToJSONSchema(simple: SimpleSchema): string {
  const fields = simple.fields.map((f) => ({
    key: f.key,
    required: f.required,
    schema: simpleSchemaFieldToJSONSchema(f),
  }));
  if (fields.length === 0) {
    throw new Error("Schema must have at least 1 field");
  }

  switch (simple.type) {
    case "object":
      if (fields.some((f) => !f.key)) {
        throw new Error("Property keys cannot be left blank");
      }
      return JSON.stringify({
        type: "object",
        required: fields.filter((f) => f.required).map((f) => f.key),
        properties: fields.reduce(
          (acc, f) => {
            acc[f.key] = f.schema;
            return acc;
          },
          {} as Record<string, unknown>,
        ),
        additionalProperties: simple.additionalProperties ?? false,
      });
    case "object[]":
      if (fields.some((f) => !f.key)) {
        throw new Error("Property keys cannot be left blank");
      }
      return JSON.stringify({
        type: "array",
        items: {
          type: "object",
          required: fields.filter((f) => f.required).map((f) => f.key),
          properties: fields.reduce(
            (acc, f) => {
              acc[f.key] = f.schema;
              return acc;
            },
            {} as Record<string, unknown>,
          ),
          additionalProperties: simple.additionalProperties ?? false,
        },
      });
    case "primitive[]":
      return JSON.stringify({
        type: "array",
        items: fields[0].schema,
      });
    case "primitive":
      return JSON.stringify({
        ...fields[0].schema,
      });
    default:
      throw new Error("Invalid simple schema type");
  }
}

export function inferSchemaField(
  value: unknown,
  key: string,
  existing?: SchemaField,
): undefined | SchemaField {
  if (value == null) {
    return existing;
  }

  let type: SchemaField["type"];
  let min = existing?.min || 0;
  let max = existing?.max || 0;
  switch (typeof value) {
    case "string":
      type = "string";
      max = Math.max(max || 64, value.length);
      break;
    case "boolean":
      type = "boolean";
      break;
    case "number":
      type = Number.isInteger(value) ? "integer" : "float";
      if (value < 0) {
        min = Math.min(min || -999, value);
      }
      max = Math.max(max || 999, value);
      break;
    case "bigint":
    case "symbol":
    case "undefined":
    case "object":
    case "function":
    default:
      throw new Error(`Invalid value type: ${typeof value}`);
  }

  if (existing?.type && type !== existing?.type) {
    // Where there's a mix of integers and floats, use float
    if (type === "float" && existing.type === "integer") {
      type = "float";
    } else if (type === "integer" && existing.type === "float") {
      type = "float";
    }
    // Any other mixing of types is an error
    else {
      throw new Error("Conflicting types");
    }
  }

  return {
    key,
    type,
    required: true,
    enum: [],
    min,
    max,
    default: "",
    description: "",
  };
}

export function inferSchemaFields(
  obj: Record<string, unknown>,
  existing?: Map<string, SchemaField>,
): Map<string, SchemaField> {
  const fields = existing || new Map<string, SchemaField>();
  for (const key in obj) {
    const value = obj[key];
    const existingField = fields.get(key);

    // If there are existing fields, but this field is new, mark it as not required
    const newField = !!(existing && !existingField);

    const field = inferSchemaField(value, key, existingField);
    if (field) {
      if (newField) field.required = false;
      fields.set(key, field);
    }
  }

  // If there are fields that are no longer present, mark them as not required
  const currentKeys = Object.keys(obj);
  for (const key of fields.keys()) {
    if (!currentKeys.includes(key)) {
      const field = fields.get(key);
      if (field) {
        field.required = false;
      }
    }
  }

  return fields;
}

export function inferSimpleSchemaFromValue(rawValue: string): SimpleSchema {
  try {
    const value = JSON.parse(rawValue);

    if (value == null) {
      throw new Error("Unable to convert null or undefined value to schema");
    }
    if (typeof value === "object") {
      // Array of primitives or objects
      if (Array.isArray(value)) {
        // Skip all null elements
        const nonNullValues = value.filter((v) => v != null);

        // Don't have much to go on here, but assume it's an array of objects
        if (nonNullValues.length === 0) {
          return { type: "object[]", fields: [] };
        }

        // Array of primitives
        if (typeof nonNullValues[0] !== "object") {
          let fields: undefined | Map<string, SchemaField> = undefined;
          for (const v of nonNullValues) {
            fields = inferSchemaFields({ "": v }, fields);
          }

          const field = fields?.get("");
          return {
            type: "primitive[]",
            fields: field ? [field] : [],
          };
        }

        // Loop through all values and infer the schema
        let fields: undefined | Map<string, SchemaField> = undefined;
        for (const obj of nonNullValues) {
          if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
            throw new Error("Array must contain objects");
          }
          fields = inferSchemaFields(obj as Record<string, unknown>, fields);
        }

        return {
          type: "object[]",
          fields: fields ? Array.from(fields.values()) : [],
        };
      }

      // Non-array object
      const fields = inferSchemaFields(value as Record<string, unknown>);
      return {
        type: "object",
        fields: Array.from(fields.values()),
      };
    }

    // Primitive
    const field = inferSchemaField(value, "");
    if (!field) {
      throw new Error("Unable to infer schema from value");
    }
    return { type: "primitive", fields: [field] };
  } catch (e) {
    // Fall back to a generic schema
    return { type: "object", fields: [] };
  }
}

export function getApiFeatureEnabledEnvs(feature: ApiFeature) {
  if (feature.archived) return [];
  const envs = new Set<string>();
  Object.entries(feature.environments).forEach(([env, settings]) => {
    if (settings?.enabled) {
      envs.add(env);
    }
  });
  return Array.from(envs);
}

export function getApiFeatureAllEnvs(feature: ApiFeature) {
  return Object.keys(feature.environments);
}

// Accepts legacy v1 (Record<env, rules>) as well as v2 arrays: raw-doc readers
// hand over v1 shapes until the migration completes.
export function getExperimentIdsFromRules(rules: unknown): string[] {
  return Array.from(
    new Set(
      naiveFlattenV1Rules(rules)
        .filter(isExperimentRefRule)
        .map((r) => r.experimentId)
        .filter(Boolean),
    ),
  );
}

/**
 * Unlinking is doubly bounded: a holdout's experiment list is not only a
 * projection of feature rules — experiments can be added to a holdout directly —
 * so a candidate must both have been contributed by THIS feature and be
 * referenced by nothing else. Anything else belongs to another writer.
 */
export function computeHoldoutExperimentLinkageDelta({
  publishedRules,
  previousRules,
  linkedExperimentIds,
  experimentIdsReferencedElsewhere,
}: {
  publishedRules: FeatureRule[];
  previousRules: FeatureRule[];
  linkedExperimentIds: string[];
  experimentIdsReferencedElsewhere: string[];
}): { toLink: string[]; toUnlink: string[] } {
  const desired = getExperimentIdsFromRules(publishedRules);
  const desiredSet = new Set(desired);
  const linked = new Set(linkedExperimentIds);
  const elsewhere = new Set(experimentIdsReferencedElsewhere);
  const contributed = new Set(getExperimentIdsFromRules(previousRules));

  return {
    toLink: desired.filter((id) => !linked.has(id)),
    toUnlink: linkedExperimentIds.filter(
      (id) => contributed.has(id) && !desiredSet.has(id) && !elsewhere.has(id),
    ),
  };
}

// Accepts legacy v1 (Record<env, rules>) as well as v2 arrays, same as
// `getExperimentIdsFromRules`.
export function getContextualBanditIdsFromRules(rules: unknown): string[] {
  return Array.from(
    new Set(
      naiveFlattenV1Rules(rules)
        .filter(isContextualBanditRefRule)
        .map((r) => r.contextualBanditId)
        .filter(Boolean),
    ),
  );
}

/** A contextual bandit's linkage as it stands, narrowed to one feature's entries. */
export type ContextualBanditLinkageState = {
  linkedFeatures: string[];
  pendingFeatureDrafts: { featureId: string; revisionVersion: number }[];
};

export type ContextualBanditLinkageDelta = {
  contextualBanditId: string;
  link: boolean;
  unlink: boolean;
  draftsToQueue: number[];
  draftsToDrop: number[];
};

/**
 * - `linkedFeatures`: the feature's live revision serves a rule for this
 *   contextual bandit.
 * - `pendingFeatureDrafts`: open drafts that reference the contextual bandit, keyed by
 *   revision version. These are the drafts the bandit publishes when it starts.
 *
 * Only CBs present in `currentStateByBandit` are considered — the caller
 * decides which of the referenced bandits exist and are writable, and includes
 * the ones that still hold entries for this feature so stale linkage is swept.
 * Bandits with nothing to change are left out of the result.
 */
export function computeContextualBanditLinkageDelta({
  featureId,
  liveRules,
  openDrafts,
  currentStateByBandit,
}: {
  featureId: string;
  liveRules: unknown;
  openDrafts: { version: number; rules: unknown }[];
  currentStateByBandit: Record<string, ContextualBanditLinkageState>;
}): ContextualBanditLinkageDelta[] {
  const liveIds = new Set(getContextualBanditIdsFromRules(liveRules));

  const draftVersionsByBandit = new Map<string, Set<number>>();
  for (const draft of openDrafts) {
    for (const cbId of getContextualBanditIdsFromRules(draft.rules)) {
      if (!draftVersionsByBandit.has(cbId)) {
        draftVersionsByBandit.set(cbId, new Set());
      }
      const versions = draftVersionsByBandit.get(cbId);
      if (versions) {
        versions.add(draft.version);
      }
    }
  }

  const deltas: ContextualBanditLinkageDelta[] = [];
  for (const [contextualBanditId, state] of Object.entries(
    currentStateByBandit,
  )) {
    const isLive = liveIds.has(contextualBanditId);
    const isLinked = state.linkedFeatures.includes(featureId);

    const desiredVersions =
      draftVersionsByBandit.get(contextualBanditId) ?? new Set<number>();
    const currentVersions = new Set(
      state.pendingFeatureDrafts
        .filter((d) => d.featureId === featureId)
        .map((d) => d.revisionVersion),
    );

    const delta: ContextualBanditLinkageDelta = {
      contextualBanditId,
      link: isLive && !isLinked,
      unlink: !isLive && isLinked,
      draftsToQueue: Array.from(desiredVersions)
        .filter((v) => !currentVersions.has(v))
        .sort((a, b) => a - b),
      draftsToDrop: Array.from(currentVersions)
        .filter((v) => !desiredVersions.has(v))
        .sort((a, b) => a - b),
    };

    if (
      delta.link ||
      delta.unlink ||
      delta.draftsToQueue.length ||
      delta.draftsToDrop.length
    ) {
      deltas.push(delta);
    }
  }

  return deltas;
}

// What a reviewer must hold authority over to sanction a draft.
export type ReviewAuthorityFootprint =
  | { scope: "environments"; environments: string[] }
  | { scope: "everywhere" }
  // Not sanctioning anything — reads, comments, withdrawing an approval.
  | { scope: "any" }
  // Unbound metadata: an empty environment list would pass vacuously.
  | { scope: "unbound" };

// The non-sanctioning footprint: holds the review atom at all, anywhere. For
// reads, comments, withdrawals, and coarse pre-fetch gates.
export const ANY_REVIEW_FOOTPRINT: ReviewAuthorityFootprint = { scope: "any" };

// Per governing project: an unrelated rule must not widen a metadata change.
export function requiresMetadataReview(
  settings?: OrganizationSettings,
  governingProjects?: string[],
): boolean {
  const requireReviews = settings?.requireReviews;
  if (!Array.isArray(requireReviews)) return !!requireReviews;
  const projects = governingProjects?.length ? governingProjects : [undefined];
  return projects.some((project) => {
    const rule = getReviewSetting(requireReviews, { project });
    return (
      !!rule?.requireReviewOn && rule.featureRequireMetadataReview !== false
    );
  });
}

// `bases` unions live and the draft's base, so drift only ever demands more.
// Deliberately NOT narrowed to serving environments the way publish is: a rule
// edited while an environment is off still applies once it is switched on.
export function getReviewAuthorityFootprint({
  revision,
  bases,
  allEnvironments,
  settings,
  governingProjects,
  liveRampScheduleEnvs,
}: {
  revision: RevisionFields;
  bases: RevisionFields[];
  allEnvironments: string[];
  settings?: OrganizationSettings;
  governingProjects?: string[];
  liveRampScheduleEnvs?: Map<string, string[] | "all">;
}): ReviewAuthorityFootprint {
  const environments = new Set<string>();
  let metadataOnlyGlobal = false;

  for (const base of bases) {
    const affected = getDraftAffectedEnvironments(
      revision,
      base,
      allEnvironments,
      liveRampScheduleEnvs,
    );

    if (affected !== "all") {
      affected.forEach((env) => environments.add(env));
      continue;
    }

    // A non-metadata global change lands everywhere, so nothing narrower fits.
    if (!revisionHasMetadataOnlyGlobalChange(revision, base)) {
      return { scope: "everywhere" };
    }
    metadataOnlyGlobal = true;
    // The metadata edit answered "all" before the environment-scoped changes
    // were looked at; a rule or kill-switch change in the same draft still
    // needs authority over its environments.
    const scoped = getDraftEnvironmentScopedChanges(
      revision,
      base,
      allEnvironments,
      liveRampScheduleEnvs,
    );
    if (scoped === "all") return { scope: "everywhere" };
    scoped.forEach((env) => environments.add(env));
  }

  if (
    metadataOnlyGlobal &&
    requiresMetadataReview(settings, governingProjects)
  ) {
    return { scope: "unbound" };
  }

  return { scope: "environments", environments: [...environments] };
}
