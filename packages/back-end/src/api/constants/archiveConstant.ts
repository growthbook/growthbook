import { Revision } from "shared/enterprise";
import {
  archiveConstantValidator,
  unarchiveConstantValidator,
} from "shared/validators";
import { ConstantInterface } from "shared/types/constant";
import { archiveServeFootprint } from "back-end/src/revisions/revisionPublishEnvironments";
import { resolveOwnerEmail } from "back-end/src/services/owner";
import { ApiReqContext, ApiRequestLocals } from "back-end/types/api";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { canUseRestApiBypassSetting } from "back-end/src/api/features/reviewBypass";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { getAdapter } from "back-end/src/revisions";
import {
  evaluatePublishGates,
  PublishBlockedError,
  PublishGate,
  BypassedGate,
} from "back-end/src/revisions/publishGates";
import {
  assertNoLockingScheduledDraft,
  buildPatchOps,
  ensureLiveRevisionExists,
} from "back-end/src/revisions/util";
import { landDirectChange } from "back-end/src/revisions/revertActions";
import { runGuardedWrite } from "back-end/src/revisions/landingSequence";
import { collectArchiveApprovalGate } from "back-end/src/revisions/governanceGates";
import { canLandArchivedState } from "back-end/src/revisions/archiveTransition";
import { dispatchConstantRevisionEvent } from "back-end/src/services/constantRevisionEvents";
import {
  confirmationLink,
  gateNotices,
  requireConfirmation,
} from "back-end/src/services/confirmations";

async function buildResponse(
  context: ApiReqContext,
  constant: ConstantInterface,
  bypassed: BypassedGate[],
) {
  return {
    constant: await resolveOwnerEmail(
      context.models.constants.toApiInterface(constant),
      context,
    ),
    ...(bypassed.length ? { bypassedGates: bypassed } : {}),
  };
}

async function setArchivedState(
  req: Pick<ApiRequestLocals, "context" | "isJwtAuth" | "apiKey">,
  key: string,
  archived: boolean,
) {
  const { context } = req;
  const constant = await context.models.constants.getByKey(key);
  if (!constant) {
    throw new NotFoundError(`Unable to locate the Constant: ${key}`);
  }

  // Archiving is delete-class; unarchiving returns the Constant to service and
  // is an ordinary publish.
  if (
    !canLandArchivedState({
      permissions: context.permissions,
      model: "constant",
      entity: constant,
      archived,
      // The serve footprint: archiving takes the base value out of EVERY
      // environment, so the delete atom must hold in all of them — the unbound
      // sentinel made this check vacuous for env-limited deleters.
      // Serve footprint, narrowed to the constant's projects — the raw org env
      // list OVER-demanded here, so a deleteConstants role limited to one
      // environment was refused via REST while the dashboard PUT allowed it.
      environments: archiveServeFootprint(context, constant),
    })
  ) {
    context.permissions.throwPermissionError();
  }

  // Idempotent: skip the write if already in the desired state.
  if (!!constant.archived === archived) {
    return buildResponse(context, constant, []);
  }

  const adapter = getAdapter("constant");
  const patchOps = buildPatchOps({ archived });
  const approvalRequired = adapter.isApprovalRequiredForRevision
    ? adapter.isApprovalRequiredForRevision(context, {
        target: { snapshot: constant, proposedChanges: patchOps },
      } as unknown as Revision)
    : adapter.isApprovalRequired(context);
  const canBypass =
    canUseRestApiBypassSetting(req) ||
    adapter.canBypassApproval(
      context,
      constant as unknown as Record<string, unknown>,
    );

  // Aggregate every publish gate into one structured 422 (same contract as the
  // revision-publish endpoints). Unlike configs, a constant has no revision pin,
  // so there's no config-locked gate here.
  // Metadata-only, but still gated so it can't bypass a required metadata
  // review. No draft to approve here, so the resolution routes through a
  // draft revision.
  const gates: PublishGate[] = collectArchiveApprovalGate({
    approvalRequired,
    archived,
    noun: "Constant",
    createDraftPath: `/constants-revisions/${constant.key}`,
    model: "constant",
  });
  // Soft guards (experiment / locked-dependent / schema-break / archive-dependents)
  // for the archived flip. Archived refs are scrubbed at resolution, so the
  // transition rewrites consumers' values even though the constant's own values
  // are unchanged.
  gates.push(
    ...((await adapter.collectPublishGates?.(
      context,
      constant,
      {
        target: { snapshot: constant, proposedChanges: patchOps },
      } as unknown as Revision,
      { archived },
    )) ?? []),
  );

  const { blocking, bypassed, skipped } = evaluatePublishGates(gates, {
    ignoreWarnings: context.ignoreWarnings,
    skipSchemaValidation: context.canSkipSchemaValidationFor("constant"),
    skipHooks: context.canSkipHooksFor("constant"),
    bypassApprovalPermission: adapter.canBypassApproval(
      context,
      constant as Record<string, unknown>,
    ),
    restApiBypassesReviews: canUseRestApiBypassSetting(req),
    canForceMergeStaleBase: canBypass,
  });
  if (blocking.length) {
    throw new PublishBlockedError(blocking);
  }

  // Approval backstop behind the gate above.
  if (approvalRequired && !canBypass) {
    throw new BadRequestError(
      "This organization requires approvals for this Constant. " +
        `Use \`POST /constants-revisions/${constant.key}\` to ${
          archived ? "archive" : "unarchive"
        } it through a draft, or use a role/token with the bypass permission.`,
    );
  }

  if (!canBypass) {
    await assertNoLockingScheduledDraft(context, {
      type: "constant",
      id: constant.id,
    });
  }

  await requireConfirmation(context, {
    actions: ["constant.archive"],
    bypassing: bypassed,
    notices: gateNotices(skipped),
    project: constant.project,
    summary: `${archived ? "Archive" : "Unarchive"} ${constant.key}`,
    links: [confirmationLink("constant", constant.key)],
    pin: constant.dateUpdated,
  });

  // One recorded, guarded landing whether or not approval was bypassed.
  await ensureLiveRevisionExists(
    context,
    "constant",
    constant as unknown as Record<string, unknown> & {
      id: string;
      owner?: string;
      dateCreated?: Date;
    },
  );
  const { merged, result: updated } = await landDirectChange({
    context,
    entityType: "constant",
    entity: constant as unknown as Record<string, unknown> & { id: string },
    patchOps,
    bypass: approvalRequired,
    canBypassLock: canBypass,
    changes: { archived },
    // Reports what it persisted from inside the write, so compensation can
    // tell "never wrote" from "wrote, then a post-write hook threw".
    write: (report) =>
      runGuardedWrite("constant", constant.id, () =>
        context.models.constants.updateIfUnchanged(
          constant,
          { archived },
          undefined,
          { onWritten: (doc) => report(doc as Record<string, unknown>) },
        ),
      ),
  });
  await dispatchConstantRevisionEvent(context, merged, { type: "published" });
  return buildResponse(context, { ...constant, ...updated }, bypassed);
}

export const archiveConstant = createApiRequestHandler(
  archiveConstantValidator,
)(async (req) => setArchivedState(req, req.params.key, true));

export const unarchiveConstant = createApiRequestHandler(
  unarchiveConstantValidator,
)(async (req) => setArchivedState(req, req.params.key, false));
