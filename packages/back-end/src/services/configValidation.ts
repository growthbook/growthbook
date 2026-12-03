import {
  resolveConfigChain,
  linearizeConfigDag,
  getConfigSpineRootKey,
  configIsExtensible,
  configChainDeclaresReferenceLayer,
  parsePlainJSONObject,
  validateConfigValue,
  findIncompatibleConfigValueKeys,
  collectConfigInvariantViolations,
  collectDescendantInvariantViolations,
  getConfigBackingKey,
  getConfigBackingPatch,
  selectScopedOverride,
} from "shared/util";
import {
  FeatureInterface,
  FeatureRule,
  SchemaField,
  SimpleSchema,
} from "shared/types/feature";
import { ConfigInterface } from "shared/types/config";
import { bypassApprovalPermission } from "shared/permissions";
import {
  buildConstantValueMap,
  resolveConstantRefs,
} from "shared/sdk-versioning";
import {
  ArmableRevision,
  Revision,
  getRevisionUpdatableFields,
  isArmedToPublish,
  normalizeProposedChanges,
} from "shared/enterprise";
import type { FeatureValues } from "back-end/src/util/featureValues";
import { Context } from "back-end/src/models/BaseModel";
import { getResolvableValues } from "back-end/src/services/resolvableValues";
import {
  applyPatchToSnapshot,
  buildMergeDesiredState,
} from "back-end/src/revisions/util";
import {
  collectValidateConfigRevisionHookResults,
  runValidateConfigRevisionHooks,
} from "back-end/src/enterprise/sandbox/sandbox-eval";
import {
  PublishGate,
  hookResultsToGates,
  schemaFailureGateOverride,
} from "back-end/src/revisions/publishGates";
import {
  BadRequestError,
  SchemaValidationError,
  SoftWarningError,
  TerminalPublishError,
} from "back-end/src/util/errors";
import { getEnvironmentIdsFromOrg } from "back-end/src/util/organization.util";

// The leaf config we're validating, with optional draft overrides for the
// schema / parent / extends so a draft edit is judged against the lineage it's
// also setting (not the stale live one).
type ConfigLeaf = Pick<ConfigInterface, "key" | "name" | "value"> & {
  schema?: SimpleSchema | null;
  parent?: string;
  extends?: string[];
  extensible?: boolean;
};

// Every field validation reads, picked in one place so no app or REST write,
// nor publish, can judge a value with one of them left at live's. `changes` are
// spread over `base`, so a cleared schema, parent or mixin list stays cleared.
export function configValidationLeaf(
  base: ConfigLeaf,
  changes: Record<string, unknown> = {},
): ConfigLeaf {
  const config = { ...base, ...changes } as ConfigLeaf;
  return {
    key: config.key,
    name: config.name,
    value: config.value,
    schema: config.schema,
    parent: config.parent,
    extends: config.extends,
    extensible: config.extensible,
  };
}

// What a draft shows: its snapshot and changes over live. A write that patches a
// field builds on it, so live drift since surfaces as a merge conflict at
// publish rather than a change that silently lands as nothing.
export function configDraftContent(
  live: ConfigInterface,
  revision: Pick<Revision, "target">,
): ConfigInterface {
  return {
    ...live,
    ...applyPatchToSnapshot(
      revision.target.snapshot as ConfigInterface,
      normalizeProposedChanges(revision.target.proposedChanges),
    ),
  };
}

// What a draft would publish: live with the draft's own changes landed. App and
// REST draft writes are judged against it, as publish judges them.
export function configDraftState(
  live: ConfigInterface,
  revision: Pick<Revision, "target">,
): ConfigInterface {
  return buildMergeDesiredState(
    live as unknown as Record<string, unknown>,
    revision.target.snapshot as Record<string, unknown>,
    revision.target.proposedChanges,
    getRevisionUpdatableFields("config"),
  ) as unknown as ConfigInterface;
}

