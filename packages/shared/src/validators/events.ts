import { z } from "zod";
import { UnionToTuple } from "shared/util";
import {
  EventName,
  EventResource,
  ResourceEvents,
  WebhookEntry,
} from "shared/types/events/base-types";
import {
  holdoutCreatedNotificationPayload,
  holdoutStatusChangedNotificationPayload,
  holdoutNewLinkageNotificationPayload,
} from "./holdout-notifications";
import {
  sdkConnectionPayloadSizeNotificationPayload,
  sdkConnectionProxyFailureNotificationPayload,
  sdkConnectionProxyRecoveredNotificationPayload,
} from "./sdk-connection-notifications";
import {
  sdkConnectionRevisionCreatedPayload,
  sdkConnectionRevisionUpdatedPayload,
  sdkConnectionRevisionReviewRequestedPayload,
  sdkConnectionRevisionApprovedPayload,
  sdkConnectionRevisionChangesRequestedPayload,
  sdkConnectionRevisionCommentedPayload,
  sdkConnectionRevisionDiscardedPayload,
  sdkConnectionRevisionRebasedPayload,
  sdkConnectionRevisionPublishedPayload,
  sdkConnectionRevisionRevertedPayload,
  sdkConnectionRevisionReopenedPayload,
  sdkConnectionRevisionRecalledPayload,
  sdkConnectionRevisionReviewRetractedPayload,
  sdkConnectionRevisionPublishScheduleChangedPayload,
  sdkConnectionRevisionPublishFailedPayload,
} from "./sdk-connection-revision-notifications";
import { apiExperimentValidator } from "./experiments";
import { featureWebhookPayload } from "./feature-webhook-schemas";
import {
  safeRolloutDecisionNotificationPayload,
  safeRolloutUnhealthyNotificationPayload,
} from "./safe-rollout-notifications";
import {
  rampScheduleStartedPayload,
  rampScheduleStepAdvancedPayload,
  rampScheduleStepApprovalRequiredPayload,
  rampScheduleCompletedPayload,
  rampScheduleRolledBackPayload,
  rampScheduleErrorPausedPayload,
  rampScheduleStepHeldPayload,
  rampScheduleStepRetryingPayload,
  rampScheduleStepRecoveredPayload,
  rampSchedulePausedPayload,
  rampScheduleResumedPayload,
  rampScheduleCreatedPayload,
  rampScheduleDeletedPayload,
  rampScheduleJumpedPayload,
  rampScheduleAwaitingStartApprovalPayload,
  rampScheduleStartApprovedPayload,
} from "./ramp-schedule-notifications";
import {
  featureRevisionCreatedPayload,
  featureRevisionUpdatedPayload,
  featureRevisionReviewRequestedPayload,
  featureRevisionReviewApprovedPayload,
  featureRevisionChangesRequestedPayload,
  featureRevisionCommentedPayload,
  featureRevisionDiscardedPayload,
  featureRevisionReopenedPayload,
  featureRevisionRecalledPayload,
  featureRevisionReviewRetractedPayload,
  featureRevisionPublishScheduleChangedPayload,
  featureRevisionRebasedPayload,
  featureRevisionPublishedPayload,
  featureRevisionRevertedPayload,
  featureRevisionPublishFailedPayload,
  featureRevisionReviewersChangedPayload,
  featureRevisionCommentEditedPayload,
  featureRevisionCommentDeletedPayload,
} from "./feature-revision-notifications";

