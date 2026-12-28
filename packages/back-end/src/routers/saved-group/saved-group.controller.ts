import { NO_ENVIRONMENT_BINDING } from "shared/permissions";
import { z } from "zod";
import { MAX_SAVED_GROUP_DESCRIPTION_LENGTH } from "shared/constants";
import type { Response } from "express";
import { isEqual, omit } from "lodash";
import {
  draftValuesEqual,
  formatByteSizeString,
  SAVED_GROUP_SIZE_LIMIT_BYTES,
  ID_LIST_DATATYPES,
  validateCondition,
} from "shared/util";
import {
  SavedGroupInterface,
  SavedGroupWithoutValues,
  CreateSavedGroupProps,
  UpdateSavedGroupProps,
  SavedGroupMetadata,
} from "shared/types/saved-group";
import {
  Revision,
  SAVED_GROUP_METADATA_FIELDS,
  getApprovalFlowSettings,
  normalizeProposedChanges,
} from "shared/enterprise";
import { DraftConflict } from "shared/types/draft-conflict";
import {
  paginationQueryFields,
  type ApiSavedGroupUpload,
  type SavedGroupWarehouseImportResponse,
  type SavedGroupWarehouseImportSource,
  type SavedGroupUploadDetails,
} from "shared/validators";
import { findAllReferencedSavedGroupIds } from "shared/sdk-versioning";
import {
  canStageArchiveDraft,
  canWriteArchiveIntoDraft,
} from "back-end/src/revisions/landAuthority";
import {
  compensateFailedLanding,
  runGuardedWrite,
} from "back-end/src/revisions/landingSequence";
import { mergePinOf } from "back-end/src/revisions/mergePin";
import { holdsMoveDestination } from "back-end/src/revisions/moveAuthority";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { validatePagination } from "back-end/src/util/handler";
import { ApiErrorResponse } from "back-end/types/api";
import { getContextFromReq } from "back-end/src/services/organizations";
import {
  getWarehouseImport,
  startWarehouseImport,
} from "back-end/src/services/savedGroupWarehouseImports";
import { toSavedGroupWarehouseImportResponse } from "back-end/src/services/savedGroupWarehouseImports.util";
import { parseIdsQuery } from "back-end/src/util/validation";
import {
  assertUsableUploadVersion,
  assertValidEnvironmentOverride,
  createRemoteSavedGroupUpload,
  deleteRemoteSavedGroupUpload,
  getRemoteSavedGroupUploadDetails,
  getRemoteSavedGroupUploadDownloadUrl,
  getRemoteSavedGroupUploadUrl,
  listRemoteSavedGroupUploads,
} from "back-end/src/services/remoteSavedGroups";
import {
  assertNoLockingScheduledDraft,
  isRevisionRequired,
  createOrUpdateRevision,
  buildPatchOps,
  applyPatchToSnapshot,
  ensureLiveRevisionExists,
} from "back-end/src/revisions/util";
import { getAdapter } from "back-end/src/revisions";
import { isPureRevertPatch } from "back-end/src/revisions/revertPurity";
import {
  isValidRevertBypass,
  revertRestoresTargetSnapshot,
} from "back-end/src/services/configRevertBypass";
import { canLandArchivedState } from "back-end/src/revisions/archiveTransition";
import {
  dispatchSavedGroupRevisionEvent,
  deriveChange,
} from "back-end/src/services/savedGroupRevisionEvents";
import {
  assertSavedGroupDeletable,
  loadSavedGroupReferences,
} from "back-end/src/services/savedGroups";
import { assertSavedGroupArchiveDependentsGuard } from "back-end/src/services/archiveDependentsGuard";
import { NotFoundError } from "back-end/src/util/errors";

// region POST /saved-groups

type CreateSavedGroupRequest = AuthRequest<
  CreateSavedGroupProps,
  Record<string, never>,
  { skipCycleCheck?: string }
>;

type CreateSavedGroupResponse = {
  status: 200;
  savedGroup: SavedGroupInterface;
};

/**
 * POST /saved-groups
 * Create a saved-group resource
 * @param req
 * @param res
 */
export const postSavedGroup = async (
  req: CreateSavedGroupRequest,
  res: Response<CreateSavedGroupResponse>,
) => {
  const context = getContextFromReq(req);
  const { org, userId } = context;
  const {
    groupName,
    owner,
    attributeKey,
    values,
    type,
    condition,
    description,
    projects,
  } = req.body;
  const skipCycleCheck = req.query.skipCycleCheck;

  if (!context.permissions.canCreateSavedGroup({ ...req.body })) {
    context.permissions.throwPermissionError();
  }

  if (projects) {
    await context.models.projects.ensureProjectsExist(projects);
  }

  let uniqValues: string[] | undefined = undefined;
  // If this is a condition group, make sure the condition is valid and not empty
  if (type === "condition") {
    const referencedGroups =
      await context.models.savedGroups.getReferencedWithoutValues(condition);
    const groupMap = new Map(referencedGroups.map((sg) => [sg.id, sg]));
    const conditionRes = validateCondition(
      condition,
      groupMap,
      skipCycleCheck === "1",
    );
    if (!conditionRes.success) {
      throw new Error(conditionRes.error);
    }
    if (conditionRes.empty) {
      throw new Error("Condition cannot be empty");
    }
  } else if (type === "list") {
    // If this is a list group, make sure the attributeKey is specified
    if (!attributeKey) {
      throw new Error("Must specify an attributeKey");
    }
    const attributeSchema = org.settings?.attributeSchema || [];
    const datatype = attributeSchema.find(
      (sdkAttr) => sdkAttr.property === attributeKey,
    )?.datatype;
    if (!datatype) {
      throw new Error("Unknown attributeKey");
    }
    if (!ID_LIST_DATATYPES.includes(datatype)) {
      throw new Error(
        "Cannot create an ID List for the given attribute key. Try using a Condition Group instead.",
      );
    }
    uniqValues = [...new Set(values)];
    // Check that the size is within the global limit as well as any limit imposed by the organization
    validateListSize(
      uniqValues,
      org.settings?.savedGroupSizeLimit,
      context.permissions.canBypassSavedGroupSizeLimit(projects),
    );
  }
  if (
    typeof description === "string" &&
    description.length > MAX_SAVED_GROUP_DESCRIPTION_LENGTH
  ) {
    throw new Error(
      `Description must be at most ${MAX_SAVED_GROUP_DESCRIPTION_LENGTH} characters`,
    );
  }

  const savedGroup = await context.models.savedGroups.create({
    values: uniqValues,
    type,
    condition,
    groupName,
    owner: owner || userId,
    attributeKey,
    description,
    projects,
  });

  // Create an initial "live" revision to represent the created state
  await ensureLiveRevisionExists(
    context,
    "saved-group",
    savedGroup as unknown as Record<string, unknown> & {
      id: string;
      owner?: string;
      dateCreated?: Date;
    },
  );

  return res.status(200).json({
    status: 200,
    savedGroup,
  });
};