// Resolve a config's effective schema fields + extensibility across its full
// base DAG (parent + every `extends` mixin) — the same accumulation
// `getConfigSchema` exposes via `?effective=true`. The leaf's own
// schema/parent/extends may be overridden to reflect a draft's proposed state.
export async function getEffectiveConfigSchema(
  context: Context,
  leaf: ConfigLeaf,
): Promise<{ fields: SchemaField[]; additionalProperties: boolean }> {
  const all = await context.models.configs.getAllForReconcile();
  const byKey = new Map<string, ConfigInterface>(all.map((c) => [c.key, c]));
  // Inject the draft leaf so its proposed schema/parent/extends drive the walk.
  byKey.set(leaf.key, { ...byKey.get(leaf.key), ...leaf } as ConfigInterface);
  const chain = linearizeConfigDag(leaf.key, byKey);
  // Extensibility is governed by the `parent`-spine root's checkbox; mixin
  // bases' extensibility is ignored under composition.
  const spineRoot = byKey.get(getConfigSpineRootKey(leaf.key, byKey));
  return {
    fields: resolveConfigChain(chain).effectiveSchema,
    additionalProperties: configIsExtensible(
      spineRoot,
      context.org.settings?.configsExtensibleByDefault,
    ),
  };
}

type ConfigValues = {
  value?: string;
};

// Collect (don't throw) every schema-conformance error for a config's staged
// value(s) against its effective schema. Values are sparse (a child only sets
// the keys it overrides), so `required` is NOT enforced; type/extensibility
// conformance of present keys is.
async function collectConfigValueErrors(
  context: Context,
  leaf: ConfigLeaf,
  values: ConfigValues,
): Promise<string[]> {
  const { fields, additionalProperties } = await getEffectiveConfigSchema(
    context,
    leaf,
  );
  const errors: string[] = [];
  const check = (raw: string | undefined, label: string) => {
    if (raw === undefined || raw === "") return;
    const obj = parsePlainJSONObject(raw);
    // Non-object / unparseable values are caught upstream by
    // validateResolvableValue; nothing to schema-check here.
    if (!obj) return;
    const res = validateConfigValue({
      value: obj,
      fields,
      additionalProperties,
    });
    if (!res.valid) errors.push(`${label}: ${res.errors.join("; ")}`);
  };
  check(values.value, "value");
  return errors;
}

// Enforce that a config's staged value(s) conform to its effective schema —
// the config analog of `assertFeatureValuesValid`. Block-vs-warn is governed by
// the org's `blockPublishOnSchemaError` (default true = block): when false,
// writes are never blocked here (the mismatch is surfaced as `incompatibleFields`
// on reads instead). Opt out per-request with ?skipSchemaValidation=true.
export async function assertConfigValueValid(
  context: Context,
  leaf: ConfigLeaf,
  values: ConfigValues,
  // The draft the write stays in, null for one it opens. Unless that draft is
  // armed to publish, it may hold a value its schema rejects, such as one
  // written for a schema an ancestor hasn't published yet, once the writer
  // acknowledges it (ignoreWarnings). Publishing is where the schema is enforced.
  opts?: { draft: ArmableRevision | null },
): Promise<void> {
  if (context.canSkipSchemaValidationFor("config")) return;
  // Warn-only mode: never block a write; the editor + REST surface the issue.
  if (context.org.settings?.blockPublishOnSchemaError === false) return;
  const errors = await collectConfigValueErrors(context, leaf, values);
  if (!errors.length) return;
  if (!opts || (opts.draft && isArmedToPublish(opts.draft))) {
    throw new BadRequestError(errors.join("; "));
  }
  if (context.ignoreWarnings) return;
  throw new SoftWarningError(
    "This draft's value doesn't match its schema, so it can't be published as it is:\n" +
      errors.join("\n"),
    [
      ...errors,
      "This draft can't be published until its value matches its schema.",
    ],
  );
}

// The config's own value keys that no longer conform to its effective
// (inherited) schema — the "incompatible, must fix" state. Surfaced on reads
// (REST + editor) and flagged in the lineage; never blocks serving the value.
export async function getIncompatibleConfigFields(
  context: Context,
  leaf: ConfigLeaf,
): Promise<string[]> {
  const { fields } = await getEffectiveConfigSchema(context, leaf);
  const incompatible = new Set<string>();
  for (const raw of [leaf.value]) {
    const obj = parsePlainJSONObject(raw ?? "");
    if (!obj) continue;
    for (const k of findIncompatibleConfigValueKeys({
      value: obj,
      fields,
    })) {
      incompatible.add(k);
    }
  }
  return [...incompatible];
}

