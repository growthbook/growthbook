import { difference, omit, pick, union } from "lodash";
import type {
  EventUser,
  SDKConnectionRevisionSnapshot,
} from "shared/validators";
import {
  CustomHookEntityType,
  CustomHookErrorDetail,
  CustomHookInterface,
  CustomHookType,
  FEATURE_HOOK_CONTEXT_ARGS,
  FeatureHookContextArg,
  HOOK_REVISION_FIELDS,
  customHookEntityNoun,
  eventUserIdentity,
  featureHookContextArgsUsed,
  hookEntityType,
  revisionActor,
  sdkConnectionHookArgs,
} from "shared/validators";
import {
  getConfigAncestorKeys,
  getConfigBaseKeys,
  getConfigSubtree,
  withConfigExtends,
} from "shared/util";
import { CONSTANT_EXTENDS_KEY } from "shared/constants";
import { bypassApprovalPermission, teamsForMember } from "shared/permissions";
import { coauthorIds, toHookReviewerVerdicts } from "shared/enterprise";
import {
  buildConstantValueMap,
  resolveConstantRefs,
} from "shared/sdk-versioning";
import { FeatureInterface } from "shared/types/feature";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import { ConfigInterface } from "shared/types/config";
import { ExperimentInterface } from "shared/types/experiment";
import { CustomHookError, SoftWarningError } from "back-end/src/util/errors";
import { IS_CLOUD } from "back-end/src/util/secrets";
import { logger } from "back-end/src/util/logger";
import { getEnvironmentIdsFromOrg } from "back-end/src/util/organization.util";
import { Context } from "back-end/src/models/BaseModel";
import {
  hookResultsToGates,
  type PublishGate,
} from "back-end/src/revisions/publishGates";
import {
  expandOrgMembers,
  getContextForAgendaJobByOrgObject,
} from "back-end/src/services/organizations";
import {
  configToResolvable,
  ResolvableValue,
} from "back-end/src/services/resolvableValues";
import {
  featureHookContextLoader,
  requestFeatureHookContextLoader,
  type FeatureHookState,
} from "./featureHookContext";
import type { SandboxEvalResult } from "./sandbox-core";
import { runInSandbox } from "./sandbox-pool";

// Custom hook orchestration; sandboxed JS runs in the child-process pool (sandbox-pool.ts).

export function customHooksActive(context: Context): boolean {
  return !IS_CLOUD && context.hasPremiumFeature("custom-hooks");
}

type HookCall = Parameters<typeof collectCustomHookResults>;

type FeatureHookSide = {
  args: Record<string, unknown>;
  state: FeatureHookState;
};

async function featureHookCall(
  context: Context,
  hookType: "validateFeature" | "validateFeatureRevision",
  feature: FeatureInterface,
  proposed: FeatureHookSide,
  original: FeatureHookSide | null,
): Promise<HookCall> {
  const call = (
    proposedArgs: Record<string, unknown>,
    originalArgs: Record<string, unknown> | undefined,
    hooks?: CustomHookInterface[],
  ): HookCall => [
    context,
    hookType,
    proposedArgs,
    feature.project,
    feature.id,
    originalArgs,
    undefined,
    hooks,
  ];
  if (!customHooksActive(context)) return call(proposed.args, original?.args);

  const adminContext = getContextForAgendaJobByOrgObject(context.org);
  const hooks = await adminContext.models.customHooks.getByHook(
    hookType,
    feature.project,
    feature.id,
  );
  const namedBy = (matching: CustomHookInterface[]): FeatureHookContextArg[] =>
    union(...matching.map((h) => featureHookContextArgsUsed(h.code)));
  const names = namedBy(hooks);
  if (!names.length) return call(proposed.args, original?.args, hooks);

  // A bulk publish reads the other items' proposed states through this.
  const load = requestFeatureHookContextLoader(
    context,
    feature.id,
    context.scanContextOverride ?? adminContext,
  );
  return call(
    { ...proposed.args, ...(await load(names, proposed.state)) },
    original
      ? {
          ...original.args,
          ...(await load(
            namedBy(hooks.filter((h) => h.incrementalChangesOnly)),
            original.state,
          )),
        }
      : undefined,
    hooks,
  );
}

// A hook receives only the context values its own code names.
const withNamedContext = (
  hook: CustomHookInterface,
  args: Record<string, unknown> | undefined,
) =>
  args &&
  omit(
    args,
    difference(
      FEATURE_HOOK_CONTEXT_ARGS,
      featureHookContextArgsUsed(hook.code),
    ),
  );

