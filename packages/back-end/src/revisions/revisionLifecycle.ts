import {
  Revision,
  RevisionTargetType,
  REVIEW_CYCLE_STATUSES,
} from "shared/enterprise";
import { ACTIVE_DRAFT_STATUSES } from "shared/validators";
import { ApiReqContext } from "back-end/types/api";
import { BadRequestError } from "back-end/src/util/errors";
import { getRevisionWebhookAdapter } from "back-end/src/events/revisionWebhookAdapters";
import { standingDecision } from "back-end/src/events/reviewSnapshots";
import { getAdapter } from "back-end/src/revisions";
import {
  assertCanPublishRevision,
  canRevisionOwnedAction,
  maybeAutoPublishRevision,
} from "back-end/src/revisions/revisionActions";
import {
  draftAuthorityOnRow,
  hasAuthorRights,
  retractAuthorityOnRow,
} from "back-end/src/revisions/revisionAuthority";
import { assertCasAuthority } from "back-end/src/models/casLoop";

export async function recallRevisionReview({
  context,
  type,
  revision,
}: {
  context: ApiReqContext;
  type: RevisionTargetType;
  // No `entity`: judged on the revision's own snapshot, not the live entity.
  revision: Revision;
}): Promise<Revision> {
  if (!(REVIEW_CYCLE_STATUSES as readonly string[]).includes(revision.status)) {
    throw new BadRequestError(
      "Only a revision in review can be returned to draft",
    );
  }

  if (
    !hasAuthorRights(context, revision, "draft") &&
    !canRevisionOwnedAction(context, revision, "draft")
  ) {
    context.permissions.throwPermissionError();
  }

  const recalled = await context.models.revisions.recallReview(
    revision.id,
    context.actorId,
    draftAuthorityOnRow(context),
  );
  await getRevisionWebhookAdapter(type)?.dispatch(context, recalled, {
    type: "recalled",
  });
  return recalled;
}

export async function reopenRevision({
  context,
  type,
  revision,
}: {
  context: ApiReqContext;
  type: RevisionTargetType;
  // No `entity`: judged on the revision's own snapshot, not the live entity.
  revision: Revision;
}): Promise<Revision> {
  if (revision.status !== "discarded") {
    throw new BadRequestError("Only discarded revisions can be reopened");
  }

  if (
    !hasAuthorRights(context, revision, "draft") &&
    !canRevisionOwnedAction(context, revision, "draft")
  ) {
    context.permissions.throwPermissionError();
  }

  const reopened = await context.models.revisions.reopen(
    revision.id,
    context.actorId,
    draftAuthorityOnRow(context),
  );
  await getRevisionWebhookAdapter(type)?.dispatch(context, reopened, {
    type: "reopened",
  });
  return reopened;
}

export async function undoRevisionReview({
  context,
  type,
  entity,
  revision,
}: {
  context: ApiReqContext;
  type: RevisionTargetType;
  entity: Record<string, unknown>;
  revision: Revision;
}): Promise<Revision> {
  // Verdict authority follows the revision snapshot and is rechecked inside the CAS.
  const authority = retractAuthorityOnRow(context);
  await assertCasAuthority(authority, revision);

  const updated = await context.models.revisions.undoReview(
    revision.id,
    context.actorId,
    authority,
    // The cycle this caller was looking at when they asked to retract.
    revision.reviewCycle ?? 0,
  );
  await getRevisionWebhookAdapter(type)?.dispatch(context, updated, {
    type: "reviewRetracted",
    previousDecision: standingDecision(revision, context.actorId),
  });

  if (updated.status === "approved" && updated.autoPublishOnApproval) {
    return maybeAutoPublishRevision(context, updated, entity);
  }
  return updated;
}