// Required fields can only be enforced against a fully-resolved value — sparse
// own values rely on inheritance to fill the rest. This resolves the leaf's
// default value across its base DAG (own value merged onto inherited base
// values) and reports required fields that remain unset and have no schema
// default. Env overrides inherit from the resolved default, so checking the
// default alone is sufficient. Reference-backed keys count as set.
async function collectMissingRequiredFields(
  context: Context,
  leaf: ConfigLeaf,
  rawValue: string | undefined,
): Promise<string[]> {
  const all = await context.models.configs.getAllForReconcile();
  const byKey = new Map<string, ConfigInterface>(all.map((c) => [c.key, c]));
  byKey.set(leaf.key, {
    ...byKey.get(leaf.key),
    ...leaf,
    // Resolve against the staged value, not the stored one.
    value: rawValue ?? leaf.value,
  } as ConfigInterface);
  const chain = linearizeConfigDag(leaf.key, byKey);
  // A `@const:`/`@config:` `$extends` layer supplies fields we can't resolve at
  // gate time, so treat required fields as satisfied (same exemption as
  // reference-backed own keys).
  if (configChainDeclaresReferenceLayer(chain)) return [];
  const { effectiveSchema, fields } = resolveConfigChain(chain);
  const resolvedKeys = new Set(
    fields.filter((f) => f.source !== null).map((f) => f.key),
  );
  const missing = effectiveSchema
    .filter((f) => f.required && f.default === "" && !resolvedKeys.has(f.key))
    .map((f) => f.key);
  if (!missing.length) return [];
  return [
    `value: missing required field(s) ${missing
      .map((k) => `"${k}"`)
      .join(", ")}`,
  ];
}

// Re-collect invariant violations per flavor-overridden environment (base ⊕
// flavor ⊕ any leaf patch modeled in `byKey`) — a cross-field invariant can
// pass env-agnostic yet fail once a flavor applies. Only invariants differ per
// env (schema/type conformance is env-agnostic); envs without a flavor resolve
// to the base and are already covered by the plain pass.
function collectFlavorInvariantViolations(
  leafKey: string,
  byKey: Map<string, ConfigInterface>,
  project: string,
  // Org environment ids — a wildcard/project-only entry (no `environments`)
  // applies in every named environment, so those must all be checked.
  allEnvironments: string[],
): { environment: string; message: string }[] {
  const lineageKeys = linearizeConfigDag(leafKey, byKey).map((n) => n.key);
  const environments = new Set<string>();
  for (const key of lineageKeys) {
    for (const o of byKey.get(key)?.scopedOverrides ?? []) {
      if (!o.environments?.length)
        allEnvironments.forEach((e) => environments.add(e));
      else o.environments.forEach((e) => environments.add(e));
    }
  }
  if (!environments.size) return [];

  const out: { environment: string; message: string }[] = [];
  for (const environment of environments) {
    // Layer each lineage config's scope-selected flavor patch on top of its own
    // value (via `variantPatch`), mirroring the SDK resolver. Skip archived,
    // missing, and cross-project flavors, same as resolution.
    const withFlavors = new Map<string, ConfigInterface>(byKey);
    for (const key of lineageKeys) {
      const node = byKey.get(key);
      if (!node?.scopedOverrides?.length) continue;
      const flavorKey = selectScopedOverride(
        node.scopedOverrides,
        { environment, project },
        (k) => {
          const f = byKey.get(k);
          return !!f && !f.archived && (!f.project || f.project === project);
        },
      );
      const flavor = flavorKey ? byKey.get(flavorKey) : undefined;
      if (!flavor) continue;
      // Keep the flavor's `$extends` intact so configChainDeclaresReferenceLayer
      // sees it — a flavor extending its own ref bases exempts (not falsely
      // flags) fields those bases supply. resolveConfigChain ignores it anyway.
      withFlavors.set(key, {
        ...node,
        variantPatch: flavor.value,
      } as ConfigInterface);
    }
    for (const vi of collectConfigInvariantViolations(leafKey, withFlavors)) {
      out.push({ environment, message: vi.message });
    }
  }
  return out;
}