const validateFeatureHookCall = ({
  context,
  feature,
  original,
}: {
  context: Context;
  feature: FeatureInterface;
  original: FeatureInterface | null;
}) =>
  featureHookCall(
    context,
    "validateFeature",
    feature,
    { args: { feature }, state: feature },
    original && { args: { feature: original }, state: original },
  );

export async function runValidateFeatureHooks(
  input: Parameters<typeof validateFeatureHookCall>[0],
): Promise<void> {
  return _runCustomHooks(...(await validateFeatureHookCall(input)));
}

// For hooks that gate on team rather than identity.
// One member expansion per hook call. Still a member = user, else the actor
// the revision stored for that identity, such as a key that acted as itself.
async function memberDirectory(
  context: Context,
  revision: Parameters<typeof revisionActor>[0] = {},
) {
  const members = await expandOrgMembers(context.org.members ?? []);
  const byId = new Map(members.map((m) => [m.id, m]));
  return (userId: string) => {
    const stored = revisionActor(revision, userId);
    const user: EventUser = byId.has(userId)
      ? {
          type: "dashboard",
          id: userId,
          name: byId.get(userId)?.name || "",
          email: byId.get(userId)?.email || "",
        }
      : stored?.type === "api_key"
        ? stored
        : { type: "api_key", apiKey: userId };
    return {
      user,
      teams: teamsForMember(userId, context.org, context.teams ?? []),
    };
  };
}

// `coauthors` excludes the primary author, matching the product's wording.
async function hookAuthorship(
  context: Context,
  authorId: string | undefined,
  contributors: string[] | undefined,
  revision: Parameters<typeof revisionActor>[0],
) {
  const resolve = await memberDirectory(context, revision);
  return {
    author: authorId ? { userId: authorId, ...resolve(authorId) } : null,
    coauthors: coauthorIds(authorId, contributors).map((id) => ({
      userId: id,
      ...resolve(id),
    })),
  };
}

// Copied onto the args, never onto the stored revision — teams are current state.
// Feature reviews are STORED in the documented verdict shape ({ userId, user,
// status, ... }); adding teams here lands them where the config-revision hooks
// arrive via toHookReviewerVerdicts.
async function withHookRevisionContext<
  T extends
    | {
        reviews?: { userId: string }[];
        contributors?: string[];
        createdBy?: EventUser | null;
      }
    | null
    | undefined,
>(context: Context, revision: T): Promise<T> {
  if (!revision) return revision;
  const authorship = await hookAuthorship(
    context,
    eventUserIdentity(revision.createdBy ?? null) ?? undefined,
    revision.contributors,
    { createdBy: revision.createdBy ?? undefined },
  );
  return {
    ...revision,
    ...authorship,
    ...(revision.reviews?.length
      ? {
          reviews: revision.reviews.map((r) => ({
            ...r,
            teams: teamsForMember(r.userId, context.org, context.teams ?? []),
          })),
        }
      : {}),
  };
}

// Only called once a hook matches, so it never runs on the ordinary path.
async function hookReviewerVerdicts(
  context: Context,
  reviews: {
    userId: string;
    user?: EventUser;
    decision: string;
    stale?: boolean;
    dateCreated: Date;
  }[],
) {
  const resolve = await memberDirectory(context);
  return toHookReviewerVerdicts(reviews, resolve);
}

const revisionHookState = (
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
): FeatureHookState => ({
  id: feature.id,
  prerequisites: revision.prerequisites ?? feature.prerequisites,
  rules: revision.rules,
});

// The hook tester reads with the caller's own access, not an org-wide one.
export async function featureHookTestContext(
  context: Context,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface | null,
) {
  return featureHookContextLoader(context)(
    [...FEATURE_HOOK_CONTEXT_ARGS],
    revision ? revisionHookState(feature, revision) : feature,
  );
}

async function validateFeatureRevisionHookCall({
  context,
  feature,
  revision,
  original,
}: {
  context: Context;
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
  original: FeatureRevisionInterface;
}) {
  return featureHookCall(
    context,
    "validateFeatureRevision",
    feature,
    {
      args: {
        feature,
        revision: await withHookRevisionContext(context, revision),
      },
      state: revisionHookState(feature, revision),
    },
    {
      args: {
        feature,
        revision: await withHookRevisionContext(context, original),
      },
      state: revisionHookState(feature, original),
    },
  );
}

export async function runValidateFeatureRevisionHooks(
  input: Parameters<typeof validateFeatureRevisionHookCall>[0],
): Promise<void> {
  return _runCustomHooks(...(await validateFeatureRevisionHookCall(input)));
}

