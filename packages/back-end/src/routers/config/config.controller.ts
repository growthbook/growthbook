import { NO_ENVIRONMENT_BINDING } from "shared/permissions";
import type { Response } from "express";
import { isEqual } from "lodash";
import { z } from "zod";
import {
  postConfigBodyValidator,
  putConfigBodyValidator,
  validateResolvableValue,
  getConstantReferenceKeys,
  getReferencingConstantKeys,
} from "shared/validators";
import { ConfigInterface, ConfigWithoutValue } from "shared/types/config";
import {
  ArmableRevision,
  JsonPatchOperation,
  Revision,
  normalizeProposedChanges,
  getConstantRevisionChange,
} from "shared/enterprise";
import {
  configRequiresReview,
  parsePlainJSONObject,
  resolveConfigChain,
  linearizeConfigDag,
  getConfigSpineRootKey,
  getConfigParentKey,
  getConfigSpineSubtree,
  configIsExtensible,
  findIncompatibleConfigValueKeys,
  findOrphanedConfigValueKeys,
  formatAncestorFieldConflictMessage,
  collectConfigInvariantViolations,
  stripConfigExtends,
  scopedOverridesFootprint,
  ScopedOverrideEntry,
  setOwnValueProperty,
  removeOwnValueProperty,
  configChangeReachesDescendants,
  configChangeReshapesFamily,
  getConfigBaseKeys,
} from "shared/util";
import { CONSTANT_EXTENDS_KEY } from "shared/constants";
import { ReqContext } from "back-end/types/request";
import { assertCanCreateConfigInState } from "back-end/src/revisions/createAuthority";
import {
  canStageArchiveDraft,
  canWriteArchiveIntoDraft,
} from "back-end/src/revisions/landAuthority";
import {
  compensateFailedLanding,
  runGuardedWrite,
} from "back-end/src/revisions/landingSequence";
import { holdsMoveDestination } from "back-end/src/revisions/moveAuthority";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { ApiErrorResponse } from "back-end/types/api";
import { getContextFromReq } from "back-end/src/services/organizations";
import { parseIdsQuery } from "back-end/src/util/validation";
import {
  assertNoLockingScheduledDraft,
  createOrUpdateRevision,
  buildPatchOps,
  applyPatchToSnapshot,
  ensureLiveRevisionExists,
} from "back-end/src/revisions/util";
import { getEnvironmentIdsFromOrg } from "back-end/src/util/organization.util";
import { getAdapter } from "back-end/src/revisions";
import { canLandArchivedState } from "back-end/src/revisions/archiveTransition";
import {
  archiveServeFootprint,
  configPublishEnvironments,
} from "back-end/src/revisions/revisionPublishEnvironments";
import {
  ConstantReferences,
  ConfigFamilyFeatureRef,
  ConfigKeyImplementation,
  loadConstantReferences,
  loadConfigFamilyFeatureReferences,
  getConfigKeyImplementations,
  assertConfigDeletable,
  assertKeyAvailable,
  assertScopedOverridesValid,
  assertScopedOverridesChangeAllowed,
  syncScopedConfigMarkers,
} from "back-end/src/services/constants";
import { assertConfigArchiveDependentsGuard } from "back-end/src/services/archiveDependentsGuard";
import {
  getClientResolvables,
  getResolvableValues,
} from "back-end/src/services/resolvableValues";
import {
  reconcileConfigDescendants,
  assertConfigDescendantsReconcilable,
  assertConfigSchemaChangeSafeForDescendants,
} from "back-end/src/services/configReconcile";
import {
  assertConfigValueValid,
  assertConfigValueValidForCreate,
  assertConfigValueValidForPublish,
  configDraftContent,
  configDraftState,
  configValidationLeaf,
} from "back-end/src/services/configValidation";
import { runValidateConfigHooks } from "back-end/src/enterprise/sandbox/sandbox-eval";
import { dispatchConfigRevisionEvent } from "back-end/src/services/configRevisionEvents";
import {
  isValidRevertBypass,
  revertRestoresTargetSnapshot,
} from "back-end/src/services/configRevertBypass";
import { isPureRevertPatch } from "back-end/src/revisions/revertPurity";
import {
  assertScopedOverridesExperimentGuard,
  configChangeAffectsServedValue,
} from "back-end/src/services/experimentGuard";
import { assertConfigPublishGuards } from "back-end/src/services/publishGuards";
import {
  assertConfigNotLocked,
  resolveConfigLockTarget,
} from "back-end/src/services/configLock";
import {
  BadRequestError,
  PlanDoesNotAllowError,
} from "back-end/src/util/errors";

type PostConfigBody = z.infer<typeof postConfigBodyValidator>;
type PutConfigBody = z.infer<typeof putConfigBodyValidator>;

// Loosely-typed shape the revision helpers expect for the live entity.
type RevisionEntityArg = Record<string, unknown> & {
  id: string;
  owner?: string;
  dateCreated?: Date;
};

export const getConfigs = async (
  req: AuthRequest,
  res: Response<{ status: 200; configs: ConfigWithoutValue[] }>,
) => {
  const context = getContextFromReq(req);
  const configs = await context.models.configs.getAllWithoutValues();
  return res.status(200).json({ status: 200, configs });
};

export const getConfigDraftStates = async (
  req: AuthRequest<null, Record<string, never>, { ids?: string }>,
  res: Response,
) => {
  const context = getContextFromReq(req);
  const ids = parseIdsQuery(req.query.ids);
  const configs = await context.models.revisions.getActiveDraftStates(
    "config",
    ids,
  );
  return res.status(200).json({ status: 200, configs });
};

// Keys that would close a cycle if this config referenced them (both collections).
export const getConfigCyclicKeys = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{ status: 200; cyclicKeys: string[] }>,
) => {
  const context = getContextFromReq(req);
  const config = await context.models.configs.getById(req.params.id);
  if (!config) {
    return context.throwNotFoundError("Config not found");
  }
  // Config cycles live entirely in the config namespace, so scope the graph to
  // configs and count only `@config:` references.
  const all = (await getResolvableValues(context)).filter(
    (c) => c.source === "config",
  );
  const referencesByKey = new Map(
    all.map((c) => [
      c.key,
      getConstantReferenceKeys(c.value, undefined, "config"),
    ]),
  );
  const cyclicKeys = [
    ...getReferencingConstantKeys(config.key, referencesByKey),
  ];
  return res.status(200).json({ status: 200, cyclicKeys });
};

export const getConfigReferences = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{ status: 200 } & ConstantReferences>,
) => {
  const context = getContextFromReq(req);
  const references = await loadConstantReferences(context, req.params.id);
  if (!references) {
    return context.throwNotFoundError("Config not found");
  }
  return res.status(200).json({ status: 200, ...references });
};

// Features referencing any config in this config's lineage family — for the
// detail-page "Features" sidebar tab.
export const getConfigFamilyReferences = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{
    status: 200;
    familyKeys: string[];
    features: ConfigFamilyFeatureRef[];
  }>,
) => {
  const context = getContextFromReq(req);
  // Read-permission gate: resolveConfigFamily reads the unfiltered reconcile set,
  // so gate on the entry config here (getById is canRead-scoped) — else usage in a
  // project the caller can't read is disclosed. Mirrors getConfigCyclicKeys.
  const config = await context.models.configs.getById(req.params.id);
  if (!config) {
    return context.throwNotFoundError("Config not found");
  }
  const result = await loadConfigFamilyFeatureReferences(
    context,
    req.params.id,
  );
  if (!result) {
    return context.throwNotFoundError("Config not found");
  }
  return res.status(200).json({ status: 200, ...result });
};