// Cross-field invariants (relational rules JSON Schema can't express),
// evaluated against the fully-resolved value at publish. Invariants accumulate
// across the lineage (base→leaf, leaf wins on name). Descendants are checked
// too — this publish changes their resolved values — but only violations
// INTRODUCED by this publish are reported (diffed against the live family), so
// a pre-existing broken descendant never blocks unrelated publishes.
async function collectInvariantViolations(
  context: Context,
  leaf: ConfigLeaf,
  rawValue: string | undefined,
): Promise<string[]> {
  const all = await context.models.configs.getAllForReconcile();
  const proposed = new Map<string, ConfigInterface>(all.map((c) => [c.key, c]));
  proposed.set(leaf.key, {
    ...proposed.get(leaf.key),
    ...leaf,
    value: rawValue ?? leaf.value,
  } as ConfigInterface);

  const rootViolations = collectConfigInvariantViolations(leaf.key, proposed);
  const errors = rootViolations.map((vi) => vi.message);

  // Also validate each per-environment resolved value (base ⊕ flavor): a value
  // change can satisfy invariants at the base yet violate them once an env flavor
  // applies. Tag by environment so the author knows which env fails.
  for (const { environment, message } of collectFlavorInvariantViolations(
    leaf.key,
    proposed,
    proposed.get(leaf.key)?.project ?? "",
    getEnvironmentIdsFromOrg(context.org),
  )) {
    errors.push(`[${environment}] ${message}`);
  }

  const descendants = collectDescendantInvariantViolations(leaf.key, proposed);
  if (!descendants.length) return errors;

  // Live-family baseline for the introduced-only diff.
  const preExisting = new Set(
    collectDescendantInvariantViolations(
      leaf.key,
      new Map<string, ConfigInterface>(all.map((c) => [c.key, c])),
    ).flatMap((d) =>
      d.violations.map((vi) => `${d.configKey}\n${vi.name}\n${vi.message}`),
    ),
  );
  // A root violation echoes into every non-overriding descendant; the root's
  // own message subsumes those.
  const reportedOnRoot = new Set(
    rootViolations.map((vi) => `${vi.name}\n${vi.message}`),
  );
  for (const d of descendants) {
    for (const vi of d.violations) {
      if (preExisting.has(`${d.configKey}\n${vi.name}\n${vi.message}`)) {
        continue;
      }
      if (reportedOnRoot.has(`${vi.name}\n${vi.message}`)) continue;
      errors.push(
        `descendant "${d.configName ?? d.configKey}" (${d.configKey}): ${vi.message}`,
      );
    }
  }
  return errors;
}

// Publish-time safety net for configs (the analog of
// `assertFeatureValuesValidForPublish`). When the org's
// `blockPublishOnSchemaError` is true (default) a mismatch blocks the publish;
// when false it's a bypassable soft warning. Unlike the per-write check, publish
// also enforces required fields against the fully-resolved value.
export async function assertConfigValueValidForPublish(
  context: Context,
  leaf: ConfigLeaf,
  values: ConfigValues,
  // The revision being published, when available — lets a hook gate the publish
  // on approval policy (reviews/status). Absent for direct (non-revision) writes.
  revision?: Revision,
  // `deferred` = this invocation is a scheduled/auto-publish merge. A staged
  // value that violates the effective schema won't heal by retrying, so the
  // block-mode rejection is terminal there: the publish parks and the failure
  // webhook fires immediately instead of after the retry cap.
  // `skipHooks`: the caller (a REST publish handler) already ran the hooks as
  // publish gates, so don't re-execute them here (avoids double-running the
  // sandboxed hook on the happy path).
  opts?: { deferred?: boolean; skipHooks?: boolean },
): Promise<void> {
  // Customer-defined publish-time checks (sandboxed, self-host + enterprise).
  // A separate gate from schema validation — runs on every publish path
  // (including bypass-approval / schema-skip), can hard-block or soft-warn.
  const stored = await context.models.configs.getByKey(leaf.key);
  // Skipped when the caller (a REST publish handler) already ran the hooks as
  // publish gates.
  if (!opts?.skipHooks) {
    await runValidateConfigRevisionHooks({
      context,
      config: {
        key: leaf.key,
        name: leaf.name,
        project: stored?.project ?? "",
        value: values.value,
        schema: leaf.schema,
        parent: leaf.parent,
        extends: leaf.extends,
        extensible: leaf.extensible,
      },
      // Pre-publish state, so `incrementalChangesOnly` hooks can suppress
      // errors/warnings that already existed before this change.
      original: stored
        ? {
            key: stored.key,
            name: stored.name,
            project: stored.project ?? "",
            value: stored.value,
            schema: stored.schema,
            parent: stored.parent,
            extends: stored.extends,
            extensible: stored.extensible,
          }
        : null,
      revision: revision
        ? {
            version: revision.version,
            status: revision.status,
            title: revision.title,
            comment: revision.comment,
            authorId: revision.authorId,
            contributors: revision.contributors,
            reviews: revision.reviews,
          }
        : undefined,
    });
  }

  if (context.canSkipSchemaValidationFor("config")) return;
  const errors = [
    ...(await collectConfigValueErrors(context, leaf, values)),
    ...(await collectMissingRequiredFields(context, leaf, values.value)),
    ...(await collectInvariantViolations(context, leaf, values.value)),
  ];
  if (!errors.length) return;
  // Default to blocking when the setting is absent.
  if (context.org.settings?.blockPublishOnSchemaError === false) {
    // Warn mode: a bypassable soft warning (?ignoreWarnings=true), consistent
    // with the rest of the publish flow.
    if (context.ignoreWarnings) return;
    throw new SoftWarningError(
      "Publishing Config value(s) that don't match the schema:\n" +
        errors.join("\n"),
      errors,
    );
  }
  if (opts?.deferred) {
    throw new TerminalPublishError(errors.join("; "));
  }
  throw new SchemaValidationError(errors.join("; "));
}