// Non-throwing variants for the REST publish handler, which surfaces hook
// outcomes as publish gates instead of exceptions.
export async function collectValidateFeatureHookResults(
  input: Parameters<typeof validateFeatureHookCall>[0],
): Promise<CustomHookResults> {
  return collectCustomHookResults(...(await validateFeatureHookCall(input)));
}

export async function collectValidateFeatureRevisionHookResults(
  input: Parameters<typeof validateFeatureRevisionHookCall>[0],
): Promise<CustomHookResults> {
  return collectCustomHookResults(
    ...(await validateFeatureRevisionHookCall(input)),
  );
}

// The config being validated, positioned in its lineage — exposed to config
// hooks so they can reason about where "self" sits (root vs leaf, whether it has
// a parent or children, and the full ancestor/descendant key lists).
type ConfigLineage = {
  ancestors: string[];
  descendants: string[];
  hasParent: boolean;
  hasChildren: boolean;
  isRoot: boolean;
  isLeaf: boolean;
};

// Present ONLY when the config being validated is an environment/project-scoped
// override (a "flavor") of another config — so a hook can apply env-specific
// rules (e.g. "the production override must set timeout"). Derived from the base
// config's scopedOverrides (the source of truth); absent for a plain config.
type ScopedConfigHookInfo = {
  parent: string;
  environments?: string[];
  projects?: string[];
};

// A config's publish-time content passed to config hooks. `key`/`project`/
// `parent`/`extends` drive hook scoping (entity-scoped by key, descendant-scoped
// by the staged lineage, project-scoped by project); the rest is the config's
// own fields. `value` is handed to hooks as a parsed JSON object (not the stored
// string) so hook code can read it directly.
type ConfigHookInput = {
  key: string;
  project?: string;
  parent?: string;
  extends?: string[];
  lineage?: ConfigLineage;
  scopedConfig?: ScopedConfigHookInfo;
  // Fully-resolved shipping shape (lineage + refs substituted): `resolved` is
  // the env-agnostic base value; `perEnvironment` has one entry per environment
  // the lineage overrides via a flavor. Set only on the config being validated.
  resolved?: unknown;
  perEnvironment?: { environment: string; value: unknown }[];
} & Record<string, unknown>;

// Configs store `value` as a JSON string; hooks get it parsed. A non-JSON /
// unparseable value is passed through unchanged so the hook still sees it.
function parseConfigValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

// Resolve the config's shipping shape for hooks. The staged value is
// substituted into the reference universe (like schemaBreakGuard's proposed
// map) so the result reflects the change under validation. Reads are
// unfiltered — lineage/refs can span projects the acting user can't read.
type ResolvedShapes = {
  resolved: unknown;
  perEnvironment: { environment: string; value: unknown }[];
};

async function computeConfigResolvedShapes(
  context: Context,
  all: ConfigInterface[],
  byKey: Map<string, ConfigInterface>,
  config: ConfigHookInput,
  withOriginal: boolean,
): Promise<{ staged: ResolvedShapes; original: ResolvedShapes | null }> {
  const project = config.project ?? byKey.get(config.key)?.project ?? "";
  const scanContext =
    context.scanContextOverride ??
    getContextForAgendaJobByOrgObject(context.org);
  const constants = await scanContext.models.constants.getAll();
  const constantResolvables = constants.map(
    (c): ResolvableValue => ({ ...c, source: "constant" }),
  );

  const stored = byKey.get(config.key);
  const rawValue =
    typeof config.value === "string"
      ? config.value
      : JSON.stringify(config.value ?? {});
  const stagedResolvable = {
    ...(stored ?? {}),
    key: config.key,
    project,
    type: "json",
    source: "config",
    value: withConfigExtends(
      rawValue,
      getConfigBaseKeys({ parent: config.parent, extends: config.extends }),
    ),
    scopedOverrides: stored?.scopedOverrides,
  } as ResolvableValue;

  const stagedResolvables: ResolvableValue[] = [
    ...constantResolvables,
    ...all.map((c) =>
      c.key === config.key ? stagedResolvable : configToResolvable(c),
    ),
  ];
  if (!stored) stagedResolvables.push(stagedResolvable);

  // Only environments the lineage overrides via a flavor can differ from the
  // base value, so resolve just those (plus the env-agnostic base). A wildcard/
  // project-only entry (no `environments`) applies in every named environment.
  const lineageKeys = [config.key, ...getConfigAncestorKeys(config, byKey)];
  const environments = new Set<string>();
  for (const key of lineageKeys) {
    for (const o of byKey.get(key)?.scopedOverrides ?? []) {
      if (!o.environments?.length) {
        getEnvironmentIdsFromOrg(context.org).forEach((e) =>
          environments.add(e),
        );
      } else {
        o.environments.forEach((e) => environments.add(e));
      }
    }
  }

  const shapesFor = (resolvables: ResolvableValue[]): ResolvedShapes => {
    const resolveFor = (environment: string | undefined): unknown =>
      resolveConstantRefs(
        { [CONSTANT_EXTENDS_KEY]: [`@config:${config.key}`] },
        buildConstantValueMap(resolvables, environment ?? ""),
        new Set(),
        undefined,
        project,
        environment,
      );
    return {
      resolved: resolveFor(undefined),
      perEnvironment: [...environments].map((environment) => ({
        environment,
        value: resolveFor(environment),
      })),
    };
  };

  return {
    staged: shapesFor(stagedResolvables),
    // The original resolves against the STORED universe (no substitution) so
    // incrementalChangesOnly hooks can diff resolved shapes symmetrically.
    original:
      withOriginal && stored
        ? shapesFor([...constantResolvables, ...all.map(configToResolvable)])
        : null,
  };
}

