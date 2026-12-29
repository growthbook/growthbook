// Specific files, not the package barrels: this module is imported by both apps
// and a barrel round-trip risks a runtime cycle.
import { proposedProjectScope } from "../util/featureDraftPurity";
import { sdkConnectionSettingsAfter } from "../revisions/helpers";
import { eventUserIdentity } from "../validators/event-user";
import type { EventUser } from "../validators/event-user";
import { holdsMoveDestination } from "./moveAuthority";
import { NO_ENVIRONMENT_BINDING } from "./revisionPermissions";
import type { RevisionAction, RevisionModel } from "./revisionPermissions";
import type { Permissions } from "./permissionsClass";

// Pure client-side predictions of endpoint authority decisions.

type PermissionsUtil = Pick<
  Permissions,
  | "canAddComment"
  | "canRevisionAction"
  | "canCreateFeature"
  | "canPublishFeature"
>;

type ProjectScoped = { project?: string; projects?: string[] };

// Revision-scoped actions use the snapshot, falling back to live when none is selected.
export function canCommentOnRevisionEntity(
  permissionsUtil: PermissionsUtil,
  model: RevisionModel,
  revision: { target?: { snapshot?: unknown } } | null | undefined,
  liveEntity: ProjectScoped,
): boolean {
  const basis =
    (revision?.target?.snapshot as ProjectScoped | undefined) ?? liveEntity;
  const projects = basis.projects ?? (basis.project ? [basis.project] : []);
  return (
    permissionsUtil.canAddComment(projects) ||
    permissionsUtil.canRevisionAction(model, "draft", basis) ||
    permissionsUtil.canRevisionAction(model, "review", basis, null)
  );
}

export function canReviewRevisionEntity(
  permissionsUtil: PermissionsUtil,
  model: RevisionModel,
  revision: { target?: { snapshot?: unknown } } | null | undefined,
  liveEntity: ProjectScoped,
  environments: string[] = NO_ENVIRONMENT_BINDING,
): boolean {
  const basis =
    (revision?.target?.snapshot as ProjectScoped | undefined) ?? liveEntity;
  return permissionsUtil.canRevisionAction(
    model,
    "review",
    basis,
    environments,
  );
}

// Landing a move requires authority in both source and destination.
export function canPublishRevisionEntity(
  permissionsUtil: PermissionsUtil,
  model: RevisionModel,
  revision: { target?: { proposedChanges?: unknown } } | null | undefined,
  liveEntity: ProjectScoped,
  environments: string[],
): boolean {
  return (
    permissionsUtil.canRevisionAction(
      model,
      "publish",
      liveEntity,
      environments,
    ) &&
    holdsRevisionDestination(
      permissionsUtil,
      model,
      "publish",
      revision,
      liveEntity,
      environments,
    )
  );
}

export function holdsRevisionDestination(
  permissionsUtil: PermissionsUtil,
  model: RevisionModel,
  action: RevisionAction,
  revision: { target?: { proposedChanges?: unknown } } | null | undefined,
  liveEntity: ProjectScoped,
  environments: string[],
): boolean {
  return holdsMoveDestination({
    permissions: permissionsUtil,
    model,
    action,
    existing: liveEntity,
    proposed: {
      ...liveEntity,
      ...proposedProjectScope(revision?.target?.proposedChanges),
    },
    environments,
  });
}

// An SDK connection's draft holds its Projects and environment inside its
// settings, where `holdsRevisionDestination` reads no move. Landing one takes
// update rights where it leaves the connection, which is what the server asks
// when it applies the draft.
export function holdsSdkConnectionDraftDestination(
  permissionsUtil: Pick<Permissions, "canUpdateSDKConnection">,
  connection: { projects?: string[]; environment?: string },
  revision:
    | { target?: { snapshot?: unknown; proposedChanges?: unknown } }
    | null
    | undefined,
): boolean {
  if (!revision?.target) return true;
  const { projects, environment } = sdkConnectionSettingsAfter(
    (revision.target.snapshot ?? {}) as {
      sdkConnection?: { projects?: string[]; environment?: string };
    },
    revision.target.proposedChanges,
  );
  return permissionsUtil.canUpdateSDKConnection(connection, {
    ...(projects !== undefined && { projects }),
    ...(environment !== undefined && { environment }),
  });
}

// Revert authority depends on the selected target's footprint and destination.
export function canLandRevertToTarget(
  permissionsUtil: PermissionsUtil,
  model: RevisionModel,
  liveEntity: ProjectScoped,
  targetScope: ProjectScoped,
  footprint: string[],
): boolean {
  return (
    permissionsUtil.canRevisionAction(model, "revert", liveEntity, footprint) &&
    holdsMoveDestination({
      permissions: permissionsUtil,
      model,
      action: "revert",
      existing: liveEntity,
      proposed: { ...liveEntity, ...targetScope },
      environments: footprint,
    })
  );
}

// The live entity's atoms behind a revision's publish panel, as its own page asks
// them. Staging, and the narrow atoms that advance a draft, are project-scoped.
// Cancelling a schedule takes publish over the entity's own scope, with no
// destination term, as the cancel endpoint asks it.
export function revisionPanelAtoms(
  permissionsUtil: PermissionsUtil,
  model: RevisionModel,
  liveEntity: ProjectScoped,
  ownScope: string[],
): {
  draft: boolean;
  revert: boolean;
  delete: boolean;
  cancelSchedule: boolean;
} {
  const holds = (action: "draft" | "revert" | "delete") =>
    permissionsUtil.canRevisionAction(
      model,
      action,
      liveEntity,
      NO_ENVIRONMENT_BINDING,
    );
  return {
    draft: holds("draft"),
    revert: holds("revert"),
    delete: holds("delete"),
    cancelSchedule: permissionsUtil.canRevisionAction(
      model,
      "publish",
      liveEntity,
      ownScope,
    ),
  };
}