import { experimentWarningNotificationPayload } from "./experiment-warnings";
import {
  experimentInfoSignificance,
  experimentInfoScheduledStatusUpdate,
} from "./experiment-info";
import { experimentDecisionNotificationPayload } from "./experiment-decision";
import {
  experimentStartedNotificationPayload,
  experimentStoppedNotificationPayload,
  experimentEndingSoonNotificationPayload,
  experimentStaleNotificationPayload,
  experimentGuardrailFailedNotificationPayload,
  experimentBanditChangedNotificationPayload,
} from "./experiment-alerts";
import { userLoginInterface } from "./users";
import { apiSavedGroupValidator } from "./saved-group";
import {
  savedGroupRevisionCreatedPayload,
  savedGroupRevisionUpdatedPayload,
  savedGroupRevisionReviewRequestedPayload,
  savedGroupRevisionApprovedPayload,
  savedGroupRevisionChangesRequestedPayload,
  savedGroupRevisionCommentedPayload,
  savedGroupRevisionDiscardedPayload,
  savedGroupRevisionRebasedPayload,
  savedGroupRevisionPublishedPayload,
  savedGroupRevisionRevertedPayload,
  savedGroupRevisionReopenedPayload,
  savedGroupRevisionRecalledPayload,
  savedGroupRevisionReviewRetractedPayload,
  savedGroupRevisionPublishScheduleChangedPayload,
  savedGroupRevisionPublishFailedPayload,
  savedGroupRevisionReviewersChangedPayload,
  savedGroupRevisionCommentEditedPayload,
  savedGroupRevisionCommentDeletedPayload,
} from "./saved-group-revision-notifications";
import { apiConstantValidator } from "./constant";
import {
  constantRevisionCreatedPayload,
  constantRevisionUpdatedPayload,
  constantRevisionReviewRequestedPayload,
  constantRevisionApprovedPayload,
  constantRevisionChangesRequestedPayload,
  constantRevisionCommentedPayload,
  constantRevisionDiscardedPayload,
  constantRevisionRebasedPayload,
  constantRevisionPublishedPayload,
  constantRevisionRevertedPayload,
  constantRevisionReopenedPayload,
  constantRevisionRecalledPayload,
  constantRevisionReviewRetractedPayload,
  constantRevisionPublishScheduleChangedPayload,
  constantRevisionPublishFailedPayload,
  constantRevisionReviewersChangedPayload,
  constantRevisionCommentEditedPayload,
  constantRevisionCommentDeletedPayload,
} from "./constant-revision-notifications";
import { apiConfigValidator } from "./config";
import {
  configRevisionCreatedPayload,
  configRevisionUpdatedPayload,
  configRevisionReviewRequestedPayload,
  configRevisionApprovedPayload,
  configRevisionChangesRequestedPayload,
  configRevisionCommentedPayload,
  configRevisionDiscardedPayload,
  configRevisionRebasedPayload,
  configRevisionPublishedPayload,
  configRevisionRevertedPayload,
  configRevisionReopenedPayload,
  configRevisionRecalledPayload,
  configRevisionReviewRetractedPayload,
  configRevisionPublishScheduleChangedPayload,
  configRevisionPublishFailedPayload,
  configRevisionReviewersChangedPayload,
  configRevisionCommentEditedPayload,
  configRevisionCommentDeletedPayload,
} from "./config-revision-notifications";

// Re-export for consumers of shared/validators
export { eventUser } from "./event-user";
export {
  apiEventUser,
  assumingKeyOf,
  auditUserToEventUser,
  eventUserLabel,
  eventUserPerson,
  eventUserPersonId,
  eventUserIdentity,
  eventUserKeyName,
  eventUserLegacyLabel,
  eventUserCredit,
  eventUserToApiEventUser,
  revisionActor,
  revisionActors,
} from "./event-user";
export type {
  ApiEventUser,
  EventUser,
  EventUserLoggedIn,
  EventUserApiKey,
  EventUserRequestedBy,
} from "./event-user";

import { eventUser, eventUserLoggedIn } from "./event-user";

export const eventRequestSources = [
  "app",
  "api",
  "mcp",
  "assistant",
  "system",
  "unknown",
] as const;

const relatedEntityProjects = z
  .array(z.string())
  .optional()
  .describe(
    "Its Projects, as webhook Project filters match them. Absent for experiments the changed Feature Flag's own rules reference.",
  );

const relatedEntityTags = z
  .array(z.string())
  .optional()
  .describe(
    "Its tags, as webhook tag filters match them. Absent for experiments the changed Feature Flag's own rules reference.",
  );

export const eventRelatedEntity = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("feature"),
      id: z.string(),
      environments: z.array(z.string()),
      projects: relatedEntityProjects,
      tags: relatedEntityTags,
    })
    .strict(),
  z
    .object({
      type: z.literal("experiment"),
      id: z.string(),
      environments: z.array(z.string()),
      projects: relatedEntityProjects,
      tags: relatedEntityTags,
    })
    .strict(),
  z
    .object({
      type: z.literal("rampSchedule"),
      id: z.string(),
      name: z.string(),
      action: z.enum(["start", "step", "complete", "rollback"]),
      step: z
        .number()
        .nullable()
        .describe(
          "The step the ramp is now on, counting from 1. Null at the start, before the first step.",
        ),
      steps: z.number(),
    })
    .strict(),
]);

export type EventRelatedEntity = z.infer<typeof eventRelatedEntity>;