// Shape the config args for hooks: parse `value` and attach lineage facts.
// Skipped when hooks won't run anyway (cloud / no premium feature) so we don't
// pay for the config-collection read.
async function prepareConfigHookArgs(
  context: Context,
  config: ConfigHookInput,
  original: ConfigHookInput | null | undefined,
): Promise<{
  config: ConfigHookInput;
  original: ConfigHookInput | null | undefined;
}> {
  if (IS_CLOUD || !context.hasPremiumFeature("custom-hooks")) {
    return { config, original };
  }
  const all = await context.models.configs.getAllForReconcile();
  const byKey = new Map(all.map((c) => [c.key, c]));
  const shape = (c: ConfigHookInput): ConfigHookInput => {
    const ancestors = [...getConfigAncestorKeys(c, byKey)];
    const descendants = getConfigSubtree(c.key, all).filter((k) => k !== c.key);
    // If some other config selects this one via scopedOverrides, it's an
    // environment/project override — surface its scope so hooks can validate
    // per-environment. Source of truth is the base's scopedOverrides.
    let scopedConfig: ScopedConfigHookInfo | undefined;
    for (const base of all) {
      const entry = (base.scopedOverrides ?? []).find(
        (o) => o.config === c.key,
      );
      if (entry) {
        scopedConfig = {
          parent: base.key,
          environments: entry.environments,
          projects: entry.projects,
        };
        break;
      }
    }
    return {
      ...c,
      value: parseConfigValue(c.value),
      lineage: {
        ancestors,
        descendants,
        hasParent: ancestors.length > 0,
        hasChildren: descendants.length > 0,
        isRoot: ancestors.length === 0,
        isLeaf: descendants.length === 0,
      },
      ...(scopedConfig ? { scopedConfig } : {}),
    };
  };
  const shapes = await computeConfigResolvedShapes(
    context,
    all,
    byKey,
    config,
    !!original,
  );
  const attach = (c: ConfigHookInput, s: ResolvedShapes): ConfigHookInput => ({
    ...c,
    resolved: s.resolved,
    ...(s.perEnvironment.length ? { perEnvironment: s.perEnvironment } : {}),
  });
  return {
    config: attach(shape(config), shapes.staged),
    original:
      original && shapes.original
        ? attach(shape(original), shapes.original)
        : original
          ? shape(original)
          : original,
  };
}

// Whether any hook would run for this entity — probed BEFORE the arg
// enrichment so configless orgs don't pay the config/constant collection reads
// and reference resolution on every write.
async function anyHooksToRun(
  context: Context,
  hookType: CustomHookType,
  config: ConfigHookInput,
): Promise<boolean> {
  if (IS_CLOUD || !context.hasPremiumFeature("custom-hooks")) return false;
  const adminContext = getContextForAgendaJobByOrgObject(context.org);
  const hooks = await adminContext.models.customHooks.getByHook(
    hookType,
    config.project ?? "",
    config.key,
    { parent: config.parent, extends: config.extends },
  );
  return hooks.length > 0;
}

