import isEqual from "lodash/isEqual";
import omit from "lodash/omit";
import type {
  ApprovalFlowConfiguration,
  ApprovalFlowConfigurations,
  ApprovalFlowPolicy,
  OrganizationSettings,
} from "shared/types/organization";
import type { TeamInterface } from "shared/types/team";
import type { ConstantInterface } from "shared/types/constant";
import type {
  RevisionTargetType,
  Revision,
  RevisionEntity,
  Conflict,
  MergeResult,
  JsonPatchOperation,
} from "../validators/revisions";
// Constants borrow the feature `requireReviews` model rather than the
// saved-group `approvalFlows` config, so self-approval / autopublish are read
// from there. Imported from the specific file (not the barrel) to avoid a
// runtime import cycle.
import {
  constantBlockSelfApproval,
  constantAutopublishOnApproval,
} from "../util/features";
// Specific files (not the barrel) to avoid a runtime import cycle.
import { configUpdatableFieldsSchema } from "../validators/config";
import { constantUpdatableFieldsSchema } from "../validators/constant";
import { savedGroupUpdatableFieldsSchema } from "../validators/saved-group";
import {
  resolveProjectScopedRule,
  RuleCombiners,
} from "../util/projectScopedRules";

// One project for a constant or config, several for a saved group.
export const entityProjects = (snapshot: unknown): string[] => {
  const entity = (snapshot ?? {}) as {
    project?: string;
    projects?: string[];
    // SDK-connection snapshots are composite; their scope is one level down.
    sdkConnection?: { project?: string; projects?: string[] };
  };
  const scope = entity.sdkConnection ?? entity;
  if (scope.projects?.length) return scope.projects;
  return scope.project ? [scope.project] : [];
};

// Stricter wins; autopublish takes agreement; team lists union into one OR-group.
const APPROVAL_FLOW_COMBINERS: RuleCombiners<ApprovalFlowConfiguration> = {
  required: (vals) => vals.some(Boolean),
  requireMetadataReview: (vals) => vals.some((v) => v !== false),
  blockSelfApproval: (vals) => vals.some(Boolean),
  resetReviewOnChange: (vals) => vals.some(Boolean),
  autopublishOnApproval: (vals) => vals.every(Boolean),
  requiredApproverTeams: (vals) =>
    [...new Set(vals.flatMap((v) => v ?? []))].sort(),
};

// `projects` is the selector and `required` the override's own switch.
const APPROVAL_FLOW_INHERITABLE = [
  "requireMetadataReview",
  "blockSelfApproval",
  "autopublishOnApproval",
  "resetReviewOnChange",
  "requiredApproverTeams",
] as const;

/**
 * The approval-flow rules for an entity type.
 *
 * Extension point: when introducing a new RevisionTargetType, add a `case`
 * mapping it to the corresponding key on `ApprovalFlowConfigurations`.
 */
const approvalFlowRulesFor = (
  approvalFlows: ApprovalFlowConfigurations | undefined,
  entityType: RevisionTargetType,
): ApprovalFlowConfiguration[] => {
  if (!approvalFlows) return [];
  switch (entityType) {
    case "saved-group":
      return approvalFlows.savedGroups ?? [];
    case "sdk-connection":
      return approvalFlows.sdkConnections ?? [];
    // Constants don't use this config — they inherit the feature `requireReviews`
    // settings (see constantRequiresReview).
    case "config":
    case "constant":
    case "dashboard":
    default:
      return [];
  }
};

// One rule per governing project: each is its own requirement, so no winner.
export const getApprovalFlowRules = (
  approvalFlows: ApprovalFlowConfigurations | undefined,
  entityType: RevisionTargetType,
  projects: string[] = [],
): ApprovalFlowConfiguration[] => {
  const rules = approvalFlowRulesFor(approvalFlows, entityType);
  if (!rules.length) return [];
  const scopes: (string | undefined)[] = projects.length
    ? projects
    : [undefined];
  const seen = new Set<string>();
  const resolved: ApprovalFlowConfiguration[] = [];
  for (const project of scopes) {
    const rule = resolveProjectScopedRule(
      rules,
      project,
      APPROVAL_FLOW_INHERITABLE,
      APPROVAL_FLOW_COMBINERS,
      (r) => !!r.required,
    );
    if (!rule) continue;
    // By content: inherited layers resolve to equal but distinct objects.
    const key = JSON.stringify(rule);
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push(rule);
  }
  return resolved;
};

// The toggles for one entity: stricter wins across governing projects, except
// autopublish, which loosens the flow and so needs all of them to agree.
export const getApprovalFlowSettings = (
  approvalFlows: ApprovalFlowConfigurations | undefined,
  entityType: RevisionTargetType,
  projects: string[] = [],
): ApprovalFlowPolicy | undefined => {
  const rules = getApprovalFlowRules(approvalFlows, entityType, projects);
  if (!rules.length) return undefined;
  if (rules.length === 1) return rules[0];
  return {
    required: rules.some((r) => r.required),
    requireMetadataReview: rules.some((r) => r.requireMetadataReview !== false),
    blockSelfApproval: rules.some((r) => !!r.blockSelfApproval),
    resetReviewOnChange: rules.some((r) => !!r.resetReviewOnChange),
    autopublishOnApproval: rules.every((r) => !!r.autopublishOnApproval),
  };
};

/**
 * Top-level saved-group fields that count as "metadata" for the purposes of
 * the `requireMetadataReview` gate. When the org has saved-group approval
 * enabled but metadata review disabled, revisions whose proposed changes
 * touch only these fields can be published without going through review.
 *
 * Content fields (`values`, `condition`, `attributeKey`, `useEmptyListGroup`)
 * always require full review when approval is enabled.
 */
export const SAVED_GROUP_METADATA_FIELDS: ReadonlySet<string> = new Set([
  "groupName",
  "owner",
  "description",
  "projects",
  "archived",
]);