export const eventApprover = z
  .object({ id: z.string(), name: z.string(), email: z.string() })
  .strict();

export type EventApprover = z.infer<typeof eventApprover>;

const eventEnvelopeExtras = {
  requestSource: z
    .enum(eventRequestSources)
    .optional()
    .describe(
      "Where the change came from: the app, the REST API, the MCP server, the AI assistant, a background job (`system`), or `unknown`.",
    ),
  relatedEntities: z
    .array(eventRelatedEntity)
    .optional()
    .describe(
      "Other entities the change touched: the ramp schedule step that published it, experiments whose rules changed or switched on or off, the Feature Flags that run an experiment, or the Feature Flags and experiments that depend on a Saved Group, Constant or Config. Each lists the environments where it was affected.",
    ),
  approvers: z
    .array(eventApprover)
    .optional()
    .describe("Who approved the published revision, when it was reviewed."),
};

export const eventData = <T extends z.ZodTypeAny>(data: T) =>
  z
    .object({
      event: z.enum(zodEventNamesEnum),
      object: z.enum(zodEventResources),
      data,
      api_version: z.string().regex(/[\d]+-[\d]+-[\d]+/),
      created: z.number(),
      projects: z.array(z.string()),
      environments: z.array(z.string()),
      tags: z.array(z.string()),
      containsSecrets: z.boolean(),
      user: z.union([eventUserLoggedIn, eventUser]),
      ...eventEnvelopeExtras,
    })
    .strict();

const webhookTestEventSchema = z.object({ webhookId: z.string() }).strict();

// Deliberately omits the token value and the owning user's identity: these are
// delivered to customer-configured webhooks, so they carry only what is needed
// to find the key in the UI.
const apiKeyExpirationEventSchema = z
  .object({
    id: z.string(),
    description: z.string().optional(),
    expiresAt: z.string(),
  })
  .strict();