export async function runValidateConfigHooks({
  context,
  config,
  original,
}: {
  context: Context;
  config: ConfigHookInput;
  original: ConfigHookInput | null;
}): Promise<void> {
  if (!(await anyHooksToRun(context, "validateConfig", config))) return;
  const enriched = await prepareConfigHookArgs(context, config, original);
  return _runCustomHooks(
    context,
    "validateConfig",
    { config: enriched.config },
    config.project ?? "",
    config.key,
    enriched.original ? { config: enriched.original } : undefined,
    { parent: config.parent, extends: config.extends },
  );
}

// The publish-time revision metadata passed to validateConfigRevision hooks:
// review verdicts, status, author, and the change comment — enough to gate a
// publish on approval policy (mirrors the feature revision hook's `revision`).
export type ConfigRevisionHookInput = {
  version?: number;
  status: string;
  title?: string;
  comment?: string;
  authorId: string;
  contributors?: string[];
  // Attached at call time by hookAuthorship; not stored on the revision.
  author?: { userId: string } | null;
  coauthors?: { userId: string }[];
  // Stored as-is; the prep maps them to the feature-shaped entries hooks see.
  reviews: {
    userId: string;
    user?: EventUser;
    decision: string;
    comment?: string;
    stale?: boolean;
    dateCreated: Date;
  }[];
  activityLog?: { user?: EventUser }[];
};

// The `revision` details a hook receives: the stored fields plus who wrote it
// and each reviewer's verdict. Every entity's hook gets this shape, so one
// approval policy can be written against all of them.
async function revisionHookArg(
  context: Context,
  revision: ConfigRevisionHookInput,
) {
  return {
    ...pick(revision, HOOK_REVISION_FIELDS),
    ...(await hookAuthorship(
      context,
      revision.authorId,
      revision.contributors,
      revision,
    )),
    reviews: await hookReviewerVerdicts(context, revision.reviews),
  };
}

type ConfigRevisionHookArgs = {
  context: Context;
  config: ConfigHookInput;
  revision?: ConfigRevisionHookInput;
  original?: ConfigHookInput | null;
};

// Shared arg prep for the config-revision hook call; null when no hooks match.
async function prepareConfigRevisionHookCall({
  context,
  config,
  revision,
  original,
}: ConfigRevisionHookArgs): Promise<Parameters<
  typeof collectCustomHookResults
> | null> {
  if (!(await anyHooksToRun(context, "validateConfigRevision", config))) {
    return null;
  }
  const enriched = await prepareConfigHookArgs(context, config, original);
  const revisionArg = revision
    ? await revisionHookArg(context, revision)
    : null;
  // Args are injected by destructuring, so `revision` must always be bound —
  // an absent key makes `if (revision)` a ReferenceError inside the hook.
  // Direct publishes (REST value update, revert) have no revision → null.
  return [
    context,
    "validateConfigRevision",
    { config: enriched.config, revision: revisionArg },
    config.project ?? "",
    config.key,
    enriched.original
      ? { config: enriched.original, revision: revisionArg }
      : undefined,
    { parent: config.parent, extends: config.extends },
  ];
}

export async function runValidateConfigRevisionHooks(
  args: ConfigRevisionHookArgs,
): Promise<void> {
  const call = await prepareConfigRevisionHookCall(args);
  if (!call) return;
  return _runCustomHooks(...call);
}

// Non-throwing variant for the REST publish handlers, which surface hook
// outcomes as publish gates instead of exceptions.
export async function collectValidateConfigRevisionHookResults(
  args: ConfigRevisionHookArgs,
): Promise<CustomHookResults> {
  const call = await prepareConfigRevisionHookCall(args);
  if (!call) return { hardErrors: [], warnings: [] };
  return collectCustomHookResults(...call);
}

// Per-hook: tell a config hook whether the config being validated is the exact
// config it's pinned to (`isHookTarget`) versus a descendant it also runs on.
// `hookTargetKey` names the pinned config (null for project/global hooks, where
// every in-scope config is a direct target). No-op for non-config args.
function withHookTarget(
  hook: CustomHookInterface,
  args: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!args) return args;
  const config = args.config;
  if (!config || typeof config !== "object") return args;
  const cfg = config as Record<string, unknown>;
  const targetKey =
    hook.entityType === "config" ? (hook.entityId ?? null) : null;
  return {
    ...args,
    config: {
      ...cfg,
      hookTargetKey: targetKey,
      isHookTarget: targetKey === null || targetKey === cfg.key,
    },
  };
}

export async function runValidateExperimentHooks({
  context,
  experiment,
  original,
}: {
  context: Context;
  experiment: ExperimentInterface;
  original: ExperimentInterface | null;
}): Promise<void> {
  return _runCustomHooks(
    context,
    "validateExperiment",
    { experiment },
    experiment.project || "",
    experiment.id,
    original ? { experiment: original } : undefined,
  );
}