// endregion POST /saved-groups

// region GET /saved-groups

type GetSavedGroupsResponse = {
  status: 200;
  savedGroups: SavedGroupWithoutValues[];
};

// GET /saved-groups
// List for the Saved Groups admin page: includes `condition` (preview/search/
// sort) but omits `values`. Unlike `/organization/definitions`, which drops
// both heavy fields because it loads on every page.
export const getSavedGroups = async (
  req: AuthRequest,
  res: Response<GetSavedGroupsResponse>,
) => {
  const context = getContextFromReq(req);
  const savedGroups = await context.models.savedGroups.getAllWithoutValues();
  return res.status(200).json({ status: 200, savedGroups });
};

// endregion GET /saved-groups

// region GET /saved-groups/:id

type GetSavedGroupRequest = AuthRequest<Record<string, never>, { id: string }>;

type GetSavedGroupResponse = {
  status: 200;
  savedGroup: SavedGroupInterface;
};

/**
 * GET /saved-groups/:id
 * Fetch a saved-group resource
 * @param req
 * @param res
 */
export const getSavedGroup = async (
  req: GetSavedGroupRequest,
  res: Response<GetSavedGroupResponse>,
) => {
  const context = getContextFromReq(req);
  const { id } = req.params;

  if (!id) {
    throw new Error("Must specify Saved Group id");
  }

  const savedGroup = await context.models.savedGroups.getById(id);

  if (!savedGroup) {
    throw new NotFoundError("Could not find Saved Group");
  }

  return res.status(200).json({
    status: 200,
    savedGroup,
  });
};

// endregion GET /saved-groups/:id

// region POST /saved-groups/:id/add-items and /remove-items

/**
 * Add or remove items on an ID-list Saved Group — one flow, two verbs. The
 * endpoints differ only in how `newValues` is computed; sharing the rest
 * keeps the landing rules from drifting.
 */
type ItemsMutation = {
  /** "add items to" / "remove items from". */
  verb: string;
  /** "add to group" / "remove from group". */
  shortVerb: string;
  /** "add" / "remove". */
  bareVerb: string;
  apply(baseValues: string[], items: string[]): string[];
};

type SavedGroupItemsRequest = AuthRequest<{ items: string[] }, { id: string }>;
type SavedGroupItemsResponse =
  | { status: 200; requiresApproval?: false; revision?: Revision }
  | { status: 202; requiresApproval: boolean; revision: Revision };