export const eventRegistry = {
  feature: {
    created: {
      schema: featureWebhookPayload,
    },
    updated: {
      schema: featureWebhookPayload,
      isDiff: true,
    },
    deleted: {
      schema: featureWebhookPayload,
    },
    "saferollout.ship": {
      schema: safeRolloutDecisionNotificationPayload,
    },
    "saferollout.rollback": {
      schema: safeRolloutDecisionNotificationPayload,
    },
    "saferollout.unhealthy": {
      schema: safeRolloutUnhealthyNotificationPayload,
    },
    "rampSchedule.created": {
      schema: rampScheduleCreatedPayload,
    },
    "rampSchedule.deleted": {
      schema: rampScheduleDeletedPayload,
    },
    "rampSchedule.actions.started": {
      schema: rampScheduleStartedPayload,
    },
    "rampSchedule.actions.completed": {
      schema: rampScheduleCompletedPayload,
    },
    "rampSchedule.actions.rolledBack": {
      schema: rampScheduleRolledBackPayload,
    },
    "rampSchedule.actions.jumped": {
      schema: rampScheduleJumpedPayload,
    },
    "rampSchedule.actions.step.advanced": {
      schema: rampScheduleStepAdvancedPayload,
    },
    "rampSchedule.actions.step.approvalRequired": {
      schema: rampScheduleStepApprovalRequiredPayload,
    },
    "rampSchedule.actions.awaitingStartApproval": {
      schema: rampScheduleAwaitingStartApprovalPayload,
    },
    "rampSchedule.actions.startApproved": {
      schema: rampScheduleStartApprovedPayload,
    },
    "rampSchedule.actions.errorPaused": {
      schema: rampScheduleErrorPausedPayload,
    },
    "rampSchedule.actions.stepHeld": {
      schema: rampScheduleStepHeldPayload,
    },
    "rampSchedule.actions.stepRetrying": {
      schema: rampScheduleStepRetryingPayload,
    },
    "rampSchedule.actions.stepRecovered": {
      schema: rampScheduleStepRecoveredPayload,
    },
    "rampSchedule.actions.paused": {
      schema: rampSchedulePausedPayload,
    },
    "rampSchedule.actions.resumed": {
      schema: rampScheduleResumedPayload,
    },
    "revision.created": {
      schema: featureRevisionCreatedPayload,
    },
    "revision.updated": {
      schema: featureRevisionUpdatedPayload,
    },
    "revision.reviewRequested": {
      schema: featureRevisionReviewRequestedPayload,
    },
    "revision.approved": {
      schema: featureRevisionReviewApprovedPayload,
    },
    "revision.changesRequested": {
      schema: featureRevisionChangesRequestedPayload,
    },
    "revision.commented": {
      schema: featureRevisionCommentedPayload,
    },
    "revision.discarded": {
      schema: featureRevisionDiscardedPayload,
    },
    "revision.reopened": {
      schema: featureRevisionReopenedPayload,
    },
    "revision.recalled": {
      schema: featureRevisionRecalledPayload,
    },
    "revision.reviewRetracted": {
      schema: featureRevisionReviewRetractedPayload,
    },
    "revision.publishScheduleChanged": {
      schema: featureRevisionPublishScheduleChangedPayload,
    },
    "revision.rebased": {
      schema: featureRevisionRebasedPayload,
    },
    "revision.published": {
      schema: featureRevisionPublishedPayload,
    },
    "revision.reverted": {
      schema: featureRevisionRevertedPayload,
    },
    "revision.publishFailed": {
      schema: featureRevisionPublishFailedPayload,
    },
    "revision.reviewersChanged": {
      schema: featureRevisionReviewersChangedPayload,
    },
    "revision.commentEdited": {
      schema: featureRevisionCommentEditedPayload,
    },
    "revision.commentDeleted": {
      schema: featureRevisionCommentDeletedPayload,
    },
  },
  experiment: {
    created: {
      schema: apiExperimentValidator,
    },
    updated: {
      schema: apiExperimentValidator,
      isDiff: true,
    },
    deleted: {
      schema: apiExperimentValidator,
    },
    warning: {
      schema: experimentWarningNotificationPayload,
    },
    "status.started": {
      schema: experimentStartedNotificationPayload,
    },
    "status.stopped": {
      schema: experimentStoppedNotificationPayload,
    },
    "status.endingSoon": {
      schema: experimentEndingSoonNotificationPayload,
    },
    "status.stale": {
      schema: experimentStaleNotificationPayload,
    },
    guardrailFailed: {
      schema: experimentGuardrailFailedNotificationPayload,
    },
    "bandit.weightsChanged": {
      schema: experimentBanditChangedNotificationPayload,
    },
    "info.significance": {
      schema: experimentInfoSignificance,
    },
    "info.scheduled-status-update": {
      schema: experimentInfoScheduledStatusUpdate,
    },
    "decision.ship": {
      schema: experimentDecisionNotificationPayload,
    },
    "decision.rollback": {
      schema: experimentDecisionNotificationPayload,
    },
    "decision.review": {
      schema: experimentDecisionNotificationPayload,
    },
  },
  holdout: {
    created: {
      schema: holdoutCreatedNotificationPayload,
    },
    "status.changed": {
      schema: holdoutStatusChangedNotificationPayload,
    },
    "config.newLinkage": {
      schema: holdoutNewLinkageNotificationPayload,
    },
  },
  sdkConnection: {
    "payloadSize.warning": {
      schema: sdkConnectionPayloadSizeNotificationPayload,
    },
    "proxy.failing": {
      schema: sdkConnectionProxyFailureNotificationPayload,
    },
    "proxy.disabled": {
      schema: sdkConnectionProxyFailureNotificationPayload,
    },
    "proxy.recovered": {
      schema: sdkConnectionProxyRecoveredNotificationPayload,
    },
    "revision.created": {
      schema: sdkConnectionRevisionCreatedPayload,
    },
    "revision.updated": {
      schema: sdkConnectionRevisionUpdatedPayload,
    },
    "revision.reviewRequested": {
      schema: sdkConnectionRevisionReviewRequestedPayload,
    },
    "revision.approved": {
      schema: sdkConnectionRevisionApprovedPayload,
    },
    "revision.changesRequested": {
      schema: sdkConnectionRevisionChangesRequestedPayload,
    },
    "revision.commented": {
      schema: sdkConnectionRevisionCommentedPayload,
    },
    "revision.discarded": {
      schema: sdkConnectionRevisionDiscardedPayload,
    },
    "revision.rebased": {
      schema: sdkConnectionRevisionRebasedPayload,
    },
    "revision.published": {
      schema: sdkConnectionRevisionPublishedPayload,
    },
    "revision.reverted": {
      schema: sdkConnectionRevisionRevertedPayload,
    },
    "revision.reopened": {
      schema: sdkConnectionRevisionReopenedPayload,
    },
    "revision.recalled": {
      schema: sdkConnectionRevisionRecalledPayload,
    },
    "revision.reviewRetracted": {
      schema: sdkConnectionRevisionReviewRetractedPayload,
    },
    "revision.publishScheduleChanged": {
      schema: sdkConnectionRevisionPublishScheduleChangedPayload,
    },
    "revision.publishFailed": {
      schema: sdkConnectionRevisionPublishFailedPayload,
    },
  },
  savedGroup: {
    created: {
      schema: apiSavedGroupValidator,
    },
    updated: {
      schema: apiSavedGroupValidator,
      isDiff: true,
    },
    deleted: {
      schema: apiSavedGroupValidator,
    },
    "revision.created": {
      schema: savedGroupRevisionCreatedPayload,
    },
    "revision.updated": {
      schema: savedGroupRevisionUpdatedPayload,
    },
    "revision.reviewRequested": {
      schema: savedGroupRevisionReviewRequestedPayload,
    },
    "revision.approved": {
      schema: savedGroupRevisionApprovedPayload,
    },
    "revision.changesRequested": {
      schema: savedGroupRevisionChangesRequestedPayload,
    },
    "revision.commented": {
      schema: savedGroupRevisionCommentedPayload,
    },
    "revision.discarded": {
      schema: savedGroupRevisionDiscardedPayload,
    },
    "revision.rebased": {
      schema: savedGroupRevisionRebasedPayload,
    },
    "revision.published": {
      schema: savedGroupRevisionPublishedPayload,
    },
    "revision.reverted": {
      schema: savedGroupRevisionRevertedPayload,
    },
    "revision.reopened": {
      schema: savedGroupRevisionReopenedPayload,
    },
    "revision.recalled": {
      schema: savedGroupRevisionRecalledPayload,
    },
    "revision.reviewRetracted": {
      schema: savedGroupRevisionReviewRetractedPayload,
    },
    "revision.publishScheduleChanged": {
      schema: savedGroupRevisionPublishScheduleChangedPayload,
    },
    "revision.publishFailed": {
      schema: savedGroupRevisionPublishFailedPayload,
    },
    "revision.reviewersChanged": {
      schema: savedGroupRevisionReviewersChangedPayload,
    },
    "revision.commentEdited": {
      schema: savedGroupRevisionCommentEditedPayload,
    },
    "revision.commentDeleted": {
      schema: savedGroupRevisionCommentDeletedPayload,
    },
  },
  constant: {
    created: {
      schema: apiConstantValidator,
    },
    updated: {
      schema: apiConstantValidator,
      isDiff: true,
    },
    deleted: {
      schema: apiConstantValidator,
    },
    "revision.created": {
      schema: constantRevisionCreatedPayload,
    },
    "revision.updated": {
      schema: constantRevisionUpdatedPayload,
    },
    "revision.reviewRequested": {
      schema: constantRevisionReviewRequestedPayload,
    },
    "revision.approved": {
      schema: constantRevisionApprovedPayload,
    },
    "revision.changesRequested": {
      schema: constantRevisionChangesRequestedPayload,
    },
    "revision.commented": {
      schema: constantRevisionCommentedPayload,
    },
    "revision.discarded": {
      schema: constantRevisionDiscardedPayload,
    },
    "revision.rebased": {
      schema: constantRevisionRebasedPayload,
    },
    "revision.published": {
      schema: constantRevisionPublishedPayload,
    },
    "revision.reverted": {
      schema: constantRevisionRevertedPayload,
    },
    "revision.reopened": {
      schema: constantRevisionReopenedPayload,
    },
    "revision.recalled": {
      schema: constantRevisionRecalledPayload,
    },
    "revision.reviewRetracted": {
      schema: constantRevisionReviewRetractedPayload,
    },
    "revision.publishScheduleChanged": {
      schema: constantRevisionPublishScheduleChangedPayload,
    },
    "revision.publishFailed": {
      schema: constantRevisionPublishFailedPayload,
    },
    "revision.reviewersChanged": {
      schema: constantRevisionReviewersChangedPayload,
    },
    "revision.commentEdited": {
      schema: constantRevisionCommentEditedPayload,
    },
    "revision.commentDeleted": {
      schema: constantRevisionCommentDeletedPayload,
    },
  },
  config: {
    created: {
      schema: apiConfigValidator,
    },
    updated: {
      schema: apiConfigValidator,
      isDiff: true,
    },
    deleted: {
      schema: apiConfigValidator,
    },
    "revision.created": {
      schema: configRevisionCreatedPayload,
    },
    "revision.updated": {
      schema: configRevisionUpdatedPayload,
    },
    "revision.reviewRequested": {
      schema: configRevisionReviewRequestedPayload,
    },
    "revision.approved": {
      schema: configRevisionApprovedPayload,
    },
    "revision.changesRequested": {
      schema: configRevisionChangesRequestedPayload,
    },
    "revision.commented": {
      schema: configRevisionCommentedPayload,
    },
    "revision.discarded": {
      schema: configRevisionDiscardedPayload,
    },
    "revision.rebased": {
      schema: configRevisionRebasedPayload,
    },
    "revision.published": {
      schema: configRevisionPublishedPayload,
    },
    "revision.reverted": {
      schema: configRevisionRevertedPayload,
    },
    "revision.reopened": {
      schema: configRevisionReopenedPayload,
    },
    "revision.recalled": {
      schema: configRevisionRecalledPayload,
    },
    "revision.reviewRetracted": {
      schema: configRevisionReviewRetractedPayload,
    },
    "revision.publishScheduleChanged": {
      schema: configRevisionPublishScheduleChangedPayload,
    },
    "revision.publishFailed": {
      schema: configRevisionPublishFailedPayload,
    },
    "revision.reviewersChanged": {
      schema: configRevisionReviewersChangedPayload,
    },
    "revision.commentEdited": {
      schema: configRevisionCommentEditedPayload,
    },
    "revision.commentDeleted": {
      schema: configRevisionCommentDeletedPayload,
    },
  },
  user: {
    login: {
      schema: userLoginInterface,
      isDiff: false,
    },
  },
  apiKey: {
    expiring: {
      schema: apiKeyExpirationEventSchema,
      isDiff: false,
    },
    expired: {
      schema: apiKeyExpirationEventSchema,
      isDiff: false,
    },
  },
  webhook: {
    test: {
      schema: webhookTestEventSchema,
      isDiff: false,
    },
  },
} as const;