type SdkConnectionHookInput = {
  context: Context;
  sdkConnection: SDKConnectionRevisionSnapshot;
  original: SDKConnectionRevisionSnapshot | null;
};
const sdkConnectionHookCall = ({
  context,
  sdkConnection,
  original,
}: SdkConnectionHookInput) =>
  [
    context,
    "validateSdkConnection",
    sdkConnectionHookArgs(sdkConnection),
    // A move answers to the Projects it leaves and the ones it enters.
    union(
      sdkConnection.sdkConnection.projects,
      original?.sdkConnection.projects,
    ),
    sdkConnection.sdkConnection.id,
    original ? sdkConnectionHookArgs(original) : undefined,
  ] as const;

export async function runValidateSdkConnectionHooks(
  input: SdkConnectionHookInput,
): Promise<void> {
  return _runCustomHooks(...sdkConnectionHookCall(input));
}

async function collectValidateSdkConnectionHookResults(
  input: SdkConnectionHookInput,
): Promise<CustomHookResults> {
  return collectCustomHookResults(...sdkConnectionHookCall(input));
}

// As for Feature Flags: the live connection, and the revision being written
// with what it proposes.
type SdkConnectionRevisionHookInput = {
  context: Context;
  live: SDKConnectionRevisionSnapshot;
  // Null for a revision this write creates, which has only its author so far:
  // a draft, or one a direct write lands already published.
  revision: ConfigRevisionHookInput | null;
  direct?: boolean;
  // The revision is being published, not saved.
  publishing?: boolean;
  title?: string;
  comment?: string;
  // What the revision proposes once this write lands, and what it proposed
  // before: live's state, for a new draft and at publish.
  proposed: SDKConnectionRevisionSnapshot;
  before: SDKConnectionRevisionSnapshot;
};
async function sdkConnectionRevisionHookCall({
  context,
  live,
  revision,
  direct,
  publishing,
  title,
  comment,
  proposed,
  before,
}: SdkConnectionRevisionHookInput) {
  if (!customHooksActive(context)) return null;
  const details = await revisionHookArg(context, {
    ...(revision ?? {
      title,
      comment,
      authorId: context.actorId,
      reviews: [],
    }),
    // As a Feature revision hook is told: published once it is landing,
    // whatever status is stored.
    status: direct || publishing ? "published" : (revision?.status ?? "draft"),
  });
  const liveArgs = sdkConnectionHookArgs(live);
  return [
    context,
    "validateSdkConnectionRevision",
    {
      ...liveArgs,
      revision: { ...details, ...sdkConnectionHookArgs(proposed) },
    },
    union(live.sdkConnection.projects, proposed.sdkConnection.projects),
    live.sdkConnection.id,
    { ...liveArgs, revision: { ...details, ...sdkConnectionHookArgs(before) } },
  ] as const;
}

export async function runValidateSdkConnectionRevisionHooks(
  input: SdkConnectionRevisionHookInput,
): Promise<void> {
  const call = await sdkConnectionRevisionHookCall(input);
  if (call) await _runCustomHooks(...call);
}

async function collectValidateSdkConnectionRevisionHookResults(
  input: SdkConnectionRevisionHookInput,
): Promise<CustomHookResults> {
  const call = await sdkConnectionRevisionHookCall(input);
  return call
    ? collectCustomHookResults(...call)
    : { hardErrors: [], warnings: [] };
}

// Both hooks' results for a publish, as its gates.
export async function collectSdkConnectionPublishHookGates({
  context,
  live,
  revision,
  proposed,
}: Pick<
  SdkConnectionRevisionHookInput,
  "context" | "live" | "revision" | "proposed"
>): Promise<PublishGate[]> {
  const bypass = bypassApprovalPermission("sdk-connection");
  return [
    ...hookResultsToGates(
      await collectValidateSdkConnectionHookResults({
        context,
        original: live,
        sdkConnection: proposed,
      }),
      bypass,
    ),
    ...hookResultsToGates(
      await collectValidateSdkConnectionRevisionHookResults({
        context,
        live,
        revision,
        publishing: true,
        proposed,
        before: live,
      }),
      bypass,
    ),
  ];
}

// The aggregated custom-hook outcome for one entity change: hard errors (a hook
// threw — validation-class) and soft warnings (a hook called addWarning —
// acknowledge-class). Non-throwing so the caller can either throw (the assert
// wrappers) or emit gates (the REST publish handlers).
export type CustomHookResults = {
  hardErrors: CustomHookErrorDetail[];
  warnings: string[];
};