const mutateSavedGroupItems =
  (mutation: ItemsMutation) =>
  async (
    req: SavedGroupItemsRequest,
    res: Response<SavedGroupItemsResponse | ApiErrorResponse>,
  ) => {
    const context = getContextFromReq(req);
    const { org } = context;
    const { id } = req.params;
    const { items } = req.body;

    if (!id) {
      throw new Error("Must specify Saved Group id");
    }

    const savedGroup = await context.models.savedGroups.getById(id);

    if (!savedGroup) {
      throw new NotFoundError("Could not find Saved Group");
    }

    if (
      !context.permissions.canRevisionAction(
        "saved-group",
        "draft",
        savedGroup,
        NO_ENVIRONMENT_BINDING,
      )
    ) {
      context.permissions.throwPermissionError();
    }

    if (savedGroup.type !== "list") {
      throw new Error(`Can only ${mutation.verb} ID list saved groups`);
    }

    if (!items) {
      throw new Error(`Must specify items to ${mutation.shortVerb}`);
    }

    if (!Array.isArray(items)) {
      throw new Error(`Must provide a list of items to ${mutation.bareVerb}`);
    }

    const attributeSchema = org.settings?.attributeSchema || [];
    const datatype = attributeSchema.find(
      (sdkAttr) => sdkAttr.property === savedGroup.attributeKey,
    )?.datatype;
    if (!datatype) {
      throw new Error("Unknown attributeKey");
    }
    if (!ID_LIST_DATATYPES.includes(datatype)) {
      throw new Error(
        `Cannot ${mutation.verb} this group. The attribute key's datatype is not supported.`,
      );
    }

    const approvalRequired = isRevisionRequired(context, "saved-group", id);
    // Without approvals this call lands the change live immediately, so it takes
    // publish on top of draft. Revert authority is no substitute: a membership
    // edit is never a pure restore. With approvals on, the change only stages a
    // draft and the publish gate runs when someone lands it.
    if (
      !approvalRequired &&
      !context.permissions.canRevisionAction(
        "saved-group",
        "publish",
        savedGroup,
        NO_ENVIRONMENT_BINDING,
      )
    ) {
      context.permissions.throwPermissionError();
    }
    if (
      !approvalRequired &&
      !getAdapter("saved-group").canBypassApproval(
        context,
        savedGroup as unknown as Record<string, unknown>,
      )
    ) {
      await assertNoLockingScheduledDraft(context, {
        type: "saved-group",
        id: savedGroup.id,
      });
    }

    await ensureLiveRevisionExists(
      context,
      "saved-group",
      savedGroup as unknown as Record<string, unknown> & {
        id: string;
        owner?: string;
        dateCreated?: Date;
      },
    );

    // When approval is required, stack the change on top of any existing open
    // draft so the user's pending changes accumulate. When approval isn't
    // required we'll merge immediately, so base the new values on the live
    // entity and force a fresh revision below — otherwise we'd merge a draft
    // that may contain unrelated pending changes (e.g. a groupName edit) and
    // mark them as merged even though `savedGroups.update` only applies the
    // values change.
    let baseValues: string[] = savedGroup.values ?? [];
    // Whether an open draft already existed (so we emit revision.updated rather
    // than revision.created when stacking onto it).
    let hadOpenDraft = false;
    if (approvalRequired) {
      const existingRevision =
        await context.models.revisions.getOpenByTargetAndAuthor(
          "saved-group",
          id,
          context.userId,
        );
      hadOpenDraft = !!existingRevision;
      if (existingRevision) {
        const currentState = applyPatchToSnapshot(
          existingRevision.target.snapshot as SavedGroupInterface,
          normalizeProposedChanges(existingRevision.target.proposedChanges),
        );
        baseValues = currentState.values ?? [];
      }
    }
    const newValues = mutation.apply(baseValues, items);
    validateListSize(
      newValues,
      org.settings?.savedGroupSizeLimit,
      context.permissions.canBypassSavedGroupSizeLimit(savedGroup.projects),
    );

    let revision = await createOrUpdateRevision(
      context,
      "saved-group",
      savedGroup as unknown as Record<string, unknown> & { id: string },
      [{ op: "replace", path: "/values", value: newValues }],
      {
        // replaceChanges: false (default) — merge with any existing proposed ops
        forceCreate: !approvalRequired, // keep any pre-existing draft untouched
      },
    );

    // When approval isn't required, merge the revision immediately so the
    // caller's change takes effect instead of leaving a stranded draft. Claim the
    // (CAS-guarded) merge before the live write so a concurrent discard can't
    // orphan a half-applied change; reopen if the write then fails.
    if (!approvalRequired) {
      // Kept for compensation: the claim overwrites `revision` with the merged row.
      const priorRevision = revision;
      revision = await context.models.revisions.merge(
        revision.id,
        context.userId,
        { bypass: false },
      );
      let landedDoc: Record<string, unknown> | null = null;
      try {
        // Guarded on the pre-image; the merge claim above guards the revision
        // only. The write reports its landed doc so a post-write failure can
        // put live state back, not just un-merge.
        await runGuardedWrite("saved-group", savedGroup.id, () =>
          context.models.savedGroups.updateIfUnchanged(
            savedGroup,
            { values: newValues },
            undefined,
            {
              onWritten: (doc: unknown) => {
                landedDoc = doc as Record<string, unknown>;
              },
            },
          ),
        );
      } catch (e) {
        try {
          // Live back first, then un-merge — ordering and guards live in
          // `compensateFailedLanding`.
          await compensateFailedLanding({
            context,
            entityType: "saved-group",
            entity: savedGroup as unknown as Record<string, unknown> & {
              id: string;
            },
            persisted: landedDoc,
            changes: { values: newValues } as Record<string, unknown>,
            unmerge: () =>
              context.models.revisions.reopenAfterFailedApply(
                revision.id,
                context.userId,
                priorRevision,
                mergePinOf(revision),
              ),
          });
        } catch {
          // ignore — surface the original update error
        }
        throw e;
      }
      await dispatchSavedGroupRevisionEvent(context, revision, {
        type: "published",
      });
      return res.status(200).json({
        status: 200,
        requiresApproval: false,
        revision,
      });
    }

    await dispatchSavedGroupRevisionEvent(
      context,
      revision,
      hadOpenDraft
        ? { type: "updated", change: "values" }
        : { type: "created" },
    );
    return res.status(202).json({
      status: 202,
      requiresApproval: approvalRequired,
      revision,
    });
  };

export const postSavedGroupAddItems = mutateSavedGroupItems({
  verb: "add items to",
  shortVerb: "add to group",
  bareVerb: "add",
  apply: (baseValues, items) => [...new Set([...baseValues, ...items])],
});

export const postSavedGroupRemoveItems = mutateSavedGroupItems({
  verb: "remove items from",
  shortVerb: "remove from group",
  bareVerb: "remove",
  apply: (baseValues, items) => {
    const toRemove = new Set(items);
    return baseValues.filter((value: string) => !toRemove.has(value));
  },
});

// endregion POST /saved-groups/:id/remove-items

// region PUT /saved-groups/:id

type PutSavedGroupRequest = AuthRequest<
  UpdateSavedGroupProps,
  { id: string },
  {
    skipCycleCheck?: string;
    bypassApproval?: string;
    autoPublish?: string;
    revisionId?: string;
    forceCreateRevision?: string;
    title?: string;
    comment?: string;
    revertedFrom?: string;
  }
>;

// Cap on a single conflict value shipped back for display in a 409.
const MAX_CONFLICT_VALUE_BYTES = 20_000;

type PutSavedGroupResponse =
  | {
      status: 200;
      requiresApproval?: false;
      revision?: Revision;
    }
  | {
      status: 202;
      requiresApproval: boolean;
      revision: Revision;
    }
  | {
      status: 409;
      message: string;
      conflict: DraftConflict<Record<string, unknown>>;
    };

/**
 * PUT /saved-groups/:id
 * Update one saved-group resource
 * @param req
 * @param res
 */