// Feature rules and default values that override each key across this config's
// lineage family — for the detail-page per-key usage counts and drill-down.
export const getConfigKeyUsage = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{
    status: 200;
    familyKeys: string[];
    implementations: ConfigKeyImplementation[];
  }>,
) => {
  const context = getContextFromReq(req);
  // Read-permission gate before the unfiltered family scan (see
  // getConfigFamilyReferences).
  const config = await context.models.configs.getById(req.params.id);
  if (!config) {
    return context.throwNotFoundError("Config not found");
  }
  const result = await getConfigKeyImplementations(context, req.params.id);
  if (!result) {
    return context.throwNotFoundError("Config not found");
  }
  return res.status(200).json({ status: 200, ...result });
};

// Number of fields a config defines in its own value (excluding `$extends`).
function configOwnFieldCount(value: string | undefined): number {
  const obj = parsePlainJSONObject(value ?? "");
  if (!obj) return 0;
  return Object.keys(obj).filter((k) => k !== CONSTANT_EXTENDS_KEY).length;
}

// The config plus its effective schema, resolved per-field values, and lineage.
export const getConfigResolved = async (
  req: AuthRequest<null, { key: string }, { v?: string }>,
  res: Response,
) => {
  const context = getContextFromReq(req);
  const config = await context.models.configs.getByKey(req.params.key);
  if (!config) {
    return context.throwNotFoundError("Config not found");
  }

  // When a draft revision is in view (`?v=<version>`), resolve against its
  // proposed state so the chain, effective schema, and lineage reflect
  // unpublished `parent`/`extends`/value/schema edits (composition is otherwise
  // invisible until publish).
  let leaf: ConfigInterface = config;
  const versionRaw = req.query.v;
  const version =
    typeof versionRaw === "string" && /^\d+$/.test(versionRaw)
      ? Number(versionRaw)
      : null;
  if (version !== null) {
    const rev = await context.models.revisions.getByTargetAndVersion(
      "config",
      config.id,
      version,
    );
    // Only an open draft alters resolution; merged/discarded resolve as live.
    if (rev && rev.status !== "merged" && rev.status !== "discarded") {
      leaf = {
        ...config,
        ...applyPatchToSnapshot(
          rev.target.snapshot as ConfigInterface,
          normalizeProposedChanges(rev.target.proposedChanges),
        ),
        // scopedOverrides/scopedConfig write immediately, not through revisions —
        // keep the LIVE values so a draft's (possibly stale) snapshot copy can't
        // clobber them and hide the env tabs while a draft is open.
        scopedOverrides: config.scopedOverrides,
        scopedConfig: config.scopedConfig,
      };
    }
  }

  // Build the lineage map once and linearize the full base DAG (parent + every
  // `extends` mixin) base → leaf for resolution. The draft leaf is substituted
  // so its proposed bases drive the walk. Lineage can span projects the caller
  // can't read, so use the unfiltered set (read access to the target itself was
  // gated above) — matching the REST lineage/schema endpoints — so resolution
  // isn't silently truncated when an ancestor/mixin lives elsewhere.
  const allConfigs = (await context.models.configs.getAllForReconcile()).map(
    (c) => (c.key === config.key ? leaf : c),
  );
  const byKey = new Map(allConfigs.map((c) => [c.key, c]));
  byKey.set(config.key, leaf);

  const chain = linearizeConfigDag(config.key, byKey);
  const { effectiveSchema, fields } = resolveConfigChain(chain);
  // The payload skips a base that's archived or in another project, and the
  // bases reached only through it.
  const servedKeys = linearizeConfigDag(
    config.key,
    new Map(
      [...byKey].filter(
        ([key, c]) =>
          key === config.key ||
          (!c.archived &&
            (!c.project || !leaf.project || c.project === leaf.project)),
      ),
    ),
  ).map((node) => node.key);

  // Whether the family allows extra keys — governed by the `parent`-spine root's
  // checkbox (mixin bases' extensibility is ignored) / org default.
  const spineRoot = byKey.get(getConfigSpineRootKey(config.key, byKey));
  const extensible = configIsExtensible(
    spineRoot,
    context.org.settings?.configsExtensibleByDefault,
  );

  // Scoped to this config's project + globals so cross-project values never leak.
  const configProject = config.project || "";
  const constants = await getClientResolvables(context, configProject);

  // Own value keys that no longer conform to a node's effective schema (the
  // "incompatible, must fix" state) or that it no longer declares at all
  // (`orphaned` — what an ancestor's field removal leaves behind). Draft-aware
  // via the substituted leaf; reuses `byKey` so it's a pure in-memory walk.
  const valueFlagsFor = (
    nodeKey: string,
  ): { incompatibleFields: string[]; orphanedFields: string[] } => {
    const node = byKey.get(nodeKey);
    if (!node) return { incompatibleFields: [], orphanedFields: [] };
    const nodeFields = resolveConfigChain(
      linearizeConfigDag(nodeKey, byKey),
    ).effectiveSchema;
    const incompatible = new Set<string>();
    const orphaned = new Set<string>();
    for (const raw of [node.value]) {
      const obj = parsePlainJSONObject(raw ?? "");
      if (!obj) continue;
      for (const k of findIncompatibleConfigValueKeys({
        value: obj,
        fields: nodeFields,
      })) {
        incompatible.add(k);
      }
      for (const k of findOrphanedConfigValueKeys({
        value: obj,
        fields: nodeFields,
      })) {
        orphaned.add(k);
      }
    }
    return {
      incompatibleFields: [...incompatible],
      orphanedFields: [...orphaned],
    };
  };

  // The sidebar tree keeps the `parent` spine shape, so root it at the spine
  // root (walk parent only); composition mixins surface as `extendsKeys` chips
  // on each node rather than as separate tree branches.
  const spineRootKey = getConfigSpineRootKey(config.key, byKey);

  // Counted live, the viewed Config included, so the tree's counts read the
  // same from any of its pages; an open draft has its own flag.
  const liveFieldCount = (node: ConfigInterface) =>
    configOwnFieldCount((node.key === config.key ? config : node).value);

  const buildSpineLineage = (rootKey: string) =>
    getConfigSpineSubtree(rootKey, allConfigs).flatMap((key) => {
      const node = byKey.get(key);
      // A spine subtree rooted at a global/shared base spans projects; drop
      // nodes the caller can't read so their name/count/etc. never ship to a
      // project-scoped viewer. Filtering at the source covers every consumer
      // (the target's own lineage, composer families, and the derived maps).
      if (
        !node ||
        !context.permissions.canReadSingleProjectResource(node.project)
      )
        return [];
      const { incompatibleFields, orphanedFields } = valueFlagsFor(node.key);
      return [
        {
          key: node.key,
          name: node.name,
          parentKey: getConfigParentKey(node),
          // Composition mixins (the non-spine bases) for same-level chips.
          extendsKeys: node.extends ?? [],
          fieldCount: liveFieldCount(node),
          // Own schema field keys, so the editor can preview "base wins"
          // reconciliation (a descendant's field is stripped when an ancestor
          // declares the same key).
          fieldKeys: (node.schema?.fields ?? []).map((f) => f.key),
          // Ordered env/project variant selection (only on a base config), so the
          // editor can render the env-selector tab group + locate each flavor.
          ...(node.scopedOverrides?.length
            ? { scopedOverrides: node.scopedOverrides }
            : {}),
          // Self-describing flavor marker (only on a flavor), so the tree can
          // group env overrides under an "Environments" label under their parent.
          ...(node.scopedConfig ? { scopedConfig: node.scopedConfig } : {}),
          incompatibleFields,
          orphanedFields,
          // Failing effective invariants per node (draft leaf substituted), so
          // the editor can flag descendants a draft would leave in violation.
          invariantViolations: collectConfigInvariantViolations(
            node.key,
            byKey,
          ),
        },
      ];
    });

  const lineage = buildSpineLineage(spineRootKey);

  // Families that compose THIS config as a mixin (`extends`). A pure mixin has
  // no `parent`-spine descendants of its own, so without this its sidebar tree is
  // just a lone node — these surface "where am I used" as one tree per composing
  // family. Deduped by spine root so sibling composers in the same family render
  // a single tree, and the config's own family is excluded (it's already shown).
  // Only composers the caller can read — a config in another project that
  // mixes this one in must not leak its key/name to a viewer scoped to just the
  // target's project (these keys flow into configNames/fieldCounts below).
  const composerRootKeys = [
    ...new Set(
      allConfigs
        .filter(
          (c) =>
            c.key !== config.key &&
            (c.extends ?? []).includes(config.key) &&
            context.permissions.canReadSingleProjectResource(c.project),
        )
        .map((c) => getConfigSpineRootKey(c.key, byKey)),
    ),
  ].filter((rk) => rk !== spineRootKey);

  // buildSpineLineage already drops nodes the caller can't read (a family's
  // spine subtree can span projects), so the expanded contents are safe.
  const composerFamilies = composerRootKeys.map((rootKey) => ({
    rootKey,
    lineage: buildSpineLineage(rootKey),
  }));

  // Own-value field count + display name, keyed by config key, so the lineage
  // tree can label/count mixin rows (mixins usually live outside this config's
  // family, so they aren't present as lineage nodes). Scoped to the keys the
  // returned trees actually reference (lineage/composer nodes + their mixins) —
  // NOT every config org-wide, which would leak names/keys across projects.
  const referencedKeys = new Set<string>([config.key]);
  for (const fam of [{ lineage }, ...composerFamilies]) {
    for (const node of fam.lineage) {
      referencedKeys.add(node.key);
      if (node.parentKey) referencedKeys.add(node.parentKey);
      (node.extendsKeys ?? []).forEach((k) => referencedKeys.add(k));
    }
  }
  const fieldCounts: Record<string, number> = {};
  const configNames: Record<string, string> = {};
  const archivedByKey: Record<string, boolean> = {};
  // Family members with an open draft, so the page can flag them.
  const openDraftIds = new Set(
    await context.models.revisions.getOpenRevisionTargetIds("config"),
  );
  const draftByKey: Record<string, boolean> = {};
  for (const key of referencedKeys) {
    const c = byKey.get(key);
    if (!c) continue;
    // A node's mixin keys (extendsKeys) aren't spine nodes, so buildSpineLineage
    // doesn't filter them — a readable node can reference a mixin in a project
    // the caller can't read. Gate the map so that mixin's name/count don't leak.
    if (!context.permissions.canReadSingleProjectResource(c.project)) continue;
    fieldCounts[c.key] = liveFieldCount(c);
    configNames[c.key] = c.name;
    if (c.archived) archivedByKey[c.key] = true;
    if (openDraftIds.has(c.id)) draftByKey[c.key] = true;
  }

  return res.status(200).json({
    status: 200,
    config,
    chain,
    effectiveSchema,
    extensible,
    fields,
    lineage,
    composerFamilies,
    fieldCounts,
    configNames,
    archivedByKey,
    servedKeys,
    draftByKey,
    constants,
  });
};