/**
 * Returns true when every proposed change in the revision touches a
 * saved-group metadata field (per `SAVED_GROUP_METADATA_FIELDS`). An empty
 * proposed-changes list returns false — there's nothing to publish, so the
 * "metadata-only shortcut" doesn't apply.
 *
 * Used to decide whether the `requireMetadataReview` gate lets a revision
 * be merged without approval.
 */
export const isSavedGroupRevisionMetadataOnly = (
  proposedChanges: JsonPatchOperation[] | unknown,
): boolean => {
  const ops = normalizeProposedChanges(proposedChanges);
  if (ops.length === 0) return false;
  return ops.every((op) => {
    const field = op.path.split("/")[1];
    return !!field && SAVED_GROUP_METADATA_FIELDS.has(field);
  });
};

/**
 * Returns true when every proposed change in the revision only archives or
 * unarchives the saved group. An empty list returns false.
 *
 * A Remote Group can still be archived without the Enterprise plan, for
 * cleanup; this tells those revisions apart from other changes.
 */
export const isSavedGroupRevisionArchiveOnly = (
  proposedChanges: JsonPatchOperation[] | unknown,
): boolean => {
  const ops = normalizeProposedChanges(proposedChanges);
  if (ops.length === 0) return false;
  return ops.every((op) => op.path.split("/")[1] === "archived");
};

/**
 * Top-level constant fields that count as "metadata" for the `requireMetadataReview`
 * gate. The content fields (`value`, `environmentValues`) always require full
 * review when approval is enabled, since they change the value the SDK resolves.
 */
export const CONSTANT_METADATA_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "owner",
  "description",
  "project",
  "archived",
]);

// Config-only fields whose change affects the value the SDK resolves (so they
// must require full review when approval is enabled, like `value`). Constants
// never carry these, so they're inert for constant revisions.
const CONFIG_CONTENT_FIELDS: ReadonlySet<string> = new Set([
  "schema",
  "parent",
  "extends",
  "extensible",
  // NOTE: `scopedOverrides` is NOT here — the env/project variant selection writes
  // immediately (setConfigScopedOverrides), never through a revision, so it's
  // never part of a revision's proposed changes.
]);

/**
 * Returns true when every proposed change in the revision touches a constant
 * metadata field (per `CONSTANT_METADATA_FIELDS`). An empty proposed-changes
 * list returns false. Mirrors `isSavedGroupRevisionMetadataOnly`.
 */
export const isConstantRevisionMetadataOnly = (
  proposedChanges: JsonPatchOperation[] | unknown,
): boolean => {
  const ops = normalizeProposedChanges(proposedChanges);
  if (ops.length === 0) return false;
  return ops.every((op) => {
    const field = op.path.split("/")[1];
    return !!field && CONSTANT_METADATA_FIELDS.has(field);
  });
};

/**
 * What RESTORING a historical revision would change, measured against the entity as
 * it stands now: which per-environment overrides differ, and where the restored
 * state would live.
 *
 * This is the question every revert authority check asks, and it is not the one
 * `getConstantRevisionChange` answers — that reports what the revision changed when
 * it was published, which a later change can have superseded. Shared so the revert
 * endpoint and the controls that predict it derive the same footprint.
 */
export const getConstantRestoreChange = (
  live: Pick<ConstantInterface, "environmentValues"> & { project?: string },
  target: {
    snapshot: unknown;
    proposedChanges: JsonPatchOperation[] | unknown;
  },
): {
  changedEnvironments: string[];
  restoredProject?: string;
  /**
   * The restoration carries an op this applier couldn't read, so
   * `changedEnvironments` is a floor rather than the answer. Callers deriving
   * authority from it must widen instead of narrowing — an empty list would
   * otherwise skip the environment check entirely.
   */
  unresolvedOps: boolean;
} => {
  const restored = applyTopLevelPatchOps(
    (target.snapshot ?? {}) as Record<string, unknown>,
    normalizeProposedChanges(target.proposedChanges),
  ) as Pick<ConstantInterface, "environmentValues"> & { project?: string };

  const liveEnvs = live.environmentValues ?? {};
  const restoredEnvs = restored.environmentValues ?? {};
  const changedEnvironments = [
    ...new Set([...Object.keys(liveEnvs), ...Object.keys(restoredEnvs)]),
  ].filter((env) => (liveEnvs[env] ?? "") !== (restoredEnvs[env] ?? ""));

  return {
    changedEnvironments,
    restoredProject: restored.project,
    unresolvedOps: hasUnappliablePatchOps(target.proposedChanges),
  };
};

/**
 * Derive what a constant revision changes, for approval scoping: whether the
 * generic `value` changed (affects all environments), which per-environment
 * overrides changed, and whether the change is metadata-only. Feeds
 * `constantRequiresReview`, which mirrors the feature review model.
 */
export const getConstantRevisionChange = (
  snapshot: Pick<ConstantInterface, "value" | "environmentValues">,
  proposedChanges: JsonPatchOperation[] | unknown,
): {
  valueChanged: boolean;
  changedEnvironments: string[];
  metadataOnly: boolean;
} => {
  const ops = normalizeProposedChanges(proposedChanges);
  const patched = applyTopLevelPatchOps(
    snapshot as unknown as Record<string, unknown>,
    ops,
  ) as Pick<ConstantInterface, "value" | "environmentValues">;

  // Config-only content fields that change what the SDK resolves, so they need
  // full review when approval is enabled rather than metadata-only treatment:
  // `schema` (field definitions) plus the lineage/extensibility fields, which
  // shift the effective resolved value. Constants never carry these ops, so
  // this is a no-op for them.
  const contentChanged = ops.some((op) =>
    CONFIG_CONTENT_FIELDS.has(op.path.split("/")[1]),
  );
  // Deep-equal, not `!==`: a constant's value is a string, but a config reuses
  // this helper with an OBJECT value, where reference-inequality would flag a
  // restated-but-unchanged value as a change (spuriously forcing review).
  //
  // An op this applier can't account for reads as a base-value change — the
  // widest thing it could be. Otherwise a change it dropped lands as
  // `valueChanged: false` with no environments named, which is exactly the shape
  // `constantRequiresReview` treats as "nothing to review".
  const valueChanged =
    !isEqual(snapshot.value ?? "", patched.value ?? "") ||
    contentChanged ||
    hasUnappliablePatchOps(ops);

  const oldEnvs = snapshot.environmentValues ?? {};
  const newEnvs = patched.environmentValues ?? {};
  const changedEnvironments = Array.from(
    new Set([...Object.keys(oldEnvs), ...Object.keys(newEnvs)]),
  ).filter((env) => (oldEnvs[env] ?? "") !== (newEnvs[env] ?? ""));

  return {
    valueChanged,
    changedEnvironments,
    metadataOnly: isConstantRevisionMetadataOnly(ops),
  };
};