export const putSavedGroup = async (
  req: PutSavedGroupRequest,
  res: Response<PutSavedGroupResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);
  const { org } = context;
  const {
    groupName,
    owner,
    values,
    condition,
    currentUploadVersion,
    environmentOverrides,
    description,
    projects,
    archived,
    baseline,
  } = req.body;
  const skipCycleCheck = req.query.skipCycleCheck;
  const { id } = req.params;

  if (!id) {
    throw new Error("Must specify Saved Group id");
  }

  const savedGroup = await context.models.savedGroups.getById(id);

  if (!savedGroup) {
    throw new NotFoundError("Could not find Saved Group");
  }

  // A request that touches nothing but `archived` is a pure archive/unarchive
  // (what the archive modal sends), and rides its landing authority alone — a
  // delete-only role can take a group out of service without edit rights.
  const archiveOnlyRequest =
    typeof req.body.archived === "boolean" &&
    Object.keys(req.body).every(
      (k) => k === "archived" || k === "ignoreWarnings",
    );
  const canLandArchive =
    archiveOnlyRequest &&
    !!req.body.archived !== !!savedGroup.archived &&
    canLandArchivedState({
      permissions: context.permissions,
      model: "saved-group",
      entity: savedGroup,
      archived: !!req.body.archived,
    });

  // Permission check always runs regardless of approval flow status
  const canDraftEntity = context.permissions.canRevisionAction(
    "saved-group",
    "draft",
    savedGroup,
    NO_ENVIRONMENT_BINDING,
  );

  // Restoring a previously-published revision is its own atom, so a revert-only
  // role (no draft authority) still gets in when the request names a revert
  // target. What it may then WRITE is narrowed to a pure restoration below, so
  // this cannot be used to author arbitrary drafts. Mirrors the constant twin.
  const canRideRevert =
    !!req.query.revertedFrom &&
    context.permissions.canRevisionAction(
      "saved-group",
      "revert",
      savedGroup,
      NO_ENVIRONMENT_BINDING,
    );

  if (!canLandArchive && !canDraftEntity && !canRideRevert) {
    context.permissions.throwPermissionError();
  }

  const approvalRequired = isRevisionRequired(context, "saved-group", id);

  // If updating a specific revision, fetch it to compare against merged state
  const revisionId = req.query.revisionId;
  let targetRevision: Revision | null = null;
  let comparisonBase: SavedGroupInterface = savedGroup;

  // Set when comparing against a draft; tells the client a fork keeps both versions.
  let draftComparisonVersion: number | undefined;

  if (revisionId) {
    targetRevision = await context.models.revisions.getByIdReadable(revisionId);
    // Writing `archived` into a PINNED revision is a write into someone else's
    // draft: it makes that draft delete-class, so its author — a publisher
    // without delete — could no longer publish their own work.
    // `archiveOnlyRequest` inspects only the body, so it does not cover this
    // query-param path.
    if (
      targetRevision &&
      typeof archived === "boolean" &&
      !canWriteArchiveIntoDraft({
        permissions: context.permissions,
        model: "saved-group",
        entity: savedGroup,
        revision: targetRevision,
        userId: context.userId,
      })
    ) {
      context.permissions.throwPermissionError();
    }
    if (targetRevision && targetRevision.target.type === "saved-group") {
      // Apply patch ops to snapshot to get current state of the revision
      const patchedSnapshot = applyPatchToSnapshot(
        targetRevision.target.snapshot as SavedGroupInterface,
        normalizeProposedChanges(targetRevision.target.proposedChanges),
      );
      comparisonBase = { ...savedGroup, ...patchedSnapshot };
      draftComparisonVersion = targetRevision.version ?? 0;
    }
  }

  if (baseline) {
    const incoming: Record<string, unknown> = {
      groupName,
      owner,
      values,
      condition,
      currentUploadVersion,
      environmentOverrides,
      description,
      projects,
    };
    const base: Record<string, unknown> = {
      ...comparisonBase,
      // The form sends no overrides as `{}`; older groups have no field
      environmentOverrides: comparisonBase.environmentOverrides ?? {},
    };
    const contested = Object.keys(baseline).filter((k) => {
      const loaded = (baseline as Record<string, unknown>)[k];
      if (draftValuesEqual(loaded, base[k])) return false;
      // Someone else changed it; only a differing submission is contested.
      return (
        incoming[k] !== undefined && !draftValuesEqual(incoming[k], base[k])
      );
    });
    if (contested.length) {
      const current: Record<string, unknown> = Object.fromEntries(
        Object.keys(baseline).map((k) => [k, base[k]]),
      );
      // Withhold huge lists; the client offers reload instead of merge choices.
      const omittedFields = Object.keys(current).filter(
        (k) =>
          Array.isArray(current[k]) &&
          JSON.stringify(current[k]).length > MAX_CONFLICT_VALUE_BYTES,
      );
      for (const k of omittedFields) delete current[k];
      return res.status(409).json({
        status: 409,
        message:
          "This saved group was changed by someone else after you loaded it. Review their version before saving.",
        conflict: {
          entityId: savedGroup.id,
          current,
          liveVersion: 0,
          draftVersion: draftComparisonVersion,
          omittedFields: omittedFields.length ? omittedFields : undefined,
          merge: {
            contested: contested.map((k) => ({ key: k, fields: [k] })),
            theirFields: [],
            yourFields: [],
          },
        },
      });
    }
  }

  // Helper to check if a value actually changed
  // If newVal is null/undefined, don't treat it as a change (form sends null for untouched fields)
  const hasChanged = (newVal: unknown, oldVal: unknown): boolean => {
    // If new value is null/undefined, assume field wasn't intentionally changed
    if (newVal == null) {
      return false;
    }
    // If old value is null/undefined but new value exists, that's a change
    if (oldVal == null) {
      return true;
    }
    // Otherwise use deep equality
    return !isEqual(newVal, oldVal);
  };

  const fieldsToUpdate: UpdateSavedGroupProps = {};

  if (
    typeof groupName !== "undefined" &&
    hasChanged(groupName, comparisonBase.groupName)
  ) {
    fieldsToUpdate.groupName = groupName;
  }
  if (typeof owner !== "undefined" && hasChanged(owner, comparisonBase.owner)) {
    fieldsToUpdate.owner = owner;
  }
  if (
    savedGroup.type === "list" &&
    values &&
    hasChanged(values, comparisonBase.values)
  ) {
    fieldsToUpdate.values = values;
    // Check that the size is within the global limit as well as any limit imposed by the organization
    validateListSize(
      values,
      org.settings?.savedGroupSizeLimit,
      context.permissions.canBypassSavedGroupSizeLimit(savedGroup.projects),
    );
  }
  if (
    savedGroup.type === "condition" &&
    condition &&
    hasChanged(condition, comparisonBase.condition)
  ) {
    // With skipCycleCheck=1 (importers, which create groups over several
    // passes) only an unusable nested group is rejected; missing, cyclic and
    // too-deep references are left for the user to fix later.
    const referencedGroups =
      await context.models.savedGroups.getReferencedWithoutValues(condition);
    const groupMap = new Map(referencedGroups.map((sg) => [sg.id, sg]));
    // Include the updated condition in the savedGroupsObj for validation
    groupMap.set(savedGroup.id, {
      ...savedGroup,
      condition,
    });
    const conditionRes = validateCondition(
      condition,
      groupMap,
      skipCycleCheck === "1",
    );
    if (!conditionRes.success) {
      throw new Error(conditionRes.error);
    }
    if (conditionRes.empty) {
      throw new Error("Condition cannot be empty");
    }

    fieldsToUpdate.condition = condition;
  }
  if (
    savedGroup.type === "remote" &&
    currentUploadVersion !== undefined &&
    hasChanged(currentUploadVersion, comparisonBase.currentUploadVersion)
  ) {
    // Checked now too, since a draft doesn't write the group until it's
    // published
    await assertUsableUploadVersion(
      context,
      savedGroup.id,
      currentUploadVersion,
    );
    fieldsToUpdate.currentUploadVersion = currentUploadVersion;
  }
  if (
    savedGroup.type === "remote" &&
    environmentOverrides !== undefined &&
    !isEqual(environmentOverrides, comparisonBase.environmentOverrides ?? {})
  ) {
    for (const [environment, override] of Object.entries(
      environmentOverrides,
    )) {
      if (
        !isEqual(override, comparisonBase.environmentOverrides?.[environment])
      ) {
        await assertValidEnvironmentOverride(
          context,
          savedGroup.id,
          environment,
          override,
        );
      }
    }
    fieldsToUpdate.environmentOverrides = environmentOverrides;
  }
  if (hasChanged(description, comparisonBase.description)) {
    if (
      typeof description === "string" &&
      description.length > MAX_SAVED_GROUP_DESCRIPTION_LENGTH
    ) {
      throw new Error(
        `Description must be at most ${MAX_SAVED_GROUP_DESCRIPTION_LENGTH} characters`,
      );
    }
    fieldsToUpdate.description = description;
  }
  if (hasChanged(projects, comparisonBase.projects)) {
    if (projects) {
      await context.models.projects.ensureProjectsExist(projects);
    }
    // Taking a group INTO a project is a write there, so the destination needs
    // authoring rights too — via the shared helper that decides what a
    // destination is.
    if (
      !holdsMoveDestination({
        permissions: context.permissions,
        model: "saved-group",
        action: "draft",
        existing: comparisonBase,
        proposed: { ...comparisonBase, projects: projects ?? [] },
      })
    ) {
      context.permissions.throwPermissionError();
    }
    fieldsToUpdate.projects = projects;
  }
  if (hasChanged(archived, comparisonBase.archived)) {
    // Gate only live-state transitions.
    if (!!archived !== !!savedGroup.archived) {
      const canLand = canLandArchivedState({
        permissions: context.permissions,
        model: "saved-group",
        entity: savedGroup,
        archived: !!archived,
      });
      const canStage =
        canLand ||
        canStageArchiveDraft({
          permissions: context.permissions,
          model: "saved-group",
          entity: savedGroup,
          archived: !!archived,
        });
      if (!canStage) {
        context.permissions.throwPermissionError();
      }
    }
    fieldsToUpdate.archived = archived;
  }

  // Soft-warn (bypassable by ignoreWarnings) on the archive transition when the
  // saved group is still referenced. Same gate as the REST archive endpoint and
  // the front-end SavedGroupArchiveModal. Only archiving is guarded; unarchiving
  // is always allowed.
  if (fieldsToUpdate.archived === true && !comparisonBase.archived) {
    await assertSavedGroupArchiveDependentsGuard(
      context,
      { id },
      { armed: false },
    );
  }

  const forceCreateRevision = req.query.forceCreateRevision === "1";
  const bypassApproval = req.query.bypassApproval === "1";
  const autoPublish = req.query.autoPublish === "1";
  const title = req.query.title;
  const comment = req.query.comment;
  const revertedFrom = req.query.revertedFrom;

  // All edits flow through the revision system: if no draft-intent flag was
  // provided (revisionId/forceCreateRevision) we treat the request as an
  // implicit auto-publish so the change is still tracked as a revision and
  // merged immediately when approval isn't required.
  const wantsDraft = !!revisionId || forceCreateRevision;
  const wantsMerge = bypassApproval || autoPublish || !wantsDraft;

  // If there are no changes and the caller didn't ask for a new empty draft
  // or an explicit publish action, short-circuit.
  if (
    Object.keys(fieldsToUpdate).length === 0 &&
    !forceCreateRevision &&
    !bypassApproval &&
    !autoPublish
  ) {
    return res.status(200).json({
      status: 200,
    });
  }

  await ensureLiveRevisionExists(
    context,
    "saved-group",
    savedGroup as unknown as Record<string, unknown> & {
      id: string;
      owner?: string;
      dateCreated?: Date;
    },
  );

  const patchOps = buildPatchOps(fieldsToUpdate as Record<string, unknown>);

  // Resolved once (only for a request that names a revert target) and consulted
  // by both the write-narrowing check and the landing gate below.
  const pureRevertPatch = revertedFrom
    ? await isPureRevertPatch(context, {
        revertedFrom,
        entityType: "saved-group",
        entityId: savedGroup.id,
        patchOps,
      })
    : false;

  // A caller who got in on revert authority alone may only write a revision that
  // purely restores the named published revision. The change set comes from the
  // caller's body, so a valid `revertedFrom` id must never front arbitrary values.
  if (!canLandArchive && !canDraftEntity && !pureRevertPatch) {
    context.permissions.throwPermissionError();
  }

  // Landing a change live is publish-class, not edit-class. Checked before the
  // revision is created so a blocked publish leaves nothing behind. A pure
  // archive carries its own landing authority (checked above), so it's exempt.
  // Revert authority also lands one, but only once the ops are proven to restore
  // the named revision.
  const willPublish =
    wantsMerge && (!approvalRequired || bypassApproval || autoPublish);
  if (
    willPublish &&
    !canLandArchive &&
    !context.permissions.canRevisionAction(
      "saved-group",
      "publish",
      savedGroup,
    ) &&
    !(
      pureRevertPatch &&
      context.permissions.canRevisionAction(
        "saved-group",
        "revert",
        savedGroup,
        NO_ENVIRONMENT_BINDING,
      )
    )
  ) {
    context.permissions.throwPermissionError();
  }
  // A landing that relocates the group takes PUBLISH in the destination — the
  // draft-authority destination check earlier in this handler covers staging
  // only. Without it, publish@A plus draft@B lands a move into B.
  if (
    willPublish &&
    !holdsMoveDestination({
      permissions: context.permissions,
      model: "saved-group",
      action: "publish",
      existing: savedGroup,
      proposed: { ...savedGroup, ...fieldsToUpdate },
      environments: NO_ENVIRONMENT_BINDING,
    })
  ) {
    context.permissions.throwPermissionError();
  }

  // When publishing or creating a fresh draft we force a new revision; an
  // implicit save while approval is required also forces one (wantsMerge but
  // can't merge yet). Otherwise we update the targeted draft.
  const forceCreate = wantsMerge || forceCreateRevision;

  // Delegate to the adapter so the multi-project bypass rule has a single
  // source of truth (also used by the generic revision controller).
  const canBypass = getAdapter("saved-group").canBypassApproval(
    context,
    savedGroup as unknown as Record<string, unknown>,
  );

  // bypassApproval is an explicit admin override — enforce it before the
  // revision is written, so a caller without the atom doesn't leave one behind.
  if (wantsMerge && bypassApproval && approvalRequired && !canBypass) {
    context.permissions.throwPermissionError();
  }
  if (willPublish && !canBypass) {
    await assertNoLockingScheduledDraft(context, {
      type: "saved-group",
      id: savedGroup.id,
    });
  }

  // autoPublish is the "metadata-only shortcut": it lets non-admins publish
  // changes immediately when the org has disabled metadata review. It must
  // NOT be usable to bypass full content review — otherwise any editor could
  // append `?autoPublish=1` to skip the approval flow. Enforce server-side
  // that autoPublish is only honoured when (a) the change is limited to
  // metadata fields AND metadata review is disabled, (b) it is a genuine
  // revert the org lets bypass approval, or (c) the caller has the admin
  // bypass permission. Checked before the revision is written.
  if (autoPublish && approvalRequired && !canBypass) {
    // A revert counts only when `revertedFrom` names a published revision of
    // this group and the changes restore its state. Mirrors config and constant.
    const revertSource = revertedFrom
      ? await context.models.revisions.getByIdReadable(revertedFrom)
      : null;
    let isRevertBypass = false;
    if (
      isValidRevertBypass({
        revision: revertSource,
        entityType: "saved-group",
        entityId: savedGroup.id,
        revertsBypassApproval: !!org.settings?.revertsBypassApproval,
      }) &&
      revertSource
    ) {
      const revertAdapter = getAdapter("saved-group");
      const targetSnap = revertAdapter.buildSnapshot(
        applyPatchToSnapshot(
          revertSource.target.snapshot as Record<string, unknown>,
          revertSource.target.proposedChanges,
        ),
      ) as Record<string, unknown>;
      const proposedSnap = revertAdapter.buildSnapshot(
        applyPatchToSnapshot(
          savedGroup as unknown as Record<string, unknown>,
          patchOps,
        ),
      ) as Record<string, unknown>;
      isRevertBypass = revertRestoresTargetSnapshot({
        changedFields: Object.keys(fieldsToUpdate),
        proposedSnapshot: proposedSnap,
        targetSnapshot: targetSnap,
      });
    }
    if (!isRevertBypass) {
      const isMetadataOnlyChange =
        Object.keys(fieldsToUpdate).length > 0 &&
        Object.keys(fieldsToUpdate).every((k) =>
          SAVED_GROUP_METADATA_FIELDS.has(k),
        );
      const metadataReviewRequired =
        getApprovalFlowSettings(
          org.settings?.approvalFlows,
          "saved-group",
          savedGroup.projects ?? [],
        )?.requireMetadataReview ?? true;
      if (!isMetadataOnlyChange || metadataReviewRequired) {
        context.permissions.throwPermissionError();
      }
    }
  }

  // When updating a revision, merge changes (don't replace) to preserve other fields
  let revision = await createOrUpdateRevision(
    context,
    "saved-group",
    savedGroup as unknown as Record<string, unknown> & { id: string },
    patchOps,
    {
      // replaceChanges: false (default) — merge with existing proposed changes
      forceCreate,
      title,
      comment,
      revertedFrom,
      // Only update a specific draft revision when we're staying in draft mode
      revisionId:
        wantsDraft && !bypassApproval && !autoPublish ? revisionId : undefined,
    },
  );

  if (wantsMerge) {
    const canImmediatelyMerge =
      !approvalRequired || bypassApproval || autoPublish;

    if (canImmediatelyMerge) {
      // Only record a bypass when the caller used the explicit admin override.
      // autoPublish / no-flag represent "approval wasn't required for this
      // change", which is a normal merge, not a bypass.
      const isBypass = approvalRequired && bypassApproval;

      // Claim the (CAS-guarded) merge before the live write so a concurrent
      // discard can't orphan a half-applied change; reopen if the write fails.
      // Kept for compensation: the claim overwrites `revision` with the merged row.
      const priorRevision = revision;
      revision = await context.models.revisions.merge(
        revision.id,
        context.userId,
        {
          bypass: isBypass,
        },
      );

      let landedDoc: Record<string, unknown> | null = null;
      try {
        // Guarded on the pre-image; reported from inside the write — see above.
        await runGuardedWrite("saved-group", savedGroup.id, () =>
          context.models.savedGroups.updateIfUnchanged(
            savedGroup,
            fieldsToUpdate,
            undefined,
            {
              onWritten: (doc: unknown) => {
                landedDoc = doc as Record<string, unknown>;
              },
            },
          ),
        );
      } catch (e) {
        try {
          // Live back first, then un-merge — ordering and guards live in
          // `compensateFailedLanding`.
          await compensateFailedLanding({
            context,
            entityType: "saved-group",
            entity: savedGroup as unknown as Record<string, unknown> & {
              id: string;
            },
            persisted: landedDoc,
            changes: fieldsToUpdate as Record<string, unknown>,
            unmerge: () =>
              context.models.revisions.reopenAfterFailedApply(
                revision.id,
                context.userId,
                priorRevision,
                mergePinOf(revision),
              ),
          });
        } catch {
          // ignore — surface the original update error
        }
        throw e;
      }

      // See the revert paths in revisionActions: a landing revert owes both events.
      await dispatchSavedGroupRevisionEvent(context, revision, {
        type: "published",
      });
      if (revision.revertedFrom) {
        await dispatchSavedGroupRevisionEvent(context, revision, {
          type: "reverted",
        });
      }

      return res.status(200).json({
        status: 200,
        revision,
      });
    }
  }

  await dispatchSavedGroupRevisionEvent(
    context,
    revision,
    forceCreate
      ? { type: "created" }
      : { type: "updated", change: deriveChange(patchOps) },
  );
  return res.status(202).json({
    status: 202,
    requiresApproval: approvalRequired,
    revision,
  });
};