// Staging an archive is project-scoped; restoring service requires draft authority.
export function canStageArchiveDraft({
  permissions,
  model,
  entity,
  archived,
}: {
  permissions: PermissionsUtil;
  model: RevisionModel;
  entity: ProjectScoped;
  archived: boolean;
}): boolean {
  return (
    permissions.canRevisionAction(
      model,
      "draft",
      entity,
      NO_ENVIRONMENT_BINDING,
    ) ||
    (archived &&
      permissions.canRevisionAction(
        model,
        "delete",
        entity,
        NO_ENVIRONMENT_BINDING,
      ))
  );
}

// Archiving is delete-class; restoring service is publish-class.
export function canLandArchiveToggle(
  permissionsUtil: PermissionsUtil,
  model: RevisionModel,
  entity: ProjectScoped & { archived?: boolean },
  footprint: string[],
): boolean {
  return entity.archived
    ? permissionsUtil.canRevisionAction(model, "publish", entity, footprint)
    : permissionsUtil.canRevisionAction(model, "delete", entity, footprint);
}

// Archived entities carry no serving-environment footprint.
export function canDeleteArchivedEntity(
  permissionsUtil: PermissionsUtil,
  model: RevisionModel,
  entity: ProjectScoped & { archived?: boolean },
): boolean {
  return (
    !!entity.archived &&
    permissionsUtil.canRevisionAction(
      model,
      "delete",
      entity,
      NO_ENVIRONMENT_BINDING,
    )
  );
}

export function holdsFeatureMoveDestination(
  permissionsUtil: PermissionsUtil,
  feature: { project?: string },
  destination: string | undefined,
  environments: string[],
): boolean {
  if (destination === undefined) return true;
  if ((destination || "") === (feature.project || "")) return true;
  return permissionsUtil.canPublishFeature(
    { project: destination },
    environments,
  );
}

// Starting publishes each linked flag's draft, so waiving that draft's approval
// takes bypass authority on the experiment's project and on the flag's.
export function canBypassStartApproval(
  permissionsUtil: Pick<Permissions, "canBypassFlagApprovalChecks">,
  experiment: { project?: string },
  flag: { project?: string },
): boolean {
  return (
    permissionsUtil.canBypassFlagApprovalChecks(experiment, "feature") &&
    permissionsUtil.canBypassFlagApprovalChecks(flag, "feature")
  );
}

// Skipping a family's schema validation takes its bypass in every project:
// what a Config or Constant feeds isn't bounded by its own.
export function holdsFlagFamilyBypass(
  permissionsUtil: Pick<Permissions, "canBypassFlagApprovalChecks">,
  model: Extract<RevisionModel, "feature" | "config" | "constant">,
): boolean {
  return permissionsUtil.canBypassFlagApprovalChecks(
    { project: undefined },
    model,
  );
}

// Enabling an environment at creation reaches the SDK payload immediately.
export function canEnableEnvironmentOnCreate(
  permissionsUtil: PermissionsUtil,
  project: string | undefined,
  environmentId: string,
): boolean {
  const envs = [environmentId];
  return (
    permissionsUtil.canCreateFeature({ project }, envs) &&
    permissionsUtil.canPublishFeature({ project }, envs)
  );
}

// Existing drafts require draft authority or identifiable authorship.
export function canWriteArchiveIntoDraft({
  permissions,
  model,
  entity,
  revision,
  userId,
}: {
  permissions: PermissionsUtil;
  model: RevisionModel;
  entity: { project?: string; projects?: string[] };
  revision: { authorId?: string; contributors?: string[] };
  userId?: string;
}): boolean {
  if (permissions.canRevisionAction(model, "draft", entity, [])) return true;
  // Authorship credit requires an identifiable user.
  if (!userId) return false;
  return (
    revision.authorId === userId || !!revision.contributors?.includes(userId)
  );
}

// A feature's environment switch changes it one way or another: in a draft,
// with draft authority, or straight to live with publish authority there.
export function canOfferEnvironmentToggle(
  permissionsUtil: Pick<
    Permissions,
    "canEditFeatureDrafts" | "canPublishFeature"
  >,
  feature: ProjectScoped,
  environmentId: string,
): boolean {
  return (
    permissionsUtil.canEditFeatureDrafts(feature) ||
    permissionsUtil.canPublishFeature(feature, [environmentId])
  );
}

// Mirrors the server's `canDiscardFeatureDraft` for a signed-in member: draft
// authority, or having written the draft.
export function canDiscardFeatureDraftControl({
  permissions,
  feature,
  draft,
  userId,
}: {
  permissions: Pick<Permissions, "canEditFeatureDrafts">;
  feature: ProjectScoped;
  draft: { createdBy?: EventUser; contributors?: string[] };
  userId?: string | null;
}): boolean {
  if (permissions.canEditFeatureDrafts(feature)) return true;
  if (!userId) return false;
  return (
    eventUserIdentity(draft.createdBy ?? null) === userId ||
    !!draft.contributors?.includes(userId)
  );
}