/**
 * What a write to an approved revision changed, for deciding whether it goes
 * back for review. An edit keeps the snapshot and is judged on the difference
 * between the states its `before` and `after` changes resolve to, so only what
 * the edit added, altered, or removed counts. A rebase moves the snapshot, so
 * it is judged the way publish judges the draft: what `after` still changes
 * against its new snapshot.
 */
export const getConstantRevisionApprovalChange = (
  before: {
    snapshot: unknown;
    proposedChanges: JsonPatchOperation[] | unknown;
  },
  after: { snapshot: unknown; proposedChanges: JsonPatchOperation[] | unknown },
): { valueChanged: boolean; changedEnvironments: string[] } => {
  const snapshot = after.snapshot as Pick<
    ConstantInterface,
    "value" | "environmentValues"
  >;
  if (!isEqual(before.snapshot, after.snapshot)) {
    const { valueChanged, changedEnvironments } = getConstantRevisionChange(
      snapshot,
      after.proposedChanges,
    );
    return { valueChanged, changedEnvironments };
  }

  const beforeOps = normalizeProposedChanges(before.proposedChanges);
  const afterOps = normalizeProposedChanges(after.proposedChanges);
  const base = snapshot as unknown as Record<string, unknown>;
  const was = applyTopLevelPatchOps(base, beforeOps);
  const now = applyTopLevelPatchOps(base, afterOps);

  const contentChanged = [...CONFIG_CONTENT_FIELDS].some(
    (field) => !isEqual(was[field], now[field]),
  );
  // Ops this applier can't read make the resolved states unreliable; if the
  // edit touched them, read it as the widest change it could be.
  const unresolved =
    !isEqual(beforeOps, afterOps) &&
    (hasUnappliablePatchOps(beforeOps) || hasUnappliablePatchOps(afterOps));
  const valueChanged =
    !isEqual(was.value ?? "", now.value ?? "") || contentChanged || unresolved;

  const wasEnvs = (was.environmentValues ?? {}) as Record<string, unknown>;
  const nowEnvs = (now.environmentValues ?? {}) as Record<string, unknown>;
  const changedEnvironments = Array.from(
    new Set([...Object.keys(wasEnvs), ...Object.keys(nowEnvs)]),
  ).filter((env) => !isEqual(wasEnvs[env] ?? "", nowEnvs[env] ?? ""));

  return { valueChanged, changedEnvironments };
};

/**
 * Whether self-approval is blocked for this revision's entity, read from the
 * correct config source: constants use the feature `requireReviews` model
 * (matched on the constant's project); other entities use `approvalFlows`.
 */
const isSelfApprovalBlockedForEntity = (
  settings: OrganizationSettings | undefined,
  entityType: RevisionTargetType,
  revision: Pick<Revision, "target">,
): boolean => {
  const snapshot = revision.target.snapshot as {
    project?: string;
    projects?: string[];
  };
  if (entityType === "constant" || entityType === "config") {
    return constantBlockSelfApproval({ project: snapshot.project }, settings);
  }
  // Rules are scoped by environment too, so only the ones governing this
  // change count.
  if (entityType === "sdk-connection") {
    return getSdkConnectionReviewRules(
      settings?.approvalFlows,
      revision.target.snapshot as {
        sdkConnection?: SdkConnectionApprovalScope;
      },
      revision.target.proposedChanges,
    ).some((r) => !!r.blockSelfApproval);
  }
  return !!getApprovalFlowSettings(
    settings?.approvalFlows,
    entityType,
    entityProjects(snapshot),
  )?.blockSelfApproval;
};

/**
 * Returns true when `userId` contributed to the revision and the entity-type's
 * `blockSelfApproval` setting is enabled — meaning the user must NOT be allowed
 * to approve.
 *
 * Legacy revisions written before `contributors` existed fall back to
 * `[authorId]`, so the existing author-self-review guard remains the only
 * effective gate for them.
 */
export const isUserBlockedFromApproving = ({
  settings,
  entityType,
  revision,
  userId,
}: {
  settings: OrganizationSettings | undefined;
  entityType: RevisionTargetType;
  revision: Pick<Revision, "authorId" | "contributors" | "target">;
  userId: string;
}): boolean => {
  if (!isSelfApprovalBlockedForEntity(settings, entityType, revision)) {
    return false;
  }
  const contributors = revision.contributors ?? [revision.authorId];
  return contributors.includes(userId);
};

export const isAutopublishOnApprovalEnabled = (
  settings: OrganizationSettings | undefined,
  entityType: RevisionTargetType,
  // Both families match their rules on this.
  projects: string[] = [],
  // SDK connection rules are scoped by environment, read from the snapshot.
  snapshot?: unknown,
): boolean => {
  if (entityType === "constant" || entityType === "config") {
    return constantAutopublishOnApproval({ project: projects[0] }, settings);
  }
  if (entityType === "sdk-connection" && snapshot) {
    const rules = getSdkConnectionGoverningRules(
      settings?.approvalFlows,
      (snapshot as { sdkConnection?: SdkConnectionApprovalScope })
        .sdkConnection ?? {},
    );
    return rules.length > 0 && rules.every((r) => !!r.autopublishOnApproval);
  }
  return !!getApprovalFlowSettings(
    settings?.approvalFlows,
    entityType,
    projects,
  )?.autopublishOnApproval;
};