// endregion PUT /saved-groups/:id

// region DELETE /saved-groups/:id

type DeleteSavedGroupRequest = AuthRequest<
  Record<string, never>,
  { id: string },
  Record<string, never>
>;

type DeleteSavedGroupResponse =
  | {
      status: 200;
    }
  | {
      status: number;
      message: string;
    };

/**
 * DELETE /saved-groups/:id
 * Delete one saved-group resource by ID
 * @param req
 * @param res
 */
export const deleteSavedGroup = async (
  req: DeleteSavedGroupRequest,
  res: Response<DeleteSavedGroupResponse>,
) => {
  const { id } = req.params;
  const context = getContextFromReq(req);

  const { org } = context;

  const savedGroup = await context.models.savedGroups.getById(id);

  if (!savedGroup) {
    res.status(403).json({
      status: 404,
      message: "Saved group not found",
    });
    return;
  }

  if (savedGroup.organization !== org.id) {
    res.status(403).json({
      status: 403,
      message: "You do not have access to this saved group",
    });
    return;
  }

  if (!context.permissions.canDeleteSavedGroup(savedGroup)) {
    context.permissions.throwPermissionError();
  }

  // Require the saved group to be archived first. Archive is reversible;
  // delete isn't, so this gives users an undo step. Archive itself still
  // flows through the approval system, but delete bypasses it.
  if (!savedGroup.archived) {
    res.status(400).json({
      status: 400,
      message: "Saved group must be archived before it can be deleted",
    });
    return;
  }

  // Reference integrity (orthogonal to the archived-first UX gate above): a
  // dangling group id silently flips live targeting, so block delete while any
  // feature/experiment/other saved group still references it.
  await assertSavedGroupDeletable(context, id);

  await context.models.savedGroups.delete(savedGroup);

  res.status(200).json({
    status: 200,
  });
};