// Rejections show as written; failures collapse to one retry hint (detail stays in `details`).
export function customHookErrorMessage(
  errors: CustomHookErrorDetail[],
  entityType: CustomHookEntityType,
): string {
  const lines = errors.filter((e) => e.rejected).map((e) => e.message);
  if (errors.some((e) => !e.rejected)) {
    lines.push(
      `Validation for this ${customHookEntityNoun[entityType]} failed unexpectedly. Try again, or check with your GrowthBook admins if it keeps happening.`,
    );
  }
  return lines.join("\n");
}

// Run every matching hook and collect the results without throwing. All hard
// errors are collected (not short-circuited on the first), so a gate can list them.
export async function collectCustomHookResults(
  context: Context,
  hookType: CustomHookType,
  functionArgs: Record<string, unknown>,
  project: string | string[] = "",
  entityId: string = "",
  originalFunctionArgs?: Record<string, unknown>,
  configBases?: { parent?: string; extends?: string[] },
  matched?: CustomHookInterface[],
): Promise<CustomHookResults> {
  if (!customHooksActive(context)) return { hardErrors: [], warnings: [] };

  // Get an admin version of the context: the user's permissions must not affect
  // which hooks execute (admin context has no `req`, so the caller's disposition
  // — ignoreWarnings/skipSchemaValidation — is read from the original context).
  const adminContext = getContextForAgendaJobByOrgObject(context.org);

  const hooks =
    matched ??
    (await adminContext.models.customHooks.getByHook(
      hookType,
      project,
      entityId,
      configBases,
    ));

  const hardErrors: CustomHookErrorDetail[] = [];
  const warnings: string[] = [];
  for (const hook of hooks) {
    const args = withNamedContext(hook, functionArgs) ?? functionArgs;
    const { error, warnings: hookWarnings } = await _runCustomHook(
      adminContext,
      hook,
      withHookTarget(hook, args) ?? args,
      withHookTarget(hook, withNamedContext(hook, originalFunctionArgs)),
    );
    if (error) hardErrors.push(error);
    warnings.push(...hookWarnings);
  }
  return { hardErrors, warnings };
}

// Private methods
async function _runCustomHooks(
  context: Context,
  hookType: CustomHookType,
  functionArgs: Record<string, unknown>,
  project: string | string[] = "",
  entityId: string = "",
  originalFunctionArgs?: Record<string, unknown>,
  // Staged immediate bases of the target config (config hook types only) —
  // lets family-scoped hooks match descendants of their entityId.
  configBases?: { parent?: string; extends?: string[] },
  matched?: CustomHookInterface[],
) {
  const { hardErrors, warnings } = await collectCustomHookResults(
    context,
    hookType,
    functionArgs,
    project,
    entityId,
    originalFunctionArgs,
    configBases,
    matched,
  );

  // A hard hook error (a hook threw) blocks unless the caller passes the
  // privileged skipHooks (which already requires the FlagsBypassApprovals
  // permission). Its own flag, not skipSchemaValidation — a hook failure isn't a
  // schema error. This is the assert-path equivalent of the custom-hook gate the
  // REST publish handlers emit.
  // Which family's bypass authority clears a hook rejection depends on WHOSE hook
  // it is — this runner serves feature, feature-revision, experiment, config and
  // SDK Connection hooks. `hookEntityType` already maps that; experiment hooks
  // have no flag family, so nothing clears them by permission alone.
  const hookFamily = hookEntityType[hookType];
  const canSkip = () =>
    hookFamily === "feature" || hookFamily === "config"
      ? context.canSkipHooksFor(hookFamily)
      : hookFamily === "sdkConnection"
        ? context.canSkipHooksFor("sdk-connection")
        : false;
  if (hardErrors.length && !canSkip()) {
    throw new CustomHookError(
      customHookErrorMessage(hardErrors, hookFamily),
      hardErrors,
    );
  }

  // Hook warnings are acknowledge-class: bypassable by ignoreWarnings (anyone).
  if (warnings.length && !context.ignoreWarnings) {
    throw new SoftWarningError(warnings.join("\n"), warnings);
  }
}

// The incrementalChangesOnly rule: an outcome the previous state already
// produced isn't this change's fault. Errors must match verbatim, so a message
// carrying changing state never suppresses. Exported so the hook Test panel
// applies the same rule instead of approximating it.
export type IncrementalSuppression = {
  errorSuppressed: boolean;
  warnings: string[];
};