export const postConfig = async (
  req: AuthRequest<PostConfigBody>,
  res: Response<{ status: 200; config: ConfigInterface }>,
) => {
  const context = getContextFromReq(req);
  const body = req.body;

  // Check create permission BEFORE probing project existence so the endpoint
  // can't be used as an existence oracle (the model's canCreate enforces it too).
  if (
    !context.permissions.canCreateConfig({ project: body.project || undefined })
  ) {
    context.permissions.throwPermissionError();
  }
  // Flavors attached at creation are a publish into their environments — the
  // same footprint gate the scoped-overrides update path enforces.
  assertCanCreateConfigInState(context, {
    project: body.project || undefined,
    scopedOverrides: body.scopedOverrides,
  });

  // Configs are a premium feature, gated on creation only — existing configs
  // stay editable/deletable after a license lapses (err permissive).
  if (!context.hasPremiumFeature("feature-configs")) {
    throw new PlanDoesNotAllowError(
      "Creating Configs requires a plan that includes Configs.",
    );
  }

  if (body.project) {
    await context.models.projects.ensureProjectsExist([body.project]);
  }

  // Config values are JSON objects (empty is allowed). Lineage is expressed via
  // `parent`/`extends`, so a `@config:` ref in the value is rejected.
  validateResolvableValue({
    type: "json",
    value: body.value ?? "",
    refSource: "config",
  });

  // Cycle rejection is enforced in ConfigModel (covers every write path).

  // Config keys are unique within the config namespace (a constant may share the
  // key — `@config:foo` and `@const:foo` are distinct).
  await assertKeyAvailable(context, body.key, "config");

  // Inheritance lives on `parent` (spine) + `extends` (mixins); never in value.
  const parent = body.parent || "";
  const extendsKeys = body.extends;

  // A child created under a base can't re-declare an inherited field ("base
  // wins"): identical re-declarations are stripped up front (the editor
  // pre-blocks and previews these client-side); differing ones are rejected —
  // a strip can't preserve their intent.
  // Before anything reads the bases' schemas.
  await context.models.configs.assertBasesKnown(
    { key: body.key, parent: parent || undefined, extends: extendsKeys },
    [],
  );
  const { schema: normalizedSchema, conflicting } =
    await context.models.configs.normalizeSchemaAgainstAncestors(
      {
        key: body.key,
        parent: parent || undefined,
        extends: extendsKeys,
        value: body.value,
      },
      body.schema,
    );
  if (conflicting.length) {
    throw new BadRequestError(formatAncestorFieldConflictMessage(conflicting));
  }

  // Validate the value against its schema (incl. cross-field invariants) and run
  // customer validateConfig hooks — same as the REST create path, so a config
  // saved from the UI can't persist a value that violates its own schema.
  const storedValue = stripConfigExtends(body.value);
  const createLeaf = {
    key: body.key,
    name: body.name,
    value: storedValue,
    schema: normalizedSchema,
    parent: parent || undefined,
    extends: extendsKeys,
    extensible: body.extensible,
  };
  await assertConfigValueValid(context, createLeaf, { value: storedValue });
  // Creation goes live immediately, so also enforce required fields +
  // cross-field invariants (the publish-time checks).
  await assertConfigValueValidForCreate(context, createLeaf, {
    value: storedValue,
  });
  await runValidateConfigHooks({
    context,
    config: {
      key: body.key,
      name: body.name,
      project: body.project || "",
      value: storedValue,
      schema: normalizedSchema,
      parent: parent || undefined,
      extends: extendsKeys,
      extensible: body.extensible,
    },
    original: null,
  });

  // Seed the per-config experiment guard from the org default (a concrete
  // per-config flag, so later changing the org default doesn't retroactively
  // affect existing configs). An explicit body value wins.
  const experimentGuard =
    body.experimentGuard ??
    context.org.settings?.configExperimentGuardDefault ??
    false;

  await assertScopedOverridesValid(context, {
    key: body.key,
    project: body.project || "",
    scopedOverrides: body.scopedOverrides,
  });

  // Permission is enforced by the model's canCreate.
  const config = await context.models.configs.create({
    key: body.key,
    name: body.name,
    owner: body.owner || context.userId,
    parent: parent || undefined,
    extends: extendsKeys,
    value: storedValue,
    scopedOverrides: body.scopedOverrides,
    description: body.description,
    project: body.project,
    schema: normalizedSchema,
    extensible: body.extensible,
    experimentGuard,
  });

  // Backfill an initial "live" revision so the history view has a baseline.
  await ensureLiveRevisionExists(
    context,
    "config",
    config as unknown as RevisionEntityArg,
  );

  // Stamp the scopedConfig marker on any flavors this base selects at creation.
  if (body.scopedOverrides?.length) {
    await syncScopedConfigMarkers(
      context,
      config.key,
      [],
      body.scopedOverrides,
    );
  }

  return res.status(200).json({ status: 200, config });
};