// endregion DELETE /saved-groups/:id

// region GET /saved-groups/:id/references

type SavedGroupReferencesResponse =
  | {
      status: 200;
      features: { id: string; name: string; project?: string }[];
      experiments: {
        id: string;
        name: string;
        project?: string;
        projects?: string[];
      }[];
      contextualBandits: { id: string; name: string; project?: string }[];
      interleavings: { id: string; name: string; project?: string }[];
      savedGroups: { id: string; groupName: string; projects?: string[] }[];
    }
  | { message: string };

// GET /saved-groups/:id/references
// Returns features, experiments, and saved groups that reference this saved group.
// Checks direct references plus one level of saved-group chaining (saved groups whose
// condition directly contains this group's ID, and features/experiments that reference those).
export const getSavedGroupReferences = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<SavedGroupReferencesResponse>,
) => {
  const { id } = req.params;
  const context = getContextFromReq(req);

  const refs = await loadSavedGroupReferences(context, id);
  if (!refs) {
    res.status(404).json({ message: "Saved group not found" });
    return;
  }

  return res.status(200).json({
    status: 200,
    ...refs,
  });
};

// endregion GET /saved-groups/:id/references

export function validateListSize(
  values: Array<unknown>,
  savedGroupSizeLimit: number | undefined,
  canBypassSizeLimit: boolean,
) {
  if (
    savedGroupSizeLimit &&
    values.length > savedGroupSizeLimit &&
    !canBypassSizeLimit
  ) {
    throw new Error(
      `Your organization has imposed a maximum list length of ${savedGroupSizeLimit}`,
    );
  }
  if (new Blob([JSON.stringify(values)]).size > SAVED_GROUP_SIZE_LIMIT_BYTES) {
    throw new Error(
      `The maximum size for a list is ${formatByteSizeString(
        SAVED_GROUP_SIZE_LIMIT_BYTES,
      )}.`,
    );
  }
}

