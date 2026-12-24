import { FeatureInterface } from "shared/types/feature";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import {
  EventPayloadSchemaType,
  ResourceEvents,
} from "shared/types/events/base-types";
import {
  FeatureRevisionUpdatedPayload,
  FeatureRevisionWebhookPayload,
  ReviewAnchor,
} from "shared/validators";
import { resolveTargetingProjectIds } from "shared/util";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import { createEvent, CreateEventData } from "back-end/src/models/EventModel";
import {
  getActiveReviewsFromLog,
  getRevision,
} from "back-end/src/models/FeatureRevisionModel";
import { NotFoundError } from "back-end/src/util/errors";
import { toApiRevision } from "back-end/src/services/features";
import { logger } from "back-end/src/util/logger";
import {
  featureRevisionReference,
  webhookActor,
} from "back-end/src/events/revisionReference";
import { auditDetailsUpdate } from "back-end/src/services/audit";
import { deriveRevisionEventEnvironments } from "back-end/src/events/eventEnvironments";
import { getEnvironments } from "back-end/src/util/organization.util";
import {
  commentDeletedFields,
  commentEditedFields,
  commentTextChanged,
  defaultSnapshotAction,
  isReviewVerb,
  requestedReviewerRefs,
  reviewEntryComment,
  reviewEventFields,
  type ReviewSnapshotAction,
} from "back-end/src/events/reviewSnapshots";

type RevisionChange = FeatureRevisionUpdatedPayload["change"];

type FeatureRevisionEvent = Extract<
  ResourceEvents<"feature">,
  `revision.${string}`
>;

// Callers supply the event-specific fields; the dispatcher fills in the
// revision's reference and content.
type RevisionBaseKeys = keyof FeatureRevisionWebhookPayload;

type ExtraPayload<T extends FeatureRevisionEvent> = Omit<
  EventPayloadSchemaType<"feature", T>,
  RevisionBaseKeys
>;

// Re-read a just-published revision so event payloads carry the published
// status (publishRevision updates the stored document, not the in-memory
// object). Never throws: by the time this runs the publish has already
// committed, so a failed read must not fail the request — fall back to the
// caller's in-memory revision instead. The in-memory object is still a draft,
// so correct its status on the fallback since publication already succeeded —
// a `revision.published` event that reported "draft" would misinform consumers.
export async function getPublishedRevisionForEvents(
  ctx: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  fallback: FeatureRevisionInterface,
): Promise<FeatureRevisionInterface> {
  const publishedFallback: FeatureRevisionInterface = {
    ...fallback,
    status: "published",
  };
  try {
    const updated = await getRevision({
      context: ctx,
      organization: feature.organization,
      featureId: feature.id,
      feature,
      version: fallback.version,
    });
    return updated ?? publishedFallback;
  } catch (e) {
    logger.error(e, "Error re-reading revision after publish for events");
    return publishedFallback;
  }
}

// Dispatch a `feature.revision.*` webhook event. Pulls projects/environments/tags
// from the parent feature so downstream Slack/webhook filters work the same as
// regular feature events. Failures are logged and swallowed — events are
// fire-and-forget and should never break the caller.
export async function dispatchFeatureRevisionEvent<
  T extends FeatureRevisionEvent,
>(
  ctx: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  event: T,
  extra: ExtraPayload<T>,
  opts: {
    environments?: string[];
    // The review fields a review event adds to the payload. Defaults by verb.
    review?: ReviewSnapshotAction;
  } = {},
): Promise<void> {
  try {
    const allProjectIds = await ctx.getAllProjectIds();
    const projects = resolveTargetingProjectIds(feature, allProjectIds);
    const tags = feature.tags ?? [];
    const environments = deriveRevisionEventEnvironments(
      feature,
      revision,
      getEnvironments(ctx.org),
      opts.environments,
    );

    const {
      defaultValue,
      rules,
      environmentsEnabled,
      prerequisites,
      metadata,
      rampActions,
      experimentActions,
    } = toApiRevision(revision, ctx, feature);
    const object: FeatureRevisionWebhookPayload = {
      ...featureRevisionReference(revision),
      feature: { id: feature.id },
      contributors: revision.contributors ?? [],
      requestedReviewers: requestedReviewerRefs(revision.requestedReviewers),
      defaultValue,
      rules,
      environmentsEnabled,
      prerequisites,
      metadata,
      rampActions,
      experimentActions,
    };

    const verb = event.slice("revision.".length);
    const action = isReviewVerb(verb)
      ? (opts.review ?? defaultSnapshotAction(verb))
      : null;
    const reviewFields = action
      ? reviewEventFields(ctx, revision.requestedReviewers, action)
      : {};

    await createEvent({
      context: ctx,
      object: "feature",
      objectId: feature.id,
      event,
      data: {
        object: { ...object, ...reviewFields, ...extra },
      } as CreateEventData<"feature", T>,
      projects,
      tags,
      environments,
      containsSecrets: false,
    });
  } catch (e) {
    logger.error(e, `Error dispatching feature revision event ${event}`);
  }
}