// Cross-field invariants, enforced from the revision adapter's applyChanges so
// EVERY publish path (direct, scheduled publish, autopublish-on-approval) runs
// them against the revision's *proposed* (draft) resolved value — not the live
// one. Honors the same block-vs-warn + skip settings as the schema check.
// Creation is a go-live event: a new config is served immediately, so enforce
// required fields + cross-field invariants with the same block/warn semantics
// as publish. Schema conformance is already checked by assertConfigValueValid,
// and validateConfigRevision hooks are deliberately not run — creation isn't a
// revision event, and validateConfig hooks already gate creates.
export async function assertConfigValueValidForCreate(
  context: Context,
  leaf: ConfigLeaf,
  values: ConfigValues,
): Promise<void> {
  if (context.canSkipSchemaValidationFor("config")) return;
  const errors = [
    ...(await collectMissingRequiredFields(context, leaf, values.value)),
    ...(await collectInvariantViolations(context, leaf, values.value)),
  ];
  if (!errors.length) return;
  if (context.org.settings?.blockPublishOnSchemaError === false) {
    if (context.ignoreWarnings) return;
    throw new SoftWarningError(
      "Creating a Config whose value doesn't satisfy the schema:\n" +
        errors.join("\n"),
      errors,
    );
  }
  throw new BadRequestError(errors.join("; "));
}

export async function assertConfigInvariantsValid(
  context: Context,
  leaf: ConfigLeaf,
  rawValue: string | undefined,
): Promise<void> {
  if (context.canSkipSchemaValidationFor("config")) return;
  const errors = await collectInvariantViolations(context, leaf, rawValue);
  if (!errors.length) return;
  if (context.org.settings?.blockPublishOnSchemaError === false) {
    if (context.ignoreWarnings) return;
    throw new SoftWarningError(
      "Publishing Config value(s) that violate a validation rule:\n" +
        errors.join("\n"),
      errors,
    );
  }
  throw new BadRequestError(errors.join("; "));
}

// Validate a config-backed feature's values against the backing config's schema
// and invariants. Each value is an override patch on a config (its own
// `@config:` ref, else the feature's `baseConfig`); the patch's fields must
// conform to the config's effective schema, and the patch merged onto the
// config's resolved value must satisfy the config's invariants. Blocking follows
// the org's `blockPublishOnSchemaError` (bypassable soft warning when false);
// opt out with ?skipSchemaValidation=true.
// A config-backed feature's default value must be EXACTLY a config — config
// selection lives in `defaultValueConfig` (the base or a descendant), and inline
// overrides/extensions on the default aren't allowed. Shared values belong in the
// config; feature-specific ones in a descendant config. (Rules may still extend
// their config — this applies to the default only.) Structural + cheap, so it's
// enforced on every default-setting path (draft edits + create/update + publish)
// and NOT gated by skipSchemaValidation.
export function assertConfigBackedDefaultHasNoOverrides(
  feature: Pick<FeatureInterface, "valueType" | "baseConfig">,
  defaultValue: string | undefined,
): void {
  if (feature.valueType !== "json" || defaultValue === undefined) return;
  const defaultConfig =
    getConfigBackingKey(defaultValue) ?? feature.baseConfig ?? null;
  if (!defaultConfig) return;
  // A config-backed default must contribute nothing beyond the config ref; the
  // only allowed residue is an empty object. Reject a non-empty object patch AND
  // any non-object value — the SDK serves the latter verbatim and drops the config
  // entirely (features.ts valueForSDK "replace" branch), a worse override still.
  const patchStr = getConfigBackingPatch(defaultValue).trim();
  const patch = parsePlainJSONObject(patchStr);
  const hasOverride = patch ? Object.keys(patch).length > 0 : patchStr !== "";
  if (hasOverride) {
    throw new BadRequestError(
      "A config-backed feature's default value can't carry its own overrides — it must be exactly a Config. " +
        "Put shared values in the Config, or point the default at a descendant Config (defaultValueConfig) for feature-specific values.",
    );
  }
}