// region GET /saved-groups/draft-states

export const getSavedGroupDraftStates = async (
  req: AuthRequest<null, Record<string, never>, { ids?: string }>,
  res: Response,
) => {
  const context = getContextFromReq(req);
  const groupIds = parseIdsQuery(req.query.ids);
  const groups = await context.models.revisions.getActiveDraftStates(
    "saved-group",
    groupIds,
  );
  return res.status(200).json({ status: 200, groups });
};

// endregion GET /saved-groups/draft-states

// region GET /saved-groups/metadata

export const getSavedGroupsMetadata = async (
  req: AuthRequest<null, Record<string, never>, { ids: string }>,
  res: Response<{
    status: 200;
    savedGroups: SavedGroupMetadata[];
    // Groups the requested ones reach that no longer exist, so rules can say
    // they're broken
    missingIds: string[];
  }>,
) => {
  const context = getContextFromReq(req);
  const ids = [...new Set(parseIdsQuery(req.query.ids))];
  const savedGroups =
    await context.models.savedGroups.getMetadataWithNested(ids);
  const missingIds = await context.models.savedGroups.getMissingIds([
    ...findAllReferencedSavedGroupIds(
      ids,
      new Map(savedGroups.map((group) => [group.id, group])),
    ),
  ]);
  return res.status(200).json({ status: 200, savedGroups, missingIds });
};