export async function applyIncrementalSuppression(
  code: string,
  res: SandboxEvalResult,
  originalFunctionArgs: Record<string, unknown>,
): Promise<IncrementalSuppression> {
  const originalRes = await runInSandbox(code, originalFunctionArgs);
  if (!res.ok) {
    return {
      errorSuppressed:
        !res.sandboxFailure &&
        !originalRes.sandboxFailure &&
        !originalRes.ok &&
        originalRes.error === res.error,
      warnings: [],
    };
  }
  return {
    errorSuppressed: false,
    warnings: originalRes.ok
      ? res.warnings.filter((w) => !originalRes.warnings.includes(w))
      : res.warnings,
  };
}

// Warnings are only compared on a successful proposed run. A throw returns
// warnings: [] (error wins); treating that as a comparison would mark every
// proposed warning as suppressed.
export function formatCustomHookTestResult(
  result: SandboxEvalResult,
  incremental: IncrementalSuppression | null,
): {
  success: boolean;
  returnVal?: string;
  error?: string;
  warnings: string[];
  log?: string;
  suppressed?: { error?: string; warnings?: string[] };
} {
  const suppressedWarnings =
    incremental && result.ok
      ? result.warnings.filter((w) => !incremental.warnings.includes(w))
      : [];
  const suppressed =
    incremental?.errorSuppressed || suppressedWarnings.length
      ? {
          ...(incremental?.errorSuppressed ? { error: result.error } : {}),
          ...(suppressedWarnings.length
            ? { warnings: suppressedWarnings }
            : {}),
        }
      : undefined;

  if (result.ok || incremental?.errorSuppressed) {
    return {
      success: true,
      returnVal: result.returnVal
        ? JSON.stringify(result.returnVal, null, 2)
        : undefined,
      warnings: incremental ? incremental.warnings : result.warnings,
      log: result.log,
      suppressed,
    };
  }

  return {
    success: false,
    error:
      (!result.rejected && result.stack) || result.error || "Unknown error",
    warnings: result.warnings,
    log: result.log,
    suppressed,
  };
}

// Dry-run used by both the internal Test panel and the REST /custom-hooks/test
// handler. Second sandbox run only happens when there is an outcome to hide,
// matching _runCustomHook.
export async function runCustomHookTest(
  functionBody: string,
  functionArgs: Record<string, unknown>,
  originalFunctionArgs?: Record<string, unknown>,
) {
  const result = await runInSandbox(functionBody, functionArgs);
  const incremental =
    originalFunctionArgs && (!result.ok || result.warnings.length)
      ? await applyIncrementalSuppression(
          functionBody,
          result,
          originalFunctionArgs,
        )
      : null;
  return formatCustomHookTestResult(result, incremental);
}

async function _runCustomHook(
  context: Context,
  hook: CustomHookInterface,
  functionArgs: Record<string, unknown>,
  originalFunctionArgs?: Record<string, unknown>,
): Promise<{ error?: CustomHookErrorDetail; warnings: string[] }> {
  const res = await runInSandbox(hook.code, functionArgs);

  if (res.ok) {
    context.models.customHooks.logSuccess(hook);
  } else {
    context.models.customHooks.logFailure(hook);
    // Users only see a generic message for crashes, so keep the real error in the server logs.
    if (!res.rejected) {
      logger.warn(
        {
          hookId: hook.id,
          hookName: hook.name,
          error: res.error,
          stack: res.stack,
        },
        "Custom hook failed to run",
      );
    }
  }

  // Only worth a second sandbox run when there's an outcome to suppress.
  const checkPrior = !!originalFunctionArgs && !!hook.incrementalChangesOnly;

  // A thrown error is a hard block and always wins over any warnings.
  if (!res.ok) {
    if (checkPrior) {
      const { errorSuppressed } = await applyIncrementalSuppression(
        hook.code,
        res,
        originalFunctionArgs!,
      );
      if (errorSuppressed) return { warnings: [] };
    }

    return {
      error: {
        hookName: hook.name,
        rejected: !!res.rejected,
        message: res.error || "Custom hook error",
        ...(res.stack ? { stack: res.stack } : {}),
        ...(res.log ? { log: res.log } : {}),
      },
      warnings: [],
    };
  }

  let warnings = res.warnings;

  if (warnings.length && checkPrior) {
    ({ warnings } = await applyIncrementalSuppression(
      hook.code,
      res,
      originalFunctionArgs!,
    ));
  }

  return { warnings };
}