type PutConfigRequest = AuthRequest<
  PutConfigBody,
  { id: string },
  {
    bypassApproval?: string;
    autoPublish?: string;
    revisionId?: string;
    forceCreateRevision?: string;
    title?: string;
    comment?: string;
    revertedFrom?: string;
  }
>;

type PutConfigResponse =
  | { status: 200; requiresApproval?: false; revision?: Revision }
  | { status: 202; requiresApproval: boolean; revision: Revision };

type ValuePropertyOp =
  | { property: string; remove: false; value: unknown }
  | { property: string; remove: true };

type PutConfigPropertyRequest = AuthRequest<
  { property: string; value?: unknown },
  { id: string },
  PutConfigRequest["query"]
>;

type DeleteConfigPropertyRequest = AuthRequest<
  { property: string },
  { id: string },
  PutConfigRequest["query"]
>;

// The draft a write goes into, or null when it lands on live: a publish-now
// request ignores a named draft, so that draft must not shape the checks.
const loadTargetDraft = async (
  context: ReqContext,
  existing: ConfigInterface,
  query: PutConfigRequest["query"],
): Promise<Revision | null> => {
  const { revisionId, bypassApproval, autoPublish } = query;
  if (!revisionId || bypassApproval === "1" || autoPublish === "1") return null;
  const revision = await context.models.revisions.getByIdReadable(revisionId);
  if (!revision) return context.throwNotFoundError("Revision not found");
  if (revision.target.type !== "config" || revision.target.id !== existing.id) {
    throw new BadRequestError("Revision does not belong to this Config");
  }
  return revision;
};

// The value a property write starts from: the draft's, or live's.
const resolveConfigOwnValue = async (
  context: ReqContext,
  existing: ConfigInterface,
  query: PutConfigRequest["query"],
): Promise<string | undefined> => {
  const draft = await loadTargetDraft(context, existing, query);
  return draft ? configDraftContent(existing, draft).value : existing.value;
};

// buildPatchOps drops null, but a null schema is a clear the draft must carry.
const configPatchOps = (
  changes: Record<string, unknown>,
): JsonPatchOperation[] => [
  ...buildPatchOps(changes),
  ...(changes.schema === null
    ? [{ op: "replace" as const, path: "/schema", value: null }]
    : []),
];

// Property-scoped writes, mirroring PUT/DELETE /configs-revisions/:key/:version/property.
// Both delegate to writeConfig, so permissions, validation, revisions and events
// stay identical to a whole-value write.
export const putConfigProperty = async (
  req: PutConfigPropertyRequest,
  res: Response<PutConfigResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);
  const existing = await context.models.configs.getById(req.params.id);
  if (!existing) {
    return context.throwNotFoundError("Config not found");
  }
  const current = await resolveConfigOwnValue(context, existing, req.query);
  // Read before the body is swapped below: `delegated` is the same request.
  const { property, value: propertyValue } = req.body;
  const value = setOwnValueProperty(current, property, propertyValue);
  const delegated = req as unknown as PutConfigRequest;
  delegated.body = { value };
  return writeConfig(delegated, res, {
    property,
    remove: false,
    value: propertyValue,
  });
};

export const deleteConfigProperty = async (
  req: DeleteConfigPropertyRequest,
  res: Response<PutConfigResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);
  const existing = await context.models.configs.getById(req.params.id);
  if (!existing) {
    return context.throwNotFoundError("Config not found");
  }
  const current = await resolveConfigOwnValue(context, existing, req.query);
  const { property } = req.body;
  const { value, existed } = removeOwnValueProperty(current, property);
  if (!existed) {
    return context.throwNotFoundError(
      `No property "${property}" set on this config`,
    );
  }
  const delegated = req as unknown as PutConfigRequest;
  delegated.body = { value };
  return writeConfig(delegated, res, { property, remove: true });
};

// All edits flow through the revision system (same approval model as constants):
// merged immediately when approval isn't required, else stored as a draft.
// Two parameters only: Express passes `next` third, which must never be read as
// a property op.
export const putConfig = (
  req: PutConfigRequest,
  res: Response<PutConfigResponse | ApiErrorResponse>,
) => writeConfig(req, res);

