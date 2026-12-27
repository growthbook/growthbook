import { isEqual } from "lodash";
import { Revision } from "shared/enterprise";
import { validateCondition, withEnvironmentOverride } from "shared/util";
import { updateSavedGroupValidator } from "shared/validators";
import { UpdateSavedGroupProps } from "shared/types/saved-group";
import { canUseRestApiBypassSetting } from "back-end/src/api/features/reviewBypass";
import type { BypassedGate } from "back-end/src/revisions/publishGates";
import { landDirectChange } from "back-end/src/revisions/revertActions";
import { runGuardedWrite } from "back-end/src/revisions/landingSequence";
import { holdsMoveDestination } from "back-end/src/revisions/moveAuthority";
import { resolveOwnerEmail } from "back-end/src/services/owner";
import {
  assertUsableUploadVersion,
  assertValidEnvironmentOverride,
} from "back-end/src/services/remoteSavedGroups";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { validateListSize } from "back-end/src/routers/saved-group/saved-group.controller";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { getAdapter } from "back-end/src/revisions";
import {
  assertNoLockingScheduledDraft,
  buildPatchOps,
  ensureLiveRevisionExists,
} from "back-end/src/revisions/util";
import { dispatchSavedGroupRevisionEvent } from "back-end/src/services/savedGroupRevisionEvents";
import { assertValidDescription } from "./validations";