/**
 * Map entity types to a key used for logging/identification.
 *
 * Extension point: add a new `case` here when introducing a new RevisionTargetType.
 * The return value is used as the audit-log / URL segment for the entity.
 */
export const getRevisionKey = (
  entityType: RevisionTargetType,
): string | null => {
  switch (entityType) {
    case "saved-group":
      return "saved-groups";
    case "sdk-connection":
      return "sdk-connections";
    case "constant":
      return "constants";
    case "config":
      return "configs";
    case "dashboard":
      return "dashboards";
    // case "feature": return "features";  ← add future entity types here
    default:
      return null;
  }
};

/**
 * Check if a user can review (approve/request-changes) a revision.
 *
 * For saved-group: anyone who can edit can review (except the author)
 * For managedBy: "team" → user must be on teamOwner team (and not the author)
 * For managedBy: "admin" → user must have manageOfficialResources (and not the author)
 */
export const canUserReviewEntity = ({
  entityType,
  revision,
  entity,
  userId,
  teams,
  userPermissions,
  canEditEntity,
}: {
  entityType: RevisionTargetType;
  revision: Revision;
  entity: RevisionEntity | Record<string, unknown>;
  approvalFlowSettings: ApprovalFlowConfigurations | undefined;
  userId: string;
  teams?: TeamInterface[];
  userPermissions?: Record<string, boolean>;
  canEditEntity?: boolean;
}): boolean => {
  // Can't review merged/discarded revisions or own changes
  if (
    revision.status === "merged" ||
    revision.status === "discarded" ||
    revision.authorId === userId
  ) {
    return false;
  }

  // Extension point: add a new `case` here when introducing a new RevisionTargetType
  // that requires custom reviewer logic beyond the default `canEditEntity` check.
  if (
    entityType === "saved-group" ||
    entityType === "constant" ||
    entityType === "config"
  ) {
    // Anyone who can edit can review (except the author, checked above)
    return !!canEditEntity;
  }
  // case "feature": return !!canEditEntity;  ← add future entity types here

  // Legacy team/admin logic for other entity types (FactMetric, FactTable)
  const typedEntity = entity as RevisionEntity;
  const ops = normalizeProposedChanges(revision.target.proposedChanges);
  const findOpValue = (path: string): unknown => {
    const found = ops
      .slice()
      .reverse()
      .find(
        (op) => op.path === path && (op.op === "replace" || op.op === "add"),
      );
    return found && (found.op === "replace" || found.op === "add")
      ? found.value
      : undefined;
  };
  const proposedManagedBy = findOpValue("/managedBy") as string | undefined;
  const managedBy = proposedManagedBy ?? typedEntity.managedBy;
  const proposedOwnerTeam = findOpValue("/ownerTeam") as string | undefined;
  const ownerTeamId = proposedOwnerTeam ?? typedEntity.ownerTeam;

  if (managedBy === "team") {
    if (ownerTeamId && teams) {
      const ownerTeam = teams.find((t) => t.id === ownerTeamId);
      return ownerTeam?.members?.includes(userId) ?? false;
    }
    return false;
  }

  if (managedBy === "admin") {
    return !!userPermissions?.manageOfficialResources;
  }

  return false;
};

/**
 * Normalise a `proposedChanges` value from the database.
 * Old revisions stored a plain object; new ones store a JsonPatchOperation[].
 * Always returns an array so callers don't have to guard individually.
 */
export function normalizeProposedChanges(
  proposedChanges: unknown,
): JsonPatchOperation[] {
  return Array.isArray(proposedChanges)
    ? (proposedChanges as JsonPatchOperation[])
    : [];
}

function topLevelField(path: string): string | null {
  const parts = path.split("/");
  return parts.length === 2 && parts[1] ? parts[1] : null;
}

/**
 * Detects operations the lightweight top-level applier cannot represent.
 * Callers widen authority and approval scope for legacy nested operations.
 */
export function hasUnappliablePatchOps(proposedChanges: unknown): boolean {
  return normalizeProposedChanges(proposedChanges).some(
    (op) => topLevelField(op.path) === null,
  );
}

/**
 * Applies top-level add, replace, and remove operations. Nested paths are ignored.
 */
export function applyTopLevelPatchOps<T extends Record<string, unknown>>(
  snapshot: T,
  proposedChanges: unknown,
): T {
  const ops = normalizeProposedChanges(proposedChanges);
  if (ops.length === 0) return snapshot;
  const result: Record<string, unknown> = { ...snapshot };
  for (const op of ops) {
    const field = topLevelField(op.path);
    if (field === null) continue;
    if (op.op === "replace" || op.op === "add") {
      result[field] = op.value;
    } else if (op.op === "remove") {
      delete result[field];
    }
  }
  return result as T;
}

/**
 * Extract the changed fields from a JSON Patch operations array as a plain
 * partial object `{ fieldName: proposedValue }`.
 *
 * Useful when calling code that still expects `Partial<T>` (e.g. autoMerge helpers).
 * Old-format (plain object) data is returned unchanged as a Partial<T>.
 */
export function patchOpsToPartial<T extends Record<string, unknown>>(
  proposedChanges: JsonPatchOperation[] | unknown,
): Partial<T> {
  // Backward-compat: if it's already a plain object (old DB format), return as-is
  if (
    proposedChanges !== null &&
    typeof proposedChanges === "object" &&
    !Array.isArray(proposedChanges)
  ) {
    return proposedChanges as Partial<T>;
  }
  const ops = normalizeProposedChanges(proposedChanges);
  const result: Record<string, unknown> = {};
  for (const op of ops) {
    const parts = op.path.split("/");
    if (parts.length !== 2 || !parts[1]) continue;
    const field = parts[1];
    if (op.op === "replace" || op.op === "add") {
      result[field] = op.value;
    } else if (op.op === "remove") {
      result[field] = undefined;
    }
  }
  return result as Partial<T>;
}