export async function scheduleRevisionPublish({
  context,
  type,
  entity,
  revision,
  body,
  assertArmable,
}: {
  context: ApiReqContext;
  type: RevisionTargetType;
  entity: Record<string, unknown>;
  revision: Revision;
  body: {
    scheduledPublishAt: string | null;
    lockEdits?: boolean;
    lockOthers?: boolean;
    bypassApproval?: boolean;
  };
  /** Entity-specific arming precondition (a Config refuses while locked). */
  assertArmable?: () => void;
}): Promise<Revision> {
  const { scheduledPublishAt, lockEdits, lockOthers, bypassApproval } = body;
  const isCancel = scheduledPublishAt === null;

  if (
    !isCancel &&
    !(ACTIVE_DRAFT_STATUSES as readonly string[]).includes(revision.status)
  ) {
    throw new BadRequestError(
      "This revision can no longer be scheduled — it was already published or discarded.",
    );
  }

  let parsedDate: Date | null = null;
  if (!isCancel) {
    assertArmable?.();
    parsedDate = new Date(scheduledPublishAt);
    if (isNaN(parsedDate.getTime())) {
      throw new BadRequestError("scheduledPublishAt must be a valid date");
    }
    if (parsedDate.getTime() <= Date.now()) {
      throw new BadRequestError("scheduledPublishAt must be in the future");
    }
  }

  const adapter = getAdapter(type);

  // Arming requires scheduled-publish capability plus change-aware authority;
  // cancellation only requires coarse publish authority.
  const canPublish = adapter.canPublishRevision
    ? adapter.canPublishRevision(context, entity)
    : adapter.canUpdate(context, entity);
  const canSchedule = adapter.canSchedulePublish
    ? adapter.canSchedulePublish(context, entity)
    : context.hasPremiumFeature("scheduled-revisions") && canPublish;
  if (isCancel ? !canPublish : !canSchedule) {
    context.permissions.throwPermissionError();
  }
  if (!isCancel) {
    await assertCanPublishRevision(context, revision, entity);
  }

  const wantsBypass =
    !!bypassApproval &&
    adapter.canBypassApproval(context, entity, revision.target.proposedChanges);

  const enabledBy =
    context.armerId ||
    revision.autoPublishEnabledBy ||
    revision.authorId ||
    null;
  if (!isCancel && !enabledBy) {
    throw new BadRequestError("A scheduled publish needs a user to run as");
  }

  if (!isCancel && revision.status === "draft" && !wantsBypass) {
    const approvalRequired = adapter.isApprovalRequiredForRevision
      ? adapter.isApprovalRequiredForRevision(context, revision)
      : adapter.isApprovalRequired(context);
    if (approvalRequired) {
      throw new BadRequestError(
        "Request review before scheduling this draft's publish.",
      );
    }
  }

  // Capture guard acknowledgments so fire-time checks can detect drift.
  const armAcknowledgments = isCancel
    ? undefined
    : await adapter.captureArmAcknowledgment?.(
        context,
        entity,
        revision.target.proposedChanges,
      );

  const updated = await context.models.revisions.setScheduledPublish(
    revision.id,
    enabledBy,
    {
      scheduledPublishAt: parsedDate,
      lockEdits,
      lockOthers,
      bypassApproval: wantsBypass,
      armAcknowledgments,
    },
  );

  // Only when the schedule actually moved. `setScheduledPublish` deliberately
  // writes nothing when cancelling an already-disarmed revision, or one a publish
  // or discard has claimed since the read — dispatching there would announce a
  // change this request never made.
  const settled = updated.status === "merged" || updated.status === "discarded";
  if (!settled && !isSameSchedule(revision, updated)) {
    await getRevisionWebhookAdapter(type)?.dispatch(context, updated, {
      type: "publishScheduleChanged",
    });
  }
  return updated;
}

function isSameSchedule(before: Revision, after: Revision): boolean {
  return (
    !!before.autoPublishOnApproval === !!after.autoPublishOnApproval &&
    (before.scheduledPublishAt?.getTime() ?? null) ===
      (after.scheduledPublishAt?.getTime() ?? null) &&
    !!before.scheduledPublishLockEdits === !!after.scheduledPublishLockEdits &&
    !!before.scheduledPublishLockOthers ===
      !!after.scheduledPublishLockOthers &&
    !!before.scheduledPublishBypassApproval ===
      !!after.scheduledPublishBypassApproval
  );
}