// Each config-backed value on a feature, as {backing config key, override
// patch, human label}. A value naming its own config uses that; otherwise it
// implicitly serves the feature's baseConfig. Shared by the publish-time value
// net and the constant schema-break guard so both see the same value set.
export function collectFeatureConfigBackedValues(
  feature: Pick<FeatureInterface, "baseConfig">,
  values: FeatureValues,
): { config: string; patch: string; label: string }[] {
  const backed: { config: string; patch: string; label: string }[] = [];
  const add = (raw: string | undefined, label: string) => {
    if (raw === undefined) return;
    const config = getConfigBackingKey(raw) ?? feature.baseConfig ?? null;
    if (!config) return;
    backed.push({ config, patch: getConfigBackingPatch(raw), label });
  };
  add(values.defaultValue, "Default value");
  add(values.holdout?.value, "Holdout value");
  (values.rules ?? []).forEach((rule, ruleIndex) => {
    // Name the specific rule: the labels prefix validation errors AND feed the
    // schema-break guard's acknowledgment fingerprint, so two rules of the same
    // type must not collapse to identical strings.
    const ruleRef = `Rule ${rule.id || `#${ruleIndex + 1}`}`;
    if (rule.type === "force" || rule.type === "rollout") {
      add(rule.value, `${ruleRef} value`);
    } else if (
      rule.type === "experiment-ref" ||
      rule.type === "contextual-bandit-ref"
    ) {
      rule.variations?.forEach((v, i) =>
        add(v.value, `${ruleRef} variation ${i + 1}`),
      );
    } else if (rule.type === "experiment") {
      rule.values?.forEach((v, i) =>
        add(v.value, `${ruleRef} variation ${i + 1}`),
      );
    } else if (rule.type === "safe-rollout") {
      add(rule.controlValue, `${ruleRef} control value`);
      add(rule.variationValue, `${ruleRef} variation value`);
    }
  });
  return backed;
}

// The value strings the config net reads from a rule, by type — the fields
// whose change makes a rule worth re-validating.
export function configCheckedRuleValues(
  rule: FeatureRule,
): (string | undefined)[] {
  switch (rule.type) {
    case "force":
    case "rollout":
      return [rule.value];
    case "experiment-ref":
    case "contextual-bandit-ref":
      return (rule.variations ?? []).map((v) => v.value);
    case "experiment":
      return (rule.values ?? []).map((v) => v.value);
    case "safe-rollout":
      return [rule.controlValue, rule.variationValue];
    default:
      return [];
  }
}

