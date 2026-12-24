import { Revision, JsonPatchOperation } from "shared/enterprise";
import {
  ResourceEvents,
  EventPayloadSchemaType,
} from "shared/types/events/base-types";
import { revisionEventRouting } from "back-end/src/services/revisionEventRouting";
import {
  revisionReference,
  webhookActor,
} from "back-end/src/events/revisionReference";
import { Context } from "back-end/src/models/BaseModel";
import { ApiReqContext } from "back-end/types/api";
import { createEvent, CreateEventData } from "back-end/src/models/EventModel";
import { toApiSavedGroupRevision } from "back-end/src/api/saved-groups/toApiSavedGroupRevision";
import type { RevisionLifecycleAction } from "back-end/src/events/revisionWebhookAdapters";
import {
  commentDeletedFields,
  commentEditedFields,
  commentFields,
  latestReviewComment,
  requestedReviewerRefs,
  retractedFields,
  reviewersChangedFields,
  verdictFields,
} from "back-end/src/events/reviewSnapshots";
import { bulkPublishFields } from "back-end/src/events/bulkPublishCorrelation";
import { logger } from "back-end/src/util/logger";

type SavedGroupRevisionEvent = Extract<
  ResourceEvents<"savedGroup">,
  `revision.${string}`
>;

// Map a revision's proposed-changes patch ops to the `change` discriminator on
// the `revision.updated` event. Both the front-end (generic /revision
// controller) and the public API funnel through `updateProposedChanges`, which
// carries the cumulative ops, so we report the most significant category
// touched rather than a per-edit delta.
export function deriveChange(
  proposedChanges: JsonPatchOperation[],
): "metadata" | "condition" | "values" | "archive" {
  const paths = proposedChanges.map((op) => op.path);
  if (paths.some((p) => p.startsWith("/condition"))) return "condition";
  if (paths.some((p) => p.startsWith("/values"))) return "values";
  if (paths.some((p) => p.startsWith("/archived"))) return "archive";
  return "metadata";
}

/**
 * Dispatch a `savedGroup.revision.*` webhook event for a revision lifecycle
 * transition. Called directly from the saved-group REST handlers and the
 * generic /revision controller after they persist each state change (the same
 * call-site pattern features use with dispatchFeatureRevisionEvent), so it
 * fires for both the front-end and the public REST API. Failures are logged and
 * swallowed — events are fire-and-forget and must never break the write.
 *
 * Self-guards on target type so the generic /revision controller can call it
 * unconditionally for any entity (no-op for non-saved-group revisions).
 */