/**
 * Check for merge conflicts on-the-fly.
 * Accepts a JSON Patch (RFC 6902) operations array representing the proposed changes.
 * Only fields that were actually changed by the user are checked.
 * If the proposed value equals the base value, it's not considered a change
 * and won't trigger a conflict even if live has changed.
 */
// The top-level fields a revision merge may write for each entity type — the
// keys of the entity's `*UpdatableFieldsSchema`. Pass to `checkMergeConflicts`
// so only mergeable fields participate in conflict detection, on the client
// (conflict UI computes it in the browser) as well as the server. Mirrors each
// back-end adapter's getUpdatableFields(); both read the same pick schema, so
// they can't drift. Exhaustive over RevisionTargetType (no default) so a new
// entity type fails type-check until it's handled here.
export function getRevisionUpdatableFields(
  entityType: RevisionTargetType,
): ReadonlySet<string> {
  switch (entityType) {
    case "config":
      return new Set(Object.keys(configUpdatableFieldsSchema.shape));
    case "constant":
      return new Set(Object.keys(constantUpdatableFieldsSchema.shape));
    case "saved-group":
      return new Set(Object.keys(savedGroupUpdatableFieldsSchema.shape));
    // Composite snapshot: changes replace whole top-level branches.
    case "sdk-connection":
      return new Set(["sdkConnection", "sdkWebhooks"]);
    case "dashboard":
      return new Set(DASHBOARD_REVISION_FIELDS);
  }
}

// SDK connection snapshots hold all settings under one key and all webhooks
// under another, so two drafts touching different settings would otherwise
// collide on the whole branch. These branches merge per setting / per webhook.
const NESTED_MERGE_BRANCHES: Record<string, "byKey" | "byId"> = {
  sdkConnection: "byKey",
  sdkWebhooks: "byId",
  // Saved groups: drafts changing different environments merge
  environmentOverrides: "byKey",
  // Dashboards: drafts changing different blocks, or different annotations, merge
  blocks: "byId",
  annotations: "byId",
};

// What a draft of a dashboard can change; the rest is saved straight to the dashboard.
export const DASHBOARD_REVISION_FIELDS = [
  "title",
  "blocks",
  "globalControls",
  "comparison",
  "grid",
  "annotations",
] as const;

// Keys of a branch's items that live rewrites by itself, so they never count as a live change.
// A refresh of the live dashboard writes a block's result ids, and a metric block's date window.
export const DASHBOARD_BLOCK_RESULT_KEYS = [
  "snapshotId",
  "explorerAnalysisId",
  "comparisonExplorerAnalysisId",
  "metricAnalysisId",
  "comparisonMetricAnalysisId",
  "analysisSettings.startDate",
  "analysisSettings.endDate",
];
// A dashboard less the results a refresh writes into its blocks, which are no edit.
export const withoutDashboardResults = <T extends { blocks?: object[] }>(
  dashboard: T,
): T =>
  ({
    ...dashboard,
    blocks: dashboard.blocks?.map((b) => omit(b, DASHBOARD_BLOCK_RESULT_KEYS)),
  }) as T;

const NESTED_MERGE_LIVE_IGNORES: Record<string, string[]> = {
  blocks: DASHBOARD_BLOCK_RESULT_KEYS,
};

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const byId = (v: unknown): Map<string, unknown> | null => {
  if (!Array.isArray(v)) return null;
  const map = new Map<string, unknown>();
  for (const item of v) {
    if (!isPlainObject(item) || typeof item.id !== "string") return null;
    map.set(item.id, item);
  }
  return map;
};

// Three-way merge of one nested branch. `prefer` decides keys both sides
// changed differently, which are also reported as conflicts. Returns null
// when the field isn't a nested branch or the values don't have its shape.
export function mergeNestedBranch(
  field: string,
  base: unknown,
  live: unknown,
  proposed: unknown,
  prefer: "proposed" | "live",
): { merged: unknown; conflicts: string[] } | null {
  const kind = NESTED_MERGE_BRANCHES[field];
  if (!kind) return null;
  const conflicts: string[] = [];
  const ignored = NESTED_MERGE_LIVE_IGNORES[field];
  const seen = (v: unknown) =>
    ignored && isPlainObject(v) ? omit(v, ignored) : v;
  const pick = (key: string, b: unknown, l: unknown, p: unknown) => {
    const proposedChanged = !isEqual(p, b);
    const liveChanged = !isEqual(seen(l), seen(b));
    if (proposedChanged && liveChanged && !isEqual(p, l)) {
      // A proposal that only differs in ignored keys gives way to live's change.
      if (ignored && isEqual(seen(p), seen(b))) return l;
      conflicts.push(key);
      return prefer === "proposed" ? p : l;
    }
    return proposedChanged ? p : l;
  };

  if (kind === "byKey") {
    const b = base ?? {};
    const l = live ?? {};
    const p = proposed ?? {};
    if (!isPlainObject(b) || !isPlainObject(l) || !isPlainObject(p)) {
      return null;
    }
    const merged: Record<string, unknown> = {};
    // Live's key order first, so a diff against live shows no reordering.
    for (const key of new Set([
      ...Object.keys(l),
      ...Object.keys(b),
      ...Object.keys(p),
    ])) {
      const value = pick(key, b[key], l[key], p[key]);
      if (value !== undefined) merged[key] = value;
    }
    return { merged, conflicts };
  }

  const b = byId(base ?? []);
  const l = byId(live ?? []);
  const p = byId(proposed ?? []);
  if (!b || !l || !p) return null;
  const merged: unknown[] = [];
  for (const id of new Set([...l.keys(), ...p.keys(), ...b.keys()])) {
    const value = pick(id, b.get(id), l.get(id), p.get(id));
    if (value !== undefined) merged.push(value);
  }
  return { merged, conflicts };
}