const writeConfig = async (
  req: PutConfigRequest,
  res: Response<PutConfigResponse | ApiErrorResponse>,
  // Set by the property endpoints: lets the revision write recompute the value
  // from the row it is writing, so a CAS retry can't replay a stale value.
  valuePropertyOp?: ValuePropertyOp,
) => {
  const context = getContextFromReq(req);
  const { org } = context;
  const {
    name,
    owner,
    parent,
    value,
    description,
    project,
    archived,
    schema,
    extensible,
    renderProjections,
  } = req.body;
  const extendsKeys = req.body.extends;
  const { id } = req.params;

  // Inheritance lives on `parent` (spine) + `extends` (mixins); strip any stray
  // `$extends` from the value (a `@config:` there is rejected upstream).
  const normalizedValue =
    typeof value !== "undefined" ? stripConfigExtends(value) : undefined;
  const incomingParent = parent;

  const existing = await context.models.configs.getById(id);
  if (!existing) {
    return context.throwNotFoundError("Config not found");
  }

  // A request that touches nothing but `archived` is a pure archive/unarchive
  // (what the archive modal sends), and rides its landing authority alone —
  // a delete-only role can take a Config out of service without edit rights.
  const archiveOnlyRequest =
    typeof archived === "boolean" &&
    Object.keys(req.body).every(
      (k) => k === "archived" || k === "ignoreWarnings",
    );
  const canLandArchive =
    archiveOnlyRequest &&
    !!archived !== !!existing.archived &&
    canLandArchivedState({
      permissions: context.permissions,
      model: "config",
      entity: existing,
      archived: !!archived,
      // Serve footprint — the SAME helper the adapter's archive arm uses. The
      // scoped list is empty for a base Config, and an empty footprint skips the
      // environment check rather than narrowing it.
      environments: archiveServeFootprint(
        context,
        existing,
        configPublishEnvironments(context, existing),
      ),
    });

  // A write into a draft is diffed against the draft's own content, so
  // unchanged fields aren't re-proposed, and judged against what that draft
  // would publish, the same state the publish checks see.
  const revisionId = req.query.revisionId;
  const targetRevision = await loadTargetDraft(context, existing, req.query);
  const comparisonBase = targetRevision
    ? configDraftContent(existing, targetRevision)
    : existing;
  const draftState = targetRevision
    ? configDraftState(existing, targetRevision)
    : existing;
  // Writing `archived` into a PINNED revision is a write into someone
  // else's draft: it makes that draft delete-class, so its author — a
  // publisher without delete — could no longer publish their own work.
  // `archiveOnlyRequest` inspects only the body, so it does not cover
  // this query-param path.
  if (
    targetRevision &&
    typeof archived === "boolean" &&
    !canWriteArchiveIntoDraft({
      permissions: context.permissions,
      model: "config",
      entity: existing,
      revision: targetRevision,
      userId: context.userId,
    })
  ) {
    context.permissions.throwPermissionError();
  }

  // The destination of a move. A draft may already carry one: editing it
  // without naming `project` again still authors content bound for that pending
  // destination, so resolve from the draft's patched state rather than this
  // request alone — otherwise a draft moving A→B checks A on both sides.
  const destinationProject =
    project ?? draftState.project ?? existing.project ?? "";

  // Both sides: authoring rights where it lives now, and where it would land.
  const canDraftEntity =
    context.permissions.canRevisionAction(
      "config",
      "draft",
      existing,
      NO_ENVIRONMENT_BINDING,
    ) &&
    holdsMoveDestination({
      permissions: context.permissions,
      model: "config",
      action: "draft",
      existing,
      proposed: { ...existing, project: destinationProject },
    });

  // Restoring a previously-published revision is its own atom, so a revert-only
  // role (no draft authority) still gets in when the request names a revert
  // target. What it may then WRITE is narrowed to a pure restoration below, so
  // this cannot be used to author arbitrary drafts.
  const revertedFrom = req.query.revertedFrom;
  const canRideRevert =
    !!revertedFrom &&
    context.permissions.canRevisionAction(
      "config",
      "revert",
      existing,
      // Staging is project-scoped; landing rechecks the revert footprint.
      NO_ENVIRONMENT_BINDING,
    );

  if (!canLandArchive && !canDraftEntity && !canRideRevert) {
    context.permissions.throwPermissionError();
  }

  // Config values are JSON objects (empty is allowed). Lineage is set via
  // `parent`/`extends`, so a `@config:` ref in the value is rejected.
  if (typeof value !== "undefined") {
    validateResolvableValue({ type: "json", value, refSource: "config" });
  }

  // Cycle rejection is enforced in ConfigModel (covers every write path).

  // null/undefined means "field wasn't intentionally changed".
  const hasChanged = (newVal: unknown, oldVal: unknown): boolean => {
    if ((newVal ?? null) === null) return false;
    if ((oldVal ?? null) === null) return true;
    return !isEqual(newVal, oldVal);
  };

  const fieldsToUpdate: Partial<ConfigInterface> = {};
  if (typeof name !== "undefined" && hasChanged(name, comparisonBase.name)) {
    fieldsToUpdate.name = name;
  }
  if (typeof owner !== "undefined" && hasChanged(owner, comparisonBase.owner)) {
    fieldsToUpdate.owner = owner;
  }
  if (
    incomingParent !== undefined &&
    (incomingParent || "") !== (comparisonBase.parent || "")
  ) {
    // Persist a clear as "" (not null/undefined): buildPatchOps drops null/
    // undefined, which would silently no-op the clear and skip the schema
    // re-normalization that a lineage change requires.
    fieldsToUpdate.parent = incomingParent || "";
  }
  if (
    extendsKeys !== undefined &&
    !isEqual(extendsKeys, comparisonBase.extends ?? [])
  ) {
    // Store the array as-is (including `[]` to clear all mixins). An empty
    // array — not `undefined` — is the canonical "no mixins" value: `undefined`
    // is dropped by buildPatchOps/the update layer, so it would silently no-op
    // the clear.
    fieldsToUpdate.extends = extendsKeys;
  }
  if (hasChanged(normalizedValue, comparisonBase.value)) {
    fieldsToUpdate.value = normalizedValue;
  }
  // `scopedOverrides` is NOT handled here — it writes immediately via
  // PUT /configs/:id/scoped-overrides (setConfigScopedOverrides), never through
  // this revision flow. Any value in the body is ignored.
  if (hasChanged(description, comparisonBase.description)) {
    fieldsToUpdate.description = description;
  }
  if (hasChanged(project, comparisonBase.project)) {
    if (project) {
      await context.models.projects.ensureProjectsExist([project]);
    }
    fieldsToUpdate.project = project;
  }
  if (hasChanged(archived, comparisonBase.archived)) {
    // Gate only live-state transitions.
    if (!!archived !== !!existing.archived) {
      const canLand = canLandArchivedState({
        permissions: context.permissions,
        model: "config",
        entity: existing,
        archived: !!archived,
        environments: archiveServeFootprint(
          context,
          existing,
          configPublishEnvironments(context, existing),
        ),
      });
      const canStage =
        canLand ||
        canStageArchiveDraft({
          permissions: context.permissions,
          model: "config",
          entity: existing,
          archived: !!archived,
        });
      if (!canStage) {
        context.permissions.throwPermissionError();
      }
    }
    fieldsToUpdate.archived = archived;
  }
  // `schema` (config field definitions) is a content change like `value`.
  //
  // An explicit `null` CLEARS it, which `hasChanged` cannot express (nullish
  // reads as "not intentionally changed"). Handled ahead of it, with the same
  // null-as-clear rule as `postConfigRevisionRevert`.
  if (schema === null) {
    if ((comparisonBase.schema ?? null) !== null) {
      fieldsToUpdate.schema = null as unknown as typeof fieldsToUpdate.schema;
    }
  } else if (hasChanged(schema, comparisonBase.schema)) {
    fieldsToUpdate.schema = schema;
  }
  if (extensible !== undefined && extensible !== comparisonBase.extensible) {
    fieldsToUpdate.extensible = extensible;
  }
  // Per-source render projections. `{}` is a meaningful value (clears the last
  // projection), so compare with isEqual rather than the null-coalescing helper.
  if (
    renderProjections !== undefined &&
    !isEqual(renderProjections, comparisonBase.renderProjections ?? {})
  ) {
    fieldsToUpdate.renderProjections = renderProjections;
  }

  // Enforce "base wins": never let a child config persist a schema field whose
  // key a published ancestor already owns — an identical re-declaration strips
  // silently (the editor pre-blocks these and previews the strip client-side);
  // a contract-DIFFERING one is rejected, since a strip can't preserve its
  // intent. A lineage change (parent/extends) shifts which keys the bases own,
  // so re-normalize the config's own schema even when the caller didn't send
  // one. The publish path (adapter) re-runs this against ancestors-at-publish;
  // doing it here keeps drafts honest too.
  const lineageChanged =
    fieldsToUpdate.parent !== undefined || "extends" in fieldsToUpdate;
  if (lineageChanged) {
    await context.models.configs.assertValidLineage(
      { ...draftState, ...fieldsToUpdate } as ConfigInterface,
      getConfigBaseKeys(existing),
    );
  }
  // `in`, not `??`: an explicit null is a CLEAR and must not fall through to
  // the stored schema — otherwise a revert that clears the schema AND changes
  // lineage in one request would normalize `existing.schema` against the new
  // ancestors and write the remnant back. Same basis as
  // `postConfigRevisionRevert`; see `configSchemaNormalize.test.ts`.
  const schemaToNormalize =
    "schema" in fieldsToUpdate ? fieldsToUpdate.schema : draftState.schema;
  if ((fieldsToUpdate.schema || lineageChanged) && schemaToNormalize) {
    const { schema: normalized, conflicting } =
      await context.models.configs.normalizeSchemaAgainstAncestors(
        {
          key: existing.key,
          parent: fieldsToUpdate.parent ?? draftState.parent,
          extends: extendsKeys ?? draftState.extends,
          value: fieldsToUpdate.value ?? draftState.value,
        },
        schemaToNormalize,
      );
    if (conflicting.length) {
      throw new BadRequestError(
        formatAncestorFieldConflictMessage(conflicting),
      );
    }
    // Stage a schema write if normalization changed the schema we were about to
    // persist (the sent schema or the existing one) — not vs. `existing.schema`,
    // which would skip persisting a normalized form of a freshly-sent schema.
    if (!isEqual(normalized, schemaToNormalize)) {
      fieldsToUpdate.schema = normalized;
    }
  }

  // Soft-warn (bypassably) on the archive transition when the config still has
  // live dependents (references or lineage children inheriting from it).
  if (fieldsToUpdate.archived === true && !comparisonBase.archived) {
    await assertConfigArchiveDependentsGuard(
      context,
      {
        id: existing.id,
        key: existing.key,
        project: existing.project,
        value: existing.value,
        parent: existing.parent,
        extends: existing.extends,
      },
      { armed: false },
    );
  }

  // The state this write leaves behind (the draft's when writing into one), so
  // a value is judged against the schema it is staged with, not live's.
  const proposed = { ...draftState, ...fieldsToUpdate } as ConfigInterface;
  const proposedLeaf = configValidationLeaf(proposed);
  const proposedValues = {
    value: proposed.value,
  };
  const valueAffectingChange =
    fieldsToUpdate.value !== undefined ||
    configChangeReachesDescendants(fieldsToUpdate);

  const forceCreateRevision = req.query.forceCreateRevision === "1";
  const bypassApproval = req.query.bypassApproval === "1";
  const autoPublish = req.query.autoPublish === "1";
  const title = req.query.title;
  // Sent by the shared RevertModal for all three entities.
  const comment = req.query.comment;

  const wantsDraft = !!revisionId || forceCreateRevision;
  const wantsMerge = bypassApproval || autoPublish || !wantsDraft;

  if (
    Object.keys(fieldsToUpdate).length === 0 &&
    !forceCreateRevision &&
    !bypassApproval &&
    !autoPublish
  ) {
    return res.status(200).json({ status: 200 });
  }

  // Customer validateConfig hooks gate updates too (matching the feature
  // analog and the create path); `original` carries the stored state so
  // incremental hooks can diff.
  await runValidateConfigHooks({
    context,
    config: {
      key: proposed.key,
      name: proposed.name,
      project: proposed.project || "",
      value: proposed.value,
      schema: proposed.schema,
      parent: proposed.parent || undefined,
      extends: proposed.extends,
      extensible: proposed.extensible,
    },
    original: {
      key: existing.key,
      name: existing.name,
      project: existing.project || "",
      value: existing.value,
      schema: existing.schema,
      parent: existing.parent || undefined,
      extends: existing.extends,
      extensible: existing.extensible,
    },
  });

  await ensureLiveRevisionExists(
    context,
    "config",
    existing as unknown as RevisionEntityArg,
  );

  const patchOps = configPatchOps(fieldsToUpdate as Record<string, unknown>);

  // Resolved once (only for a request that names a revert target) and consulted
  // by both the write-narrowing check and the landing gate below.
  const pureRevertPatch = revertedFrom
    ? await isPureRevertPatch(context, {
        revertedFrom,
        entityType: "config",
        entityId: existing.id,
        patchOps,
      })
    : false;

  // A caller who got in on revert authority alone may only write a revision that
  // purely restores the named published revision — draft or publish alike. The
  // change set comes from the caller's body, so a valid `revertedFrom` id must
  // never be able to front arbitrary values.
  if (!canLandArchive && !canDraftEntity && !pureRevertPatch) {
    context.permissions.throwPermissionError();
  }

  // Configs inherit the feature `requireReviews` settings (same as constants).
  // An env-scoped flavor's value change only needs review when its environments
  // fall in a review rule's scope — same logic as the revision adapter.
  const approvalRequired = configRequiresReview(
    { project: existing.project },
    getConstantRevisionChange(existing, patchOps),
    existing.scopedConfig ? (existing.scopedConfig.environments ?? []) : null,
    org.settings,
  );

  // Block publishing past a locked config's pinned revision (creating/editing
  // drafts stays allowed). Guard before creating or claiming a merge so a blocked
  // publish leaves nothing behind. Unlock (FlagsBypassApprovals) to publish.
  const willPublish =
    wantsMerge && (!approvalRequired || bypassApproval || autoPublish);
  const draftWrite = (draft: ArmableRevision | null) =>
    willPublish ? undefined : { draft };
  if (valueAffectingChange) {
    await assertConfigValueValid(
      context,
      proposedLeaf,
      proposedValues,
      draftWrite(targetRevision),
    );
  }
  if (willPublish) {
    // Landing a move takes publish in the destination too.
    if (
      !holdsMoveDestination({
        permissions: context.permissions,
        model: "config",
        action: "publish",
        existing,
        proposed: { ...existing, project: destinationProject },
        environments: configPublishEnvironments(context, existing),
      })
    ) {
      context.permissions.throwPermissionError();
    }
    // Landing a change live is publish-class, not edit-class. A pure archive
    // carries its own landing authority (checked above), so it's exempt here.
    // Revert authority lands one too, once the ops are proven pure (above).
    if (
      !canLandArchive &&
      !context.permissions.canRevisionAction(
        "config",
        "publish",
        existing,
        configPublishEnvironments(context, existing),
      ) &&
      !(
        pureRevertPatch &&
        context.permissions.canRevisionAction(
          "config",
          "revert",
          existing,
          configPublishEnvironments(context, existing),
        )
      )
    ) {
      context.permissions.throwPermissionError();
    }
    assertConfigNotLocked(existing);
  }

  const forceCreate = wantsMerge || forceCreateRevision;

  const canBypass = getAdapter("config").canBypassApproval(
    context,
    existing as unknown as Record<string, unknown>,
  );

  // bypassApproval is an explicit admin override — enforce it before the
  // revision is written, so a caller without the atom doesn't leave one behind.
  if (wantsMerge && bypassApproval && approvalRequired && !canBypass) {
    context.permissions.throwPermissionError();
  }
  if (willPublish && !canBypass) {
    await assertNoLockingScheduledDraft(context, {
      type: "config",
      id: existing.id,
    });
  }

  let revision = await createOrUpdateRevision(
    context,
    "config",
    existing as unknown as Record<string, unknown> & { id: string },
    valuePropertyOp
      ? async (row) => {
          if (!row) return patchOps;
          const shown = configDraftContent(existing, row).value;
          const nextValue = valuePropertyOp.remove
            ? removeOwnValueProperty(shown, valuePropertyOp.property).value
            : setOwnValueProperty(
                shown,
                valuePropertyOp.property,
                valuePropertyOp.value,
              );
          const strippedValue = stripConfigExtends(nextValue);
          // Validated here rather than against the value read before the write:
          // a CAS retry applies this property to newer content, and the schema
          // has to hold for the aggregate that actually lands.
          await assertConfigValueValid(
            context,
            configValidationLeaf(configDraftState(existing, row), {
              value: strippedValue,
            }),
            { value: strippedValue },
            draftWrite(row),
          );
          return configPatchOps({
            ...(fieldsToUpdate as Record<string, unknown>),
            value: strippedValue,
          });
        }
      : patchOps,
    {
      forceCreate,
      title,
      comment,
      revertedFrom,
      revisionId: targetRevision?.id,
    },
  );

  if (wantsMerge) {
    if (autoPublish && approvalRequired && !canBypass) {
      // A revert may auto-publish past review only when `revertedFrom` names a
      // genuine merged revision of THIS config AND the proposed changes actually
      // restore that revision's state. Validating the id alone isn't enough — the
      // change set comes from the caller's body, so a valid id could otherwise
      // front arbitrary values past review. Check per changed field (so a partial
      // revert still works), normalizing both sides via the adapter snapshot.
      const revertSource = revertedFrom
        ? await context.models.revisions.getById(revertedFrom)
        : null;
      let genuineRevert = false;
      if (
        isValidRevertBypass({
          revision: revertSource,
          entityType: "config",
          entityId: existing.id,
          revertsBypassApproval: !!org.settings?.revertsBypassApproval,
        }) &&
        revertSource
      ) {
        const revertAdapter = getAdapter("config");
        const targetSnap = revertAdapter.buildSnapshot(
          applyPatchToSnapshot(
            revertSource.target.snapshot as Record<string, unknown>,
            revertSource.target.proposedChanges,
          ),
        ) as Record<string, unknown>;
        const proposedSnap = revertAdapter.buildSnapshot(
          applyPatchToSnapshot(
            existing as unknown as Record<string, unknown>,
            patchOps,
          ),
        ) as Record<string, unknown>;
        genuineRevert = revertRestoresTargetSnapshot({
          changedFields: Object.keys(fieldsToUpdate),
          proposedSnapshot: proposedSnap,
          targetSnapshot: targetSnap,
        });
      }
      if (!genuineRevert) {
        context.permissions.throwPermissionError();
      }
    }

    const canImmediatelyMerge =
      !approvalRequired || bypassApproval || autoPublish;

    if (canImmediatelyMerge) {
      const isBypass = approvalRequired && bypassApproval;

      // Dry run BEFORE claiming the merge / writing the root: reject a publish
      // that would create an unresolvable sibling conflict at a descendant, so
      // nothing is persisted (vs. committing the root and then throwing from the
      // post-write cascade — see assertConfigDescendantsReconcilable for the
      // accepted residual race), then soft-warn when the change removes or
      // retypes fields descendants still use (?ignoreWarnings=true proceeds).
      if (configChangeReachesDescendants(fieldsToUpdate)) {
        const proposedRoot = {
          ...existing,
          ...fieldsToUpdate,
        } as ConfigInterface;
        if (configChangeReshapesFamily(fieldsToUpdate)) {
          await assertConfigDescendantsReconcilable(context, proposedRoot);
        }
        await assertConfigSchemaChangeSafeForDescendants(context, proposedRoot);
      }

      // Experiment guard (direct publish → armed:false). Skipped for a
      // metadata-only publish, which can't rewrite any served value. An
      // archive/unarchive flip is passed through so its ref-scrub schema-break
      // on dependents is modeled (mirrors the archive endpoint + adapter).
      if (configChangeAffectsServedValue(Object.keys(fieldsToUpdate))) {
        await assertConfigPublishGuards(
          context,
          existing,
          revision,
          { armed: false },
          proposedLeaf,
          "archived" in fieldsToUpdate ? !!fieldsToUpdate.archived : undefined,
        );
      }

      // Publish-time safety net (adds required-field enforcement on top of the
      // per-write conformance check): block publishing a value that doesn't
      // match the effective schema. Runs before the merge claim so nothing is
      // persisted on failure.
      await assertConfigValueValidForPublish(
        context,
        proposedLeaf,
        proposedValues,
        revision,
      );

      // Claim the merge first (CAS-guarded) so a concurrent discard can't orphan
      // a half-applied change; reopen if the live write then fails.
      // Kept for compensation: the claim overwrites `revision` with the merged row.
      const priorRevision = revision;
      revision = await context.models.revisions.merge(
        revision.id,
        context.userId,
        { bypass: isBypass },
      );

      let landedDoc: Record<string, unknown> | null = null;
      // Descendant writes the cascade makes on this landing's behalf. Put back AFTER
      // the root — a descendant restored while the root still declares the field is
      // re-stripped by ancestor normalization, silently reporting success.
      const cascadeWrites: {
        before: Record<string, unknown> & { id: string };
        written: Record<string, unknown>;
      }[] = [];
      try {
        // Guarded on the pre-image: the merge claim above guards the REVISION,
        // not the entity; a lost race reopens the revision below (retryable
        // 409). The write reports its landed doc so a failure AFTER it — the
        // cascade — can put live state back, not just un-merge.
        await runGuardedWrite("config", existing.id, () =>
          context.models.configs.updateIfUnchanged(
            existing,
            fieldsToUpdate as Parameters<
              typeof context.models.configs.update
            >[1],
            undefined,
            {
              onWritten: (doc: unknown) => {
                landedDoc = doc as Record<string, unknown>;
              },
            },
          ),
        );
        // A schema/lineage change can introduce a field a descendant already
        // declares; cascade "base wins" down the subtree (system-normalized live
        // writes). Kept inside the try so a cascade failure reopens the revision
        // too — otherwise the revision stays "merged", the webhook never fires,
        // and the caller sees a 500 for a publish that half-happened.
        if (configChangeReshapesFamily(fieldsToUpdate)) {
          await reconcileConfigDescendants(context, existing.key, (w) =>
            cascadeWrites.push({
              before: w.before as unknown as Record<string, unknown> & {
                id: string;
              },
              written: w.written,
            }),
          );
        }
      } catch (e) {
        try {
          // Live back first, then un-merge — ordering and guards live in
          // `compensateFailedLanding`.
          await compensateFailedLanding({
            context,
            entityType: "config",
            entity: existing as unknown as Record<string, unknown> & {
              id: string;
            },
            persisted: landedDoc,
            changes: fieldsToUpdate as Record<string, unknown>,
            cascade: cascadeWrites,
            unmerge: () =>
              context.models.revisions.reopenAfterFailedApply(
                revision.id,
                context.userId,
                priorRevision,
                revision.dateUpdated,
              ),
          });
        } catch {
          // ignore — surface the original update error
        }
        throw e;
      }

      // A revert that lands is ALSO a publish, so it owes both — `reverted`
      // names what happened, `published` is the lifecycle event subscribers
      // mirror state from.
      await dispatchConfigRevisionEvent(context, revision, {
        type: "published",
      });
      if (revision.revertedFrom) {
        await dispatchConfigRevisionEvent(context, revision, {
          type: "reverted",
        });
      }

      return res.status(200).json({ status: 200, revision });
    }
  }

  // Draft path (approval required, no immediate merge). Fire created/updated so
  // the draft lifecycle is observable via webhooks even from the internal UI.
  const updatedExisting = !!targetRevision;
  await dispatchConfigRevisionEvent(
    context,
    revision,
    updatedExisting ? { type: "updated" } : { type: "created" },
  );

  return res.status(202).json({
    status: 202,
    requiresApproval: approvalRequired,
    revision,
  });
};