// endregion GET /saved-groups/metadata

// region remote saved group uploads

export const postSavedGroupWarehouseImport = async (
  req: AuthRequest<{ source: SavedGroupWarehouseImportSource }, { id: string }>,
  res: Response<{
    status: 200;
    warehouseImport: SavedGroupWarehouseImportResponse;
  }>,
) => {
  const context = getContextFromReq(req);
  const started = await startWarehouseImport(
    context,
    req.params.id,
    req.body.source,
  );
  return res.status(200).json({
    status: 200,
    warehouseImport: toSavedGroupWarehouseImportResponse(started),
  });
};

export const getSavedGroupWarehouseImport = async (
  req: AuthRequest<never, { id: string; importId: string }>,
  res: Response<{
    status: 200;
    warehouseImport: SavedGroupWarehouseImportResponse;
  }>,
) => {
  const context = getContextFromReq(req);
  const found = await getWarehouseImport(
    context,
    req.params.id,
    req.params.importId,
  );
  return res.status(200).json({
    status: 200,
    warehouseImport: toSavedGroupWarehouseImportResponse(found),
  });
};

export const getSavedGroupUploads = async (
  req: AuthRequest<
    never,
    { id: string },
    { limit?: string; offset?: string; versions?: string }
  >,
  res: Response<{ status: 200; uploads: ApiSavedGroupUpload[]; total: number }>,
) => {
  const context = getContextFromReq(req);
  const { limit, offset } = validatePagination(
    z.object(paginationQueryFields).parse(omit(req.query, "versions")),
  );
  // Checked by the router as comma-separated numbers
  const versions = req.query.versions?.split(",").map(Number);
  const { uploads, total } = await listRemoteSavedGroupUploads(
    context,
    req.params.id,
    // Asking for specific versions returns all of them, not one page
    versions
      ? { limit: versions.length, offset: 0, versions }
      : { limit, offset },
  );
  return res.status(200).json({ status: 200, uploads, total });
};

export const postSavedGroupUploadUrl = async (
  req: AuthRequest<never, { id: string }>,
  res: Response<
    { status: 200 } & Awaited<ReturnType<typeof getRemoteSavedGroupUploadUrl>>
  >,
) => {
  const context = getContextFromReq(req);
  const upload = await getRemoteSavedGroupUploadUrl(context, req.params.id);
  return res.status(200).json({ status: 200, ...upload });
};

export const postSavedGroupUpload = async (
  req: AuthRequest<{ fileKey: string; fileName?: string }, { id: string }>,
  res: Response<{ status: 200; upload: ApiSavedGroupUpload }>,
) => {
  const context = getContextFromReq(req);
  const upload = await createRemoteSavedGroupUpload(
    context,
    req.params.id,
    req.body.fileKey,
    req.body.fileName,
  );
  return res.status(200).json({ status: 200, upload });
};

export const getSavedGroupUpload = async (
  req: AuthRequest<never, { id: string; version: string }>,
  res: Response<{ status: 200 } & SavedGroupUploadDetails>,
) => {
  const context = getContextFromReq(req);
  const details = await getRemoteSavedGroupUploadDetails(
    context,
    req.params.id,
    // Checked by the router as a positive integer
    Number(req.params.version),
  );
  return res.status(200).json({ status: 200, ...details });
};

export const getSavedGroupUploadDownloadUrl = async (
  req: AuthRequest<never, { id: string; version: string }>,
  res: Response<{ status: 200; url: string }>,
) => {
  const context = getContextFromReq(req);
  const url = await getRemoteSavedGroupUploadDownloadUrl(
    context,
    req.params.id,
    // Checked by the router as a positive integer
    Number(req.params.version),
  );
  return res.status(200).json({ status: 200, url });
};

export const deleteSavedGroupUpload = async (
  req: AuthRequest<never, { id: string; version: string }>,
  res: Response<{ status: 200 }>,
) => {
  const context = getContextFromReq(req);
  await deleteRemoteSavedGroupUpload(
    context,
    req.params.id,
    // Checked by the router as a positive integer
    Number(req.params.version),
  );
  return res.status(200).json({ status: 200 });
};

// endregion remote saved group uploads
