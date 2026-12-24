import { configPublishEnvironments } from "shared/util";
import { Revision, JsonPatchOperation } from "shared/enterprise";
import { ConfigInterface } from "shared/types/config";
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
import { toApiConfigRevision } from "back-end/src/api/configs/toApiConfigRevision";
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

type ConfigRevisionEvent = Extract<
  ResourceEvents<"config">,
  `revision.${string}`
>;

// Map a revision's proposed-changes patch ops to the `change` discriminator on
// the `revision.updated` event. Configs add "schema" on top of the constant set.
export function deriveChange(
  proposedChanges: JsonPatchOperation[],
): "metadata" | "value" | "schema" | "archive" {
  const paths = proposedChanges.map((op) => op.path);
  if (paths.some((p) => p.startsWith("/archived"))) return "archive";
  if (paths.some((p) => p.startsWith("/schema"))) return "schema";
  // Lineage changes (re-parent / mixin edits) change the resolved value.
  if (
    paths.some(
      (p) =>
        p.startsWith("/value") ||
        p.startsWith("/parent") ||
        p.startsWith("/extends"),
    )
  ) {
    return "value";
  }
  return "metadata";
}

// Dispatch a `config.revision.*` webhook event for a revision lifecycle
// transition. Called from the config REST handlers and (via the
// revisionWebhookAdapters registry) the generic /revision controller. Self-
// guards on target type so it's a no-op for non-config revisions.
// Fire-and-forget.
export async function dispatchConfigRevisionEvent(
  context: Context,
  revision: Revision,
  action: RevisionLifecycleAction,
): Promise<void> {
  if (revision.target.type !== "config") return;
  try {
    const {
      baseConfig,
      proposedConfig,
      proposedChanges,
      contributors,
      revertedFrom,
      reviews,
      resolution,
    } = await toApiConfigRevision(revision, context as ApiReqContext);
    const payload = {
      ...(await revisionReference(context, revision)),
      requestedReviewers: requestedReviewerRefs(revision.requestedReviewers),
      config: {
        id: revision.target.id,
        key: revision.target.snapshot.key,
        name: revision.target.snapshot.name,
      },
      baseConfig,
      proposedConfig,
      proposedChanges,
      contributors,
      revertedFrom,
      reviews,
      resolution,
    };
    const liveForRouting = await context.models.configs.getById(
      revision.target.id,
    );
    // Configs scope by the ENTITY, and `scopedConfig` is read-only in the snapshot
    // (never in `getUpdatableFields`) — so the flavor's scope can only move on the
    // LIVE entity, and each side has to be resolved on its own.
    const { projects, environments } = await revisionEventRouting({
      context,
      revision,
      liveForRouting,
      scopedFor: (entity) =>
        configPublishEnvironments(entity as ConfigInterface),
    });

    const emit = async <T extends ConfigRevisionEvent>(
      event: T,
      object: EventPayloadSchemaType<"config", T>,
    ): Promise<void> => {
      await createEvent<"config", T>({
        context,
        object: "config",
        objectId: revision.target.id,
        event,
        data: { object } as CreateEventData<"config", T>,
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
          change:
            action.change === "metadata" ||
            action.change === "schema" ||
            action.change === "archive"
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
    logger.error(e, "Error dispatching config revision event");
  }
}