export const deleteConfig = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{ status: 200 }>,
) => {
  const context = getContextFromReq(req);
  const existing = await context.models.configs.getById(req.params.id);
  if (!existing) {
    return context.throwNotFoundError("Config not found");
  }
  // Check delete permission before the (DB-scanning) dependency assertion, so a
  // reader without manage access gets a clean 403 rather than a dependency error.
  if (
    !context.permissions.canDeleteConfig(
      existing,
      // Archived (enforced below), so it is serving nothing anywhere — same
      // reading of an archived entity's footprint that features and constants
      // take. A live config still answers for the environments it scopes to.
      existing.archived
        ? NO_ENVIRONMENT_BINDING
        : configPublishEnvironments(context, existing),
    )
  ) {
    context.permissions.throwPermissionError();
  }
  // A locked config is frozen at its published revision; deleting it would
  // destroy that pinned revision. Refuse, matching the REST delete endpoint
  // (lock removal is separately gated behind FlagsBypassApprovals).
  assertConfigNotLocked(existing);
  // Require the config to be archived first (mirrors constants): archive is
  // reversible and flows through approvals; delete isn't.
  if (!existing.archived) {
    throw new Error("Config must be archived before it can be deleted");
  }
  // A config others inherit from can't be deleted — it would dangle their
  // parent pointer.
  await assertConfigDeletable(context, existing);
  await context.models.configs.delete(existing);
  return res.status(200).json({ status: 200 });
};