// The config-backed schema + cross-field-invariant errors for a feature's
// values, collected without throwing and WITHOUT the skipSchemaValidation early
// return (the caller decides how to weigh them). The `no-overrides` check on the
// default is handled separately by the callers, so this covers only the
// schema/invariant net. Shared by the throwing assert and the non-throwing
// collector below.
async function collectConfigBackedSchemaInvariantErrors(
  context: Context,
  feature: Pick<FeatureInterface, "valueType" | "baseConfig" | "project">,
  values: FeatureValues,
): Promise<string[]> {
  if (feature.valueType !== "json") return [];

  const backed = collectFeatureConfigBackedValues(feature, values);
  if (!backed.length) return [];

  const all = await context.models.configs.getAllForReconcile();
  const byKey = new Map<string, ConfigInterface>(all.map((c) => [c.key, c]));
  const extensibleDefault = context.org.settings?.configsExtensibleByDefault;
  // Not a valid config key (leading underscore), so it can't collide with a real
  // config when modeling the patch as a lineage child for invariant evaluation.
  const PATCH_KEY = "__feature_patch__";

  // A patch's own `@const:`/`@config:`-backed keys are exempt from the static
  // type check below (their resolved type is unknown statically). When any patch
  // actually carries a reference, resolve it against the live constants — per
  // environment, since a constant's value can differ by env — and re-check the
  // concrete resolved patch, so a feature value whose reference resolves to a
  // schema-violating type is caught at publish. Only pay the resolvable load
  // when a reference is present (the common literal-patch case skips it).
  const REF_RE = /@(?:const|config):/;
  const anyReferencePatch = backed.some((b) => REF_RE.test(b.patch));
  const constantMapForEnv = anyReferencePatch
    ? (() => {
        const cache = new Map<
          string,
          ReturnType<typeof buildConstantValueMap>
        >();
        return async (env: string) => {
          let m = cache.get(env);
          if (!m) {
            const resolvables = await getResolvableValues(context);
            m = buildConstantValueMap(resolvables, env);
            cache.set(env, m);
          }
          return m;
        };
      })()
    : null;
  const resolveEnvs = ["", ...getEnvironmentIdsFromOrg(context.org)];

  const errors: string[] = [];
  for (const { config, patch, label } of backed) {
    // The backing config no longer exists (deleted/renamed, or a stale
    // `@config:` token). There's no schema to check against — skip rather than
    // treat an empty schema as "closed" and reject every field.
    if (!byKey.has(config)) continue;

    const patchObj = parsePlainJSONObject(patch);
    // Non-object patches (arrays/scalars) replace rather than merge onto the
    // config's object shape, so there's nothing to schema-check.
    if (!patchObj) continue;

    const { effectiveSchema } = resolveConfigChain(
      linearizeConfigDag(config, byKey),
    );
    const spineRoot = byKey.get(getConfigSpineRootKey(config, byKey));
    const additionalProperties = configIsExtensible(
      spineRoot,
      extensibleDefault,
    );
    const res = validateConfigValue({
      value: patchObj,
      fields: effectiveSchema,
      additionalProperties,
    });
    if (!res.valid) errors.push(`${label}: ${res.errors.join("; ")}`);

    // Feature-own reference resolution: re-check the concrete resolved patch
    // per environment when this value carries a `@const:`/`@config:` ref.
    if (constantMapForEnv && REF_RE.test(patch)) {
      const project = feature.project ?? "";
      for (const env of resolveEnvs) {
        const resolved = resolveConstantRefs(
          patchObj,
          await constantMapForEnv(env),
          new Set(),
          undefined,
          project,
          env || undefined,
        );
        if (
          !resolved ||
          typeof resolved !== "object" ||
          Array.isArray(resolved)
        )
          continue;
        const r = validateConfigValue({
          value: resolved as Record<string, unknown>,
          fields: effectiveSchema,
          additionalProperties,
        });
        if (!r.valid) {
          const tag = env ? ` [${env}]` : "";
          errors.push(`${label}${tag}: ${r.errors.join(", ")}`);
        }
      }
    }

    const withPatch = new Map(byKey);
    withPatch.set(PATCH_KEY, {
      key: PATCH_KEY,
      parent: config,
      value: patch,
    } as ConfigInterface);
    for (const vi of collectConfigInvariantViolations(PATCH_KEY, withPatch)) {
      errors.push(`${label}: ${vi.message}`);
    }
    // Per-environment shipping shape: base ⊕ env-flavor ⊕ this value's patch. A
    // cross-field invariant can pass the env-agnostic check above yet fail once a
    // flavor applies for a specific environment.
    for (const { environment, message } of collectFlavorInvariantViolations(
      PATCH_KEY,
      withPatch,
      feature.project ?? "",
      getEnvironmentIdsFromOrg(context.org),
    )) {
      errors.push(`${label} [${environment}]: ${message}`);
    }
  }
  return errors;
}

export async function assertConfigBackedFeatureValuesValid(
  context: Context,
  feature: Pick<FeatureInterface, "valueType" | "baseConfig" | "project">,
  values: FeatureValues,
): Promise<void> {
  assertConfigBackedDefaultHasNoOverrides(feature, values.defaultValue);

  // The FEATURE family, not the Config's. The rule being enforced comes from the
  // backing Config's schema, but the write being gated is a feature value — and
  // every caller here is a feature path. Asking the Config family let
  // `bypassApprovalConfigs` alone ship feature values that violate the schema,
  // while the caller holding feature bypass (which the sibling checks four lines
  // up in postFeatureV2) could not skip it.
  if (context.canSkipSchemaValidationFor("feature")) return;

  const errors = await collectConfigBackedSchemaInvariantErrors(
    context,
    feature,
    values,
  );
  if (!errors.length) return;

  if (context.org.settings?.blockPublishOnSchemaError === false) {
    if (context.ignoreWarnings) return;
    throw new SoftWarningError(
      "Config-backed value(s) don't conform to the Config's schema:\n" +
        errors.join("\n"),
      errors,
    );
  }
  throw new BadRequestError(errors.join("; "));
}