/**
 * Supported resources for event notifications
 */
export const eventResources = Object.keys(eventRegistry) as EventResource[];

// Only use this for zod validations!
export const zodEventResources = eventResources as UnionToTuple<EventResource>;

export const eventNames = (
  Object.keys(eventRegistry) as [EventResource]
).reduce<EventName[]>(
  (names, key) => [
    ...names,
    ...Object.keys(eventRegistry[key]).map(
      (name) => `${key}.${name}` as EventName,
    ),
  ],
  [] as EventName[],
);

// Only use this for zod validations! Asserted to a non-empty tuple of the union
// element type rather than `UnionToTuple<EventName>` — that maps a
// union to an exact ordered tuple by recursing once per member, and the event
// union has grown large enough to blow tsc's instantiation-depth limit (TS2589).
// z.enum only needs `[string, ...string[]]`, and infers the same
// `EventName` value type either way, so runtime behavior is identical.
export const zodEventNamesEnum = eventNames as [EventName, ...EventName[]];

export const eventPayloadData = <
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
>(
  resource: Resource,
  event: Event,
) => {
  const data = eventRegistry[resource][event] as WebhookEntry;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const schema = data.schema as z.ZodObject<any>;

  const ret = z.object({
    object: schema,
    ...(data.isDiff
      ? {
          previous_attributes: schema.partial(),
          changes: z
            .object({
              added: z.record(z.string(), z.unknown()),
              removed: z.record(z.string(), z.unknown()),
              modified: z.array(z.unknown()),
            })
            .optional(),
        }
      : {}),
  });

  if (!data.extra) return ret;

  return z.union([ret, data.extra]);
};

export const eventPayload = <
  Resource extends EventResource,
  Event extends ResourceEvents<Resource>,
>(
  resource: Resource,
  event: Event,
) =>
  z.object({
    event: z.literal(`${resource}.${event}`),
    object: z.literal(resource),
    api_version: z.string(),
    created: z.number(),
    data: eventPayloadData(resource, event),
    user: eventUser,
    tags: z.array(z.string()),
    environments: z
      .array(z.string())
      .describe(
        "The environments affected by the change described by this event. For live-state events (e.g. `feature.updated`) these are the environments whose effective configuration actually changed; for draft lifecycle events (`*.revision.*`) they are the environments the proposed changes would affect. Webhook environment filters match against this field. An empty array means the event has no environment-scoped impact (it will only be delivered to subscriptions without an environment filter).",
      ),
    containsSecrets: z.boolean(),
    ...eventEnvelopeExtras,
  });