// Freeze the config at its current published revision. Locking takes publish
// authority — it changes what the live config does (the asymmetry: unlocking
// needs the elevated bypass). The lock lives outside the revision merge
// allowlist, so write it directly after the auth check.
export const lockConfig = async (
  req: AuthRequest<{ reason?: string }, { id: string }>,
  res: Response<{ status: 200; config: ConfigInterface }>,
) => {
  const context = getContextFromReq(req);
  const config = await context.models.configs.getById(req.params.id);
  if (!config) {
    return context.throwNotFoundError("Config not found");
  }
  if (
    !context.permissions.canRevisionAction(
      "config",
      "publish",
      config,
      configPublishEnvironments(context, config),
    )
  ) {
    context.permissions.throwPermissionError();
  }

  // Idempotent: keep the existing pin if already locked.
  let result = config;
  if (!config.lock) {
    const { revisionId, version } = await resolveConfigLockTarget(
      context,
      config,
    );
    result = await context.models.configs.dangerousUpdateBypassPermission(
      config,
      {
        lock: {
          revisionId,
          version,
          lockedBy: context.userId,
          dateLocked: new Date(),
          ...(req.body?.reason ? { reason: req.body.reason } : {}),
        },
      },
    );
  }
  return res.status(200).json({ status: 200, config: result });
};