export function checkMergeConflicts(
  baseState: Record<string, unknown>,
  liveState: Record<string, unknown>,
  proposedChanges: JsonPatchOperation[] | unknown,
  // The fields the entity's merge can actually write. Only these participate in
  // conflict detection — mirroring `buildMergeDesiredState`, which drops ops for
  // non-updatable fields before merging. If a draft's proposedChanges carry an op
  // for a field that isn't revision-updatable (e.g. one excluded from the
  // snapshot, like a config's `scopedOverrides`, which writes directly to the
  // entity rather than through a revision), without this filter that op reads as
  // a phantom conflict the merge would never apply. Omit to consider every field.
  updatableFields?: ReadonlySet<string>,
): MergeResult {
  // Normalise: old DB documents may have a plain object instead of an array
  const ops = normalizeProposedChanges(proposedChanges);

  const conflicts: Conflict[] = [];
  const fieldsChanged: string[] = [];
  const mergedChanges: Record<string, unknown> = { ...liveState };

  // Undefined means absent; null is an explicit clear and participates in comparison.
  const hasChanged = (val1: unknown, val2: unknown): boolean => {
    if (val1 === undefined) return false;
    if ((val2 ?? null) === null) return (val1 ?? null) !== null;
    return !isEqual(val1, val2);
  };

  // Extract the top-level field name from a JSON Pointer path (e.g. "/values" → "values",
  // "/values/0" → "values"). The leading "/" is stripped and we take the first segment.
  const fieldFromPath = (path: string): string | null => {
    const segments = path.split("/");
    return segments[1] ?? null;
  };

  // Build a map of top-level field → proposed value.
  // Later ops for the same field win (last-write wins per field).
  const proposedByField = new Map<string, unknown>();
  for (const op of ops) {
    const field = fieldFromPath(op.path);
    if (!field) continue;
    // A non-updatable field can't be merged, so it can't truly conflict —
    // ignore its ops (see `updatableFields` above).
    if (updatableFields && !updatableFields.has(field)) continue;
    if (op.op === "replace" || op.op === "add") {
      proposedByField.set(field, op.value);
    } else if (op.op === "remove") {
      proposedByField.set(field, undefined);
    }
  }

  for (const [field, proposedValue] of proposedByField) {
    const baseValue = baseState[field];
    const liveValue = liveState[field];

    // Skip if no effective change from base
    const proposedChanged = hasChanged(proposedValue, baseValue);
    if (!proposedChanged) continue;

    const liveChanged = hasChanged(liveValue, baseValue);

    if (liveChanged && proposedChanged) {
      if (hasChanged(proposedValue, liveValue)) {
        const nested = mergeNestedBranch(
          field,
          baseValue,
          liveValue,
          proposedValue,
          "proposed",
        );
        if (nested && !nested.conflicts.length) {
          mergedChanges[field] = nested.merged;
          fieldsChanged.push(field);
          continue;
        }
        conflicts.push({
          field,
          baseValue,
          liveValue,
          proposedValue: nested ? nested.merged : proposedValue,
        });
      } else {
        // Both changed to the same value — no conflict
        fieldsChanged.push(field);
      }
    } else if (proposedChanged) {
      mergedChanges[field] = proposedValue;
      fieldsChanged.push(field);
    }
  }

  return {
    success: conflicts.length === 0,
    conflicts,
    canAutoMerge: conflicts.length === 0,
    fieldsChanged,
    mergedChanges: conflicts.length === 0 ? mergedChanges : undefined,
  };
}

// ── Revision display helpers ─────────────────────────────────────────────────
// Shared by the revision dropdown, the revert modal, and the entity pages so the
// "which revision is live" rule and the display version-number fallback can't
// drift between surfaces.

const byDateCreatedAsc = <T extends Pick<Revision, "dateCreated">>(
  a: T,
  b: T,
): number =>
  new Date(a.dateCreated).getTime() - new Date(b.dateCreated).getTime();

/**
 * The "live" revision is the most-recently-published (merged) one. Returns
 * `undefined` when nothing has been published yet.
 */
export function getLiveRevision<
  T extends Pick<Revision, "status" | "dateUpdated">,
>(revisions: T[]): T | undefined {
  return [...revisions]
    .filter((r) => r.status === "merged")
    .sort(
      (a, b) =>
        new Date(b.dateUpdated).getTime() - new Date(a.dateUpdated).getTime(),
    )[0];
}

/**
 * Display version number for a single revision: the stored `version` when
 * present, otherwise its 1-based position by creation date (for legacy
 * revisions saved before `version` existed). When `revision` is undefined
 * (e.g. "live" with no published revision yet) returns the total count.
 */
export function getRevisionNumber<
  T extends Pick<Revision, "id" | "version" | "dateCreated">,
>(revisions: T[], revision: T | undefined): number {
  if ((revision?.version ?? null) !== null) return revision!.version as number;
  const sorted = [...revisions].sort(byDateCreatedAsc);
  if (revision) return sorted.findIndex((r) => r.id === revision.id) + 1;
  return sorted.length;
}

/**
 * Map of revision id → display version number (see `getRevisionNumber`).
 * Builds the creation-date sort once for the whole set.
 */
export function getRevisionNumberById<
  T extends Pick<Revision, "id" | "version" | "dateCreated">,
>(revisions: T[]): Map<string, number> {
  const sorted = [...revisions].sort(byDateCreatedAsc);
  return new Map<string, number>(
    revisions.map((r) => [
      r.id,
      r.version ?? sorted.findIndex((s) => s.id === r.id) + 1,
    ]),
  );
}

// Matches the feature revision shape.
export type ReviewerVerdictStatus =
  | "approved"
  | "changes-requested"
  | "approved-stale"
  | "changes-requested-stale";

const VERDICT_BASE: Record<string, "approved" | "changes-requested"> = {
  approve: "approved",
  "request-changes": "changes-requested",
};