// Dispatches audit + webhook for review actions (approve, request-changes, comment).
// Shared between the legacy controller and the REST API handler so both paths
// stay in sync when new review types are added.
export async function dispatchRevisionReviewEvent(
  ctx: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  finalRevision: FeatureRevisionInterface,
  review: "Approved" | "Requested Changes" | "Comment",
  comment: string | undefined,
  // The revision log entry the review wrote, and where its comment points.
  entry: { id?: string; anchor?: ReviewAnchor | null } = {},
): Promise<void> {
  const reviewer = webhookActor(ctx.auditUser);
  const commentInput = reviewEntryComment(entry, comment);
  switch (review) {
    case "Approved":
      await ctx.auditLog({
        event: "feature.revision.approve",
        entity: { object: "feature", id: feature.id },
        details: auditDetailsUpdate(
          { status: revision.status },
          { status: finalRevision.status },
          { version: revision.version, comment: comment ?? "" },
        ),
      });
      await dispatchFeatureRevisionEvent(
        ctx,
        feature,
        finalRevision,
        "revision.approved",
        { reviewer, reviewComment: comment ?? null },
        { review: { verb: "approved", comment: commentInput } },
      );
      break;
    case "Requested Changes":
      await ctx.auditLog({
        event: "feature.revision.requestChanges",
        entity: { object: "feature", id: feature.id },
        details: auditDetailsUpdate(
          { status: revision.status },
          { status: finalRevision.status },
          { version: revision.version, comment: comment ?? "" },
        ),
      });
      await dispatchFeatureRevisionEvent(
        ctx,
        feature,
        finalRevision,
        "revision.changesRequested",
        { reviewer, reviewComment: comment ?? null },
        { review: { verb: "changesRequested", comment: commentInput } },
      );
      break;
    case "Comment":
      // Comments without text are no-ops — don't emit an empty event.
      if (comment && comment.length > 0) {
        await ctx.auditLog({
          event: "feature.revision.comment",
          entity: { object: "feature", id: feature.id },
          details: auditDetailsUpdate(
            { comment: "" },
            { comment },
            { version: revision.version },
          ),
        });
        await dispatchFeatureRevisionEvent(
          ctx,
          feature,
          finalRevision,
          "revision.commented",
          { reviewer, reviewComment: comment },
          commentInput
            ? { review: { verb: "commented", comment: commentInput } }
            : {},
        );
      }
      break;
  }
}

// Convenience for draft-mutation endpoints. Emits both an audit log entry and
// a `feature.revision.updated` webhook event with a consistent shape.
// Callers supply the `change` discriminator and (optionally) the environments
// that were actually touched so downstream filters only match relevant subs.
export async function recordRevisionUpdate(
  ctx: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  change: RevisionChange,
  opts: {
    environments?: string[];
    // Extra audit detail fields merged into the audit `details` payload.
    auditDetails?: Record<string, unknown>;
  } = {},
): Promise<void> {
  await ctx.auditLog({
    event: "feature.revision.update",
    entity: { object: "feature", id: feature.id },
    details: auditDetailsUpdate(
      { version: revision.version },
      { version: revision.version },
      { change, ...opts.auditDetails },
    ),
  });

  await dispatchFeatureRevisionEvent(
    ctx,
    feature,
    revision,
    "revision.updated",
    {
      change,
      ...(opts.environments ? { environments: opts.environments } : {}),
    },
    { environments: opts.environments },
  );
}

function logEntryComment(value: string): string {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed.comment === "string" ? parsed.comment : "";
  } catch {
    return "";
  }
}

export async function editFeatureRevisionComment(
  ctx: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  {
    logId,
    version,
    comment,
    anchor,
  }: {
    logId: string;
    version: number;
    comment: string;
    // Undefined keeps the anchor, null clears it.
    anchor?: ReviewAnchor | null;
  },
): Promise<void> {
  const before = await ctx.models.featureRevisionLogs.getById(logId);
  await ctx.models.featureRevisionLogs.updateCommentText(
    logId,
    comment,
    { featureId: feature.id, version },
    anchor,
  );
  if (!before) return;
  const beforeAnchor = before.anchor ?? null;
  const previous = {
    id: logId,
    body: logEntryComment(before.value),
    anchor: beforeAnchor,
  };
  const edited = {
    id: logId,
    body: comment,
    anchor: anchor === undefined ? beforeAnchor : anchor,
  };
  if (!commentTextChanged(previous, edited)) return;
  const revision = await getRevision({
    context: ctx,
    organization: ctx.org.id,
    featureId: feature.id,
    feature,
    version,
  });
  if (!revision) return;
  await dispatchFeatureRevisionEvent(
    ctx,
    feature,
    revision,
    "revision.commentEdited",
    commentEditedFields(ctx, previous, edited),
  );
}

export async function deleteFeatureRevisionComment(
  ctx: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  { logId, version }: { logId: string; version: number },
): Promise<void> {
  const revision = await getRevision({
    context: ctx,
    organization: ctx.org.id,
    featureId: feature.id,
    feature,
    version,
  });
  if (!revision) throw new NotFoundError("Could not find feature revision");
  const deleted = await ctx.models.featureRevisionLogs.deleteOwnedEntry(
    logId,
    { featureId: feature.id, version },
    revision.reviews ?? (await getActiveReviewsFromLog(ctx, revision)),
  );
  if (!deleted) return;
  await dispatchFeatureRevisionEvent(
    ctx,
    feature,
    revision,
    "revision.commentDeleted",
    commentDeletedFields(ctx, {
      id: logId,
      body: logEntryComment(deleted.value),
      anchor: deleted.anchor ?? null,
    }),
  );
}