export async function dispatchSavedGroupRevisionEvent(
  context: Context,
  revision: Revision,
  action: RevisionLifecycleAction,
): Promise<void> {
  if (revision.target.type !== "saved-group") return;
  try {
    const {
      baseSavedGroup,
      proposedSavedGroup,
      proposedChanges,
      contributors,
      revertedFrom,
      reviews,
      resolution,
    } = await toApiSavedGroupRevision(revision, context as ApiReqContext);
    const payload = {
      ...(await revisionReference(context, revision)),
      requestedReviewers: requestedReviewerRefs(revision.requestedReviewers),
      savedGroup: {
        id: revision.target.id,
        name: revision.target.snapshot.groupName,
      },
      baseSavedGroup,
      proposedSavedGroup,
      proposedChanges,
      contributors,
      revertedFrom,
      reviews,
      resolution,
    };
    const liveForRouting = await context.models.savedGroups.getById(
      revision.target.id,
    );
    // No `scopedFor`: saved groups have no environment partition, so their events
    // stay env-unbound and every environment-filtered subscription hears them.
    const { projects, environments } = await revisionEventRouting({
      context,
      revision,
      liveForRouting,
    });

    const emit = async <T extends SavedGroupRevisionEvent>(
      event: T,
      object: EventPayloadSchemaType<"savedGroup", T>,
    ): Promise<void> => {
      await createEvent<"savedGroup", T>({
        context,
        object: "savedGroup",
        objectId: revision.target.id,
        event,
        data: { object } as CreateEventData<"savedGroup", T>,
        projects,
        tags: [],
        environments,
        containsSecrets: false,
      });
    };

    switch (action.type) {
      case "created":
        await emit("revision.created", payload);
        break;
      case "updated":
        await emit("revision.updated", {
          ...payload,
          // Field-specific handlers pass the exact change; the generic
          // /revision controller omits it, so derive from the proposed changes.
          // The cross-entity `change` union includes kinds saved groups never
          // emit (constant "value", config "schema"); ignore those and re-derive.
          change:
            action.change &&
            action.change !== "value" &&
            action.change !== "schema"
              ? action.change
              : deriveChange(revision.target.proposedChanges),
        });
        break;
      case "reviewRequested":
        await emit("revision.reviewRequested", payload);
        break;
      case "reviewed": {
        const reviewer = webhookActor(context.auditUser);
        const comment = latestReviewComment(revision, action.comment);
        if (action.decision === "approve") {
          await emit("revision.approved", {
            ...payload,
            reviewer,
            reviewComment: action.comment ?? null,
            ...verdictFields(context, revision.requestedReviewers, comment),
          });
        } else if (action.decision === "request-changes") {
          await emit("revision.changesRequested", {
            ...payload,
            reviewer,
            reviewComment: action.comment ?? null,
            ...verdictFields(context, revision.requestedReviewers, comment),
          });
        } else {
          // Empty comments are no-ops — don't emit an empty event.
          if (!action.comment) break;
          await emit("revision.commented", {
            ...payload,
            reviewer,
            reviewComment: action.comment,
            ...(comment ? commentFields(context, comment) : {}),
          });
        }
        break;
      }
      case "rebased":
        await emit("revision.rebased", payload);
        break;
      case "published":
        await emit("revision.published", {
          ...payload,
          ...bulkPublishFields(context),
        });
        break;
      case "publishFailed":
        await emit("revision.publishFailed", {
          ...payload,
          ...bulkPublishFields(context),
          failureReason: action.reason,
          terminal: action.terminal,
          attempts: action.attempts,
        });
        break;
      case "discarded":
        await emit("revision.discarded", payload);
        break;
      case "reopened":
        await emit("revision.reopened", payload);
        break;
      case "recalled":
        await emit("revision.recalled", payload);
        break;
      case "reviewRetracted":
        await emit("revision.reviewRetracted", {
          ...payload,
          ...retractedFields(
            context,
            revision.requestedReviewers,
            action.previousDecision ?? null,
          ),
        });
        break;
      case "reviewersChanged":
        await emit("revision.reviewersChanged", {
          ...payload,
          ...reviewersChangedFields(action),
        });
        break;
      case "commentEdited":
        await emit("revision.commentEdited", {
          ...payload,
          ...commentEditedFields(context, action.before, action.after),
        });
        break;
      case "commentDeleted":
        await emit("revision.commentDeleted", {
          ...payload,
          ...commentDeletedFields(context, action.comment),
        });
        break;
      case "publishScheduleChanged":
        await emit("revision.publishScheduleChanged", payload);
        break;
      case "reverted": {
        // `revertedFrom` is the id of the revision being reverted to; surface
        // its version so subscribers know the target. Best-effort: a failed
        // lookup must not suppress the event, since the version is optional.
        const source = revision.revertedFrom
          ? await context.models.revisions
              .getById(revision.revertedFrom)
              .catch(() => null)
          : null;
        await emit("revision.reverted", {
          ...payload,
          ...bulkPublishFields(context),
          ...(source && source.version !== undefined
            ? { revertedToVersion: source.version }
            : {}),
        });
        break;
      }
    }
  } catch (e) {
    logger.error(e, "Error dispatching saved group revision event");
  }
}