// Non-throwing variant for the REST publish handler, which surfaces the
// SCHEMA/INVARIANT config-backed failures as a demotable publish gate. Does NOT
// include the default's no-overrides invariant — that is a structural payload
// guard (an override on a config-backed default breaks the SDK payload), not a
// schema error, so it must stay unbypassable and is enforced separately by the
// caller via `assertConfigBackedDefaultHasNoOverrides`. Omits the
// skipSchemaValidation early return — the caller weighs blockPublishOnSchemaError
// when shaping the gate.
export async function collectConfigBackedFeatureValueErrors(
  context: Context,
  feature: Pick<FeatureInterface, "valueType" | "baseConfig" | "project">,
  values: FeatureValues,
): Promise<string[]> {
  return collectConfigBackedSchemaInvariantErrors(context, feature, values);
}

// Custom validation hooks for a config publish, surfaced as gates: a hard
// error (a hook threw) is hook-class (`skipHooks`); a warning is
// acknowledge-class (`ignoreWarnings`). Publish paths only — the archive
// handlers deliberately exclude publish hooks.
export async function collectConfigPublishHookGates({
  context,
  config,
  desiredState,
  revision,
}: {
  context: Context;
  config: ConfigInterface;
  desiredState: Record<string, unknown>;
  revision: Revision;
}): Promise<PublishGate[]> {
  const hookResults = await collectValidateConfigRevisionHookResults({
    context,
    config: {
      key: config.key,
      name: config.name,
      project: config.project ?? "",
      value: (desiredState.value as string | undefined) ?? config.value,
      schema: desiredState.schema as SimpleSchema | null | undefined,
      parent: (desiredState.parent as string | undefined) ?? config.parent,
      extends: (desiredState.extends as string[] | undefined) ?? config.extends,
      extensible:
        (desiredState.extensible as boolean | undefined) ?? config.extensible,
    },
    // The live pre-publish state, so `incrementalChangesOnly` hooks can
    // suppress errors/warnings that already existed before this change.
    original: {
      key: config.key,
      name: config.name,
      project: config.project ?? "",
      value: config.value,
      schema: config.schema,
      parent: config.parent,
      extends: config.extends,
      extensible: config.extensible,
    },
    revision: {
      version: revision.version,
      status: revision.status,
      title: revision.title,
      comment: revision.comment,
      authorId: revision.authorId,
      contributors: revision.contributors,
      reviews: revision.reviews,
    },
  });
  return hookResultsToGates(hookResults, bypassApprovalPermission("config"));
}

// Gate form of assertConfigValueValidForPublish's schema half — conformance,
// required fields, and cross-field invariants of the post-publish resolved
// value, block-vs-warn per `blockPublishOnSchemaError`. The bulk publisher
// evaluates it at plan time (against the multi-entity overlay context) since
// its commit phase never runs the throwing net.
export async function collectConfigPublishValueGates({
  context,
  config,
  desiredState,
}: {
  context: Context;
  config: ConfigInterface;
  desiredState: Record<string, unknown>;
}): Promise<PublishGate[]> {
  const postValue = (desiredState.value as string | undefined) ?? config.value;
  const leaf: ConfigLeaf = {
    key: config.key,
    name: config.name,
    value: postValue,
    // desiredState.schema is a full post-merge snapshot: `?? config.schema`
    // would resurrect the live schema on a `null` clear.
    schema: desiredState.schema as SimpleSchema | null | undefined,
    parent: (desiredState.parent as string | undefined) ?? config.parent,
    extends: (desiredState.extends as string[] | undefined) ?? config.extends,
    extensible:
      (desiredState.extensible as boolean | undefined) ?? config.extensible,
  };
  const errors = [
    ...(await collectConfigValueErrors(context, leaf, { value: postValue })),
    ...(await collectMissingRequiredFields(context, leaf, postValue)),
    ...(await collectInvariantViolations(context, leaf, postValue)),
  ];
  if (!errors.length) return [];
  return [
    {
      type: "schema-validation",
      severity: "warning",
      messages: [
        "The published value does not conform to its effective schema:",
        ...errors,
      ],
      ...schemaFailureGateOverride(
        context.org.settings?.blockPublishOnSchemaError !== false,
        bypassApprovalPermission("config"),
      ),
      resolution: null,
    },
  ];
}