export const updateSavedGroup = createApiRequestHandler(
  updateSavedGroupValidator,
)(async (req) => {
  const {
    name,
    description,
    values,
    condition,
    owner,
    projects,
    currentUploadVersion,
    environmentOverrides,
  } = req.body;
  const bypassApproval = req.body.bypassApproval === true;

  const { id } = req.params;

  const savedGroup = await req.context.models.savedGroups.getById(id);

  if (!savedGroup) {
    throw new NotFoundError(`Unable to locate the saved-group: ${id}`);
  }

  // Authoring gate; the landing gate is below. A move is checked on both sides
  // — you need authoring rights in the projects you're taking it out of and the
  // ones you're putting it into.
  if (
    !req.context.permissions.canRevisionAction(
      "saved-group",
      "draft",
      savedGroup,
    ) ||
    !req.context.permissions.canRevisionAction("saved-group", "draft", {
      projects: req.body.projects ?? savedGroup.projects ?? [],
    })
  ) {
    req.context.permissions.throwPermissionError();
  }

  // Sanity check to make sure arguments match the saved group type
  if (savedGroup.type === "condition" && values && values.length > 0) {
    throw new Error("Cannot specify values for condition groups");
  }
  if (savedGroup.type === "list" && condition && condition !== "{}") {
    throw new Error("Cannot specify a condition for list groups");
  }
  if (
    savedGroup.type === "remote" &&
    (values?.length || (condition && condition !== "{}"))
  ) {
    throw new BadRequestError(
      "Remote Saved Groups get their values from uploads. Use POST /saved-groups/{id}/upload-url, then POST /saved-groups/{id}/uploads.",
    );
  }

  const fieldsToUpdate: UpdateSavedGroupProps = {};

  if (typeof name !== "undefined" && name !== savedGroup.groupName) {
    fieldsToUpdate.groupName = name;
  }
  if (typeof owner !== "undefined") {
    fieldsToUpdate.owner = owner;
  }
  if (
    typeof description !== "undefined" &&
    description !== (savedGroup.description ?? "")
  ) {
    assertValidDescription(description);
    fieldsToUpdate.description = description;
  }
  if (
    savedGroup.type === "list" &&
    values &&
    !isEqual(values, savedGroup.values)
  ) {
    fieldsToUpdate.values = values;
    validateListSize(
      values,
      req.context.org.settings?.savedGroupSizeLimit,
      req.context.permissions.canBypassSavedGroupSizeLimit(savedGroup.projects),
    );
  }
  if (
    savedGroup.type === "condition" &&
    condition !== undefined &&
    condition !== savedGroup.condition
  ) {
    const referencedGroups =
      await req.context.models.savedGroups.getReferencedWithoutValues(
        condition,
      );
    const groupMap = new Map(referencedGroups.map((sg) => [sg.id, sg]));
    // Include the updated condition in the groupMap for validation
    groupMap.set(savedGroup.id, {
      ...savedGroup,
      condition,
    });

    const conditionRes = validateCondition(condition, groupMap);
    if (!conditionRes.success) {
      throw new Error(conditionRes.error);
    }
    if (conditionRes.empty) {
      throw new Error("Condition cannot be empty");
    }

    fieldsToUpdate.condition = condition;
  }
  if (
    typeof currentUploadVersion !== "undefined" &&
    currentUploadVersion !== savedGroup.currentUploadVersion
  ) {
    if (savedGroup.type !== "remote") {
      throw new BadRequestError(
        "Only remote Saved Groups can have a currentUploadVersion",
      );
    }
    // Checked now too, since a draft doesn't write the group until it's
    // published
    await assertUsableUploadVersion(
      req.context,
      savedGroup.id,
      currentUploadVersion,
    );
    fieldsToUpdate.currentUploadVersion = currentUploadVersion;
  }
  if (environmentOverrides && Object.keys(environmentOverrides).length) {
    if (savedGroup.type !== "remote") {
      throw new BadRequestError(
        "Only remote Saved Groups can have environmentOverrides",
      );
    }
    // Merged into the current overrides, so unlisted environments keep theirs
    let next = savedGroup.environmentOverrides ?? {};
    for (const [environment, override] of Object.entries(
      environmentOverrides,
    )) {
      if (override && !isEqual(override, next[environment])) {
        await assertValidEnvironmentOverride(
          req.context,
          savedGroup.id,
          environment,
          override,
        );
      }
      next = withEnvironmentOverride(next, environment, override);
    }
    if (!isEqual(next, savedGroup.environmentOverrides ?? {})) {
      fieldsToUpdate.environmentOverrides = next;
    }
  }
  // Only update project scoping when explicitly provided in the request.
  // Requests that only update values/condition should preserve existing scope.
  if (
    typeof projects !== "undefined" &&
    !isEqual(savedGroup.projects, projects)
  ) {
    if (projects) {
      await req.context.models.projects.ensureProjectsExist(projects);
    }
    fieldsToUpdate.projects = projects;
  }

  // If there are no changes, return early
  if (Object.keys(fieldsToUpdate).length === 0) {
    return {
      savedGroup: await resolveOwnerEmail(
        req.context.models.savedGroups.toApiInterface(savedGroup),
        req.context,
      ),
    };
  }

  const adapter = getAdapter("saved-group");

  if (
    !req.context.permissions.canRevisionAction(
      "saved-group",
      "publish",
      savedGroup,
    )
  ) {
    req.context.permissions.throwPermissionError();
  }
  // Landing a move takes publish in the destination too.
  if (
    !holdsMoveDestination({
      permissions: req.context.permissions,
      model: "saved-group",
      action: "publish",
      existing: savedGroup,
      proposed: {
        ...savedGroup,
        ...(projects === undefined ? {} : { projects }),
      },
    })
  ) {
    req.context.permissions.throwPermissionError();
  }

  const patchOps = buildPatchOps(fieldsToUpdate as Record<string, unknown>);
  const approvalRequired = adapter.isApprovalRequiredForRevision
    ? adapter.isApprovalRequiredForRevision(req.context, {
        target: { proposedChanges: patchOps },
      } as unknown as Revision)
    : adapter.isApprovalRequired(req.context);

  const bypassedGates: BypassedGate[] = [];
  // Scope the bypass permission to the *existing* group's projects so a
  // `projects` move can't be paired with bypass-merge to launder a permission gap.
  const canBypass =
    canUseRestApiBypassSetting(req) ||
    adapter.canBypassApproval(
      req.context,
      savedGroup as Parameters<typeof adapter.canBypassApproval>[1],
    );
  if (approvalRequired) {
    if (!bypassApproval) {
      throw new BadRequestError(
        "This organization requires approvals on saved groups. " +
          `Use \`POST /saved-groups-revisions/${savedGroup.id}\` to open a draft, ` +
          'or pass `{ "bypassApproval": true }` if you have the `bypassApprovalSavedGroups` permission.',
      );
    }
    if (!canBypass) {
      req.context.permissions.throwPermissionError();
    }
    // Named in the response like every other publish surface — without it a caller
    // cannot tell a publish that needed no approval from one that stepped over a
    // live requirement.
    bypassedGates.push({
      type: "approval-required",
      outcome: "bypassed",
      via: canUseRestApiBypassSetting(req)
        ? "restApiBypassesReviews"
        : "bypassApprovalPermission",
    });
  }

  if (!canBypass) {
    await assertNoLockingScheduledDraft(req.context, {
      type: "saved-group",
      id: savedGroup.id,
    });
  }

  // One landing path whether or not approval was bypassed: every direct
  // update is recorded and guarded.
  await ensureLiveRevisionExists(
    req.context,
    "saved-group",
    savedGroup as unknown as Record<string, unknown> & {
      id: string;
      owner?: string;
      dateCreated?: Date;
    },
  );

  // Record the already-merged revision, then write live state. The earlier
  // ordering here wrote live first, reasoning that a draft-then-merge could
  // strand a draft — true, but that is not what this does: it records a single
  // already-merged revision, and removes it if the write fails. The orders are
  // not equally safe. History first fails to a detectable extra record with live
  // state correct; live first fails to a live change with no record of it, which
  // is the one outcome no retry can repair.
  const { merged, result: updatedSavedGroup } = await landDirectChange({
    context: req.context,
    entityType: "saved-group",
    entity: savedGroup as unknown as Record<string, unknown> & { id: string },
    patchOps,
    // Marks a skipped approval requirement; an org without one skips nothing.
    bypass: approvalRequired,
    canBypassLock: canBypass,
    changes: fieldsToUpdate as Record<string, unknown>,
    // Reports from INSIDE the write. `persistedFrom` maps the RETURN VALUE, so it
    // never runs when the write throws after persisting — compensation then read
    // "nothing written", removed the merged revision, and left the change live
    // with no record of it at all.
    write: (report) =>
      runGuardedWrite("saved-group", savedGroup.id, () =>
        req.context.models.savedGroups.updateIfUnchanged(
          savedGroup,
          fieldsToUpdate,
          undefined,
          {
            onWritten: (doc: unknown) => report(doc as Record<string, unknown>),
          },
        ),
      ),
    persistedFrom: (written) => written as unknown as Record<string, unknown>,
  });
  // Fire the revision-published event so REST-bypass publishes are observable
  // like every other publish path (the revert handler dispatches this too;
  // createMerged itself does not).
  await dispatchSavedGroupRevisionEvent(req.context, merged, {
    type: "published",
  });

  return {
    savedGroup: await resolveOwnerEmail(
      req.context.models.savedGroups.toApiInterface({
        ...savedGroup,
        ...updatedSavedGroup,
      }),
      req.context,
    ),
    ...(bypassedGates.length ? { bypassedGates } : {}),
  };
});