// As hooks see them: latest per reviewer, `decision` + `stale` collapsed. A
// stored actor wins over the enriched one, so a hook can tell a key acted.
export function toHookReviewerVerdicts<U, T>(
  reviews: {
    userId: string;
    user?: U | null;
    decision: string;
    stale?: boolean;
    dateCreated: Date;
  }[],
  enrich: (userId: string) => { user: U; teams: T[] },
): {
  userId: string;
  user: U;
  status: ReviewerVerdictStatus;
  timestamp: Date;
  teams: T[];
}[] {
  const latest = new Map<
    string,
    { status: ReviewerVerdictStatus; timestamp: Date; user?: U | null }
  >();
  for (const r of reviews) {
    const base = VERDICT_BASE[r.decision];
    if (!base) continue;
    const status = (r.stale ? `${base}-stale` : base) as ReviewerVerdictStatus;
    const existing = latest.get(r.userId);
    if (existing && existing.timestamp > r.dateCreated) continue;
    latest.set(r.userId, { status, timestamp: r.dateCreated, user: r.user });
  }
  return Array.from(latest, ([userId, v]) => {
    const enriched = enrich(userId);
    return {
      userId,
      user: v.user ?? enriched.user,
      teams: enriched.teams,
      status: v.status,
      timestamp: v.timestamp,
    };
  });
}

// `contributors` may include the author, and carries blanks from older rows.
export function coauthorIds(
  authorId: string | undefined,
  contributors: string[] | undefined,
): string[] {
  return (contributors ?? []).filter((id) => !!id && id !== authorId);
}

// A live connection stores `false` / `""` / `[]` where a snapshot built
// elsewhere (REST) may omit the field; neither is a settings change.
const isAbsentSdkSetting = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === false ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

const sdkSettingsFieldEqual = (a: unknown, b: unknown): boolean =>
  isEqual(a, b) || (isAbsentSdkSetting(a) && isAbsentSdkSetting(b));

export const sdkConnectionSettingsEqual = (
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean =>
  Object.keys({ ...a, ...b }).every((key) =>
    sdkSettingsFieldEqual(a[key], b[key]),
  );

// How the payload reads a setting a snapshot leaves out. A revert sends these
// for what the older snapshot lacked, so options added since are turned back
// off rather than kept. The legacy saved-group boolean is left out: sent on its
// own it would switch the format to inline. So are `allowCustomJs` and
// `allowCrossOriginRedirects`: a snapshot from before them served both, so a
// revert keeps what the connection has now rather than cutting off experiments
// that are running.
const ABSENT_SDK_SETTING_VALUES: Record<string, unknown> = {
  hashSecureAttributes: false,
  includeVisualExperiments: false,
  includeDraftExperiments: false,
  includeDraftExperimentRefs: false,
  includeExperimentNames: false,
  includeRedirectExperiments: false,
  includeRuleIds: false,
  includeProjectIdInMetadata: false,
  includeCustomFieldsInMetadata: false,
  allowedCustomFieldsInMetadata: [],
  includeTagsInMetadata: false,
  includeExperimentScheduleInMetadata: false,
  remoteEvalEnabled: false,
  tracesEnabled: false,
  includeReferencedPrerequisites: false,
  proxyEnabled: false,
};

export const ABSENT_SDK_SETTING_KEYS = Object.keys(ABSENT_SDK_SETTING_VALUES);

export function withAbsentSdkSettings(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const filled = { ...settings };
  for (const [key, value] of Object.entries(ABSENT_SDK_SETTING_VALUES)) {
    if (filled[key] === undefined) filled[key] = value;
  }
  return filled;
}

// A draft's settings after a save into it: its own with the saved fields on
// top, never live's. A saved field equal to the base's (absent counts as
// empty) takes the base's form, so on-then-off leaves no change, unless live
// has moved off the base's value: setting it back is then a choice the draft
// holds.
export const sdkConnectionDraftSettingsAfterSave = (
  baseSettings: Record<string, unknown>,
  draftSettings: Record<string, unknown>,
  fieldsToUpdate: Record<string, unknown>,
  liveSettings: Record<string, unknown> = baseSettings,
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...draftSettings, ...fieldsToUpdate };
  for (const key of Object.keys(fieldsToUpdate)) {
    if (!sdkSettingsFieldEqual(next[key], baseSettings[key])) continue;
    if (!sdkSettingsFieldEqual(liveSettings[key], baseSettings[key])) continue;
    if (baseSettings[key] === undefined) delete next[key];
    else next[key] = baseSettings[key];
  }
  return next;
};

// Settings are stored as one `replace /sdkConnection` op, so diff field by
// field against the baseline. Null when the shape is anything else.
const sdkConnectionChangedSettingKeys = (
  proposedChanges: JsonPatchOperation[] | unknown,
  baselineSnapshot?: Record<string, unknown>,
): string[] | null => {
  const ops = normalizeProposedChanges(proposedChanges);
  if (ops.length !== 1) return null;
  const [connOp] = ops;
  if (connOp.path !== "/sdkConnection" || connOp.op !== "replace") return null;

  const baseline = baselineSnapshot?.["sdkConnection"] as
    | Record<string, unknown>
    | undefined;
  if (!baseline) return null;

  const proposed = connOp.value;
  if (!isPlainObject(proposed)) return null;

  const allKeys = new Set([...Object.keys(proposed), ...Object.keys(baseline)]);
  return [...allKeys].filter(
    (key) => !sdkSettingsFieldEqual(proposed[key], baseline[key]),
  );
};

const changesOnly = (
  keys: string[] | null,
  allowed: ReadonlySet<string>,
): boolean => !!keys && keys.length > 0 && keys.every((k) => allowed.has(k));

// The name is the only SDK-connection field that never reaches the payload.
export const isSdkConnectionRevisionMetadataOnly = (
  proposedChanges: JsonPatchOperation[] | unknown,
  baselineSnapshot?: Record<string, unknown>,
): boolean =>
  changesOnly(
    sdkConnectionChangedSettingKeys(proposedChanges, baselineSnapshot),
    new Set(["name"]),
  );

// Settings that only shape the setup snippet shown in the app and never reach
// the SDK payload, so changing them needs no review under any rule.
const SDK_CONNECTION_REVIEW_EXEMPT_KEYS: ReadonlySet<string> = new Set([
  "eventTracker",
]);