// Clear the lock so changes can be published again. Requires the elevated
// FlagsBypassApprovals permission — the same trust that skips the review queue.
export const unlockConfig = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{ status: 200; config: ConfigInterface }>,
) => {
  const context = getContextFromReq(req);
  const config = await context.models.configs.getById(req.params.id);
  if (!config) {
    return context.throwNotFoundError("Config not found");
  }
  if (
    !context.permissions.canBypassFlagApprovalChecks(
      {
        project: config.project || "",
      },
      "config",
    )
  ) {
    context.permissions.throwPermissionError();
  }

  // `null` clears the lock (a `$set`, since updates can't `$unset`).
  let result = config;
  if (config.lock) {
    result = await context.models.configs.dangerousUpdateBypassPermission(
      config,
      { lock: null },
    );
  }
  return res.status(200).json({ status: 200, config: result });
};

// Toggle the per-config experiment guard. Asymmetric like lock/unlock: turning it
// ON takes publish authority, turning it OFF (removing a protection) needs the
// elevated FlagsBypassApprovals. The flag lives outside the revision merge
// allowlist, so it's written directly after the auth check.
export const setConfigExperimentGuard = async (
  req: AuthRequest<{ enabled: boolean }, { id: string }>,
  res: Response<{ status: 200; config: ConfigInterface }>,
) => {
  const context = getContextFromReq(req);
  const config = await context.models.configs.getById(req.params.id);
  if (!config) {
    return context.throwNotFoundError("Config not found");
  }
  const enabled = !!req.body?.enabled;

  if (enabled) {
    if (
      !context.permissions.canRevisionAction(
        "config",
        "publish",
        config,
        configPublishEnvironments(context, config),
      )
    ) {
      context.permissions.throwPermissionError();
    }
  } else if (
    !context.permissions.canBypassFlagApprovalChecks(
      {
        project: config.project || "",
      },
      "config",
    )
  ) {
    context.permissions.throwPermissionError();
  }

  // Idempotent; the BaseModel update emits the audit-log entry.
  let result = config;
  if (!!config.experimentGuard !== enabled) {
    // A locked config is frozen — its protections included. Unlock first
    // (same permission as turning the guard off) to change the guard.
    assertConfigNotLocked(config);
    result = await context.models.configs.dangerousUpdateBypassPermission(
      config,
      { experimentGuard: enabled },
    );
  }
  return res.status(200).json({ status: 200, config: result });
};

// The env/project variant selection writes IMMEDIATELY (like lock/
// experimentGuard), never through the revision flow — keeping it live is what
// lets the env-tab UI resolve the family from any view. Attaching an
// empty-patch flavor changes no served value; changes involving value-bearing
// flavors DO, so they're gated below (approval + experiment guard) on top of
// the structural validity checks. afterUpdate refreshes affected SDK payloads.
export const setConfigScopedOverrides = async (
  req: AuthRequest<{ scopedOverrides: ScopedOverrideEntry[] }, { id: string }>,
  res: Response<{ status: 200; config: ConfigInterface }>,
) => {
  const context = getContextFromReq(req);
  const config = await context.models.configs.getById(req.params.id);
  if (!config) {
    return context.throwNotFoundError("Config not found");
  }
  const scopedOverrides = req.body?.scopedOverrides ?? [];
  // Measured over the current AND proposed entries, matching the REST route.
  // The base config that OWNS overrides declares no scope, so its own
  // `configPublishEnvironments` footprint is empty and would skip the
  // environment check — letting a dev-limited publisher attach a production
  // flavor. This write bypasses model permissions, so this gate is the only one.
  if (
    !context.permissions.canRevisionAction(
      "config",
      "publish",
      config,
      scopedOverridesFootprint({
        current: config.scopedOverrides,
        proposed: scopedOverrides,
        allEnvironments: getEnvironmentIdsFromOrg(context.org),
      }),
    )
  ) {
    context.permissions.throwPermissionError();
  }
  // A locked config is frozen at its pinned revision; attaching/reordering a
  // flavor is value-affecting (it changes what resolves per env), so it must not
  // bypass the lock. Unlock first to change overrides.
  assertConfigNotLocked(config);
  await assertScopedOverridesValid(
    context,
    { key: config.key, project: config.project, scopedOverrides },
    config.scopedOverrides ?? [],
  );
  await assertScopedOverridesChangeAllowed(
    context,
    config,
    config.scopedOverrides ?? [],
    scopedOverrides,
  );
  await assertScopedOverridesExperimentGuard(
    context,
    config,
    config.scopedOverrides ?? [],
    scopedOverrides,
  );
  const result = await context.models.configs.dangerousUpdateBypassPermission(
    config,
    { scopedOverrides },
  );
  // Keep each flavor's self-describing `scopedConfig` marker in sync (immediate,
  // not revision-managed — same as the selection list itself).
  await syncScopedConfigMarkers(
    context,
    config.key,
    config.scopedOverrides ?? [],
    scopedOverrides,
  );
  return res.status(200).json({ status: 200, config: result });
};