export const isSdkConnectionRevisionReviewExempt = (
  proposedChanges: JsonPatchOperation[] | unknown,
  baselineSnapshot?: Record<string, unknown>,
): boolean =>
  changesOnly(
    sdkConnectionChangedSettingKeys(proposedChanges, baselineSnapshot),
    SDK_CONNECTION_REVIEW_EXEMPT_KEYS,
  );

export type SdkConnectionApprovalScope = {
  projects?: string[];
  environment?: string;
};

const ruleCoversEnvironment = (
  rule: Pick<ApprovalFlowConfiguration, "environments">,
  environment: string | undefined,
): boolean =>
  !rule.environments?.length ||
  (!!environment && rule.environments.includes(environment));

// Each of the connection's projects resolves on its own, so an override that
// switches approval off for one project leaves the others gated. A project's
// override replaces the All Projects rule wholesale, environments included,
// and only rules covering the connection's environment are folded together.
export const getSdkConnectionGoverningRules = (
  approvalFlows: ApprovalFlowConfigurations | undefined,
  scope: SdkConnectionApprovalScope,
): ApprovalFlowConfiguration[] => {
  const rules = approvalFlows?.sdkConnections ?? [];
  if (!rules.length) return [];
  const projects: (string | undefined)[] = scope.projects?.length
    ? scope.projects
    : [undefined];
  const seen = new Set<string>();
  const governing: ApprovalFlowConfiguration[] = [];
  for (const project of projects) {
    const specific = project
      ? rules.filter((r) => (r.projects ?? []).includes(project))
      : [];
    const base = rules.filter((r) => !r.projects?.length);
    const covers = (r: ApprovalFlowConfiguration) =>
      ruleCoversEnvironment(r, scope.environment);
    if (specific.length && !specific.some(covers)) continue;
    const rule = resolveProjectScopedRule(
      [...specific.filter(covers), ...base.filter(covers)],
      project,
      APPROVAL_FLOW_INHERITABLE,
      APPROVAL_FLOW_COMBINERS,
      (r) => !!r.required,
    );
    if (!rule?.required) continue;
    const key = JSON.stringify(rule);
    if (seen.has(key)) continue;
    seen.add(key);
    governing.push(rule);
  }
  return governing;
};

export const sdkConnectionSettingsAfter = (
  snapshot: { sdkConnection?: SdkConnectionApprovalScope },
  proposedChanges: JsonPatchOperation[] | unknown,
): SdkConnectionApprovalScope => {
  const proposed = applyTopLevelPatchOps(
    snapshot as Record<string, unknown>,
    proposedChanges,
  ) as { sdkConnection?: SdkConnectionApprovalScope };
  return proposed.sdkConnection ?? snapshot.sdkConnection ?? {};
};

// The rules a change to a connection must satisfy: those governing its scope
// before or after the change (so moves are reviewed), minus exemptions. Empty
// means no review is needed. Callers check the `require-approvals` plan.
export const getSdkConnectionReviewRules = (
  approvalFlows: ApprovalFlowConfigurations | undefined,
  snapshot: { sdkConnection?: SdkConnectionApprovalScope },
  proposedChanges: JsonPatchOperation[] | unknown,
): ApprovalFlowConfiguration[] => {
  const baseline = snapshot as Record<string, unknown>;
  if (isSdkConnectionRevisionReviewExempt(proposedChanges, baseline)) return [];
  const rules = [
    ...new Set([
      ...getSdkConnectionGoverningRules(
        approvalFlows,
        snapshot.sdkConnection ?? {},
      ),
      ...getSdkConnectionGoverningRules(
        approvalFlows,
        sdkConnectionSettingsAfter(snapshot, proposedChanges),
      ),
    ]),
  ];
  return isSdkConnectionRevisionMetadataOnly(proposedChanges, baseline)
    ? rules.filter((r) => r.requireMetadataReview !== false)
    : rules;
};

// The Projects an approver must cover: for a connection draft that moves it,
// where it leaves and where it lands. Empty means every Project.
export const reviewCoverageProjects = (
  type: string,
  snapshot: unknown,
  proposedChanges: unknown,
): string[] => {
  const before = entityProjects(snapshot);
  if (type !== "sdk-connection") return before;
  const after =
    sdkConnectionSettingsAfter(
      snapshot as { sdkConnection?: SdkConnectionApprovalScope },
      proposedChanges,
    ).projects ?? [];
  if (!before.length || !after.length) return [];
  return [...new Set([...before, ...after])];
};

export const orgHasAnySdkConnectionApproval = (
  approvalFlows: ApprovalFlowConfigurations | undefined,
): boolean => !!approvalFlows?.sdkConnections?.some((rule) => rule.required);

// What a draft lands when it publishes over live: the changes it made since
// its base, and nothing it left alone, so edits made to live meanwhile survive.
// - An `add`/`replace` equal to the base value is no change, and is dropped.
// - A `remove` of a field the base didn't have is dropped.
// - A nested branch lands only the settings the draft changed inside it.
// - `move`/`copy`/`test`, and fields outside `updatableFields` when given, are
//   dropped.
export function landedOps(
  live: Record<string, unknown>,
  baseSnapshot: Record<string, unknown>,
  proposedChanges: unknown,
  updatableFields?: ReadonlySet<string>,
): JsonPatchOperation[] {
  const landed: JsonPatchOperation[] = [];
  for (const op of normalizeProposedChanges(proposedChanges)) {
    const field = op.path.split("/")[1];
    if (!field || (updatableFields && !updatableFields.has(field))) continue;
    if (op.op === "remove") {
      if (baseSnapshot[field] !== undefined) landed.push(op);
      continue;
    }
    if (op.op !== "replace" && op.op !== "add") continue;
    // A clear of a field the snapshot never had changes nothing, so live wins.
    if (isEqual(op.value ?? null, baseSnapshot[field] ?? null)) continue;
    const nested = mergeNestedBranch(
      field,
      baseSnapshot[field],
      live[field],
      op.value,
      "proposed",
    );
    landed.push(nested ? { ...op, value: nested.merged } : op);
  }
  return landed;
}
