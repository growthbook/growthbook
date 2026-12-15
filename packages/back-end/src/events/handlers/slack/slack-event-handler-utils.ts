import type { KnownBlock, MessageAttachment } from "@slack/types";
import formatNumber from "number-format.js";
import omit from "lodash/omit";
import pick from "lodash/pick";
import isEqual from "lodash/isEqual";
import {
  EventEnvelope,
  LegacyEventEnvelope,
} from "shared/types/events/notification-events";
import { EventInterface } from "shared/types/events/event";
import { SlackIntegrationInterface } from "shared/types/slack-integration";
import {
  ExperimentWarningNotificationPayload,
  ExperimentInfoSignificancePayload,
  ExperimentInfoScheduledStatusUpdatePayload,
  ExperimentDecisionNotificationPayload,
  SafeRolloutDecisionNotificationPayload,
  SafeRolloutUnhealthyNotificationPayload,
  RampScheduleStepApprovalRequiredPayload,
  eventUserLabel,
  eventUserPerson,
} from "shared/validators";
import {
  DiffResult,
  HierarchicalValue,
  HierarchicalModification,
  SimpleModification,
  ItemFieldChange,
  type ModificationItem,
} from "shared/types/events/diff";
import {
  FilterDataForNotificationEvent,
  getFilterDataForNotificationEvent,
} from "back-end/src/events/handlers/utils";
import { APP_ORIGIN } from "back-end/src/util/secrets";
import { cancellableFetch } from "back-end/src/util/http.util";
import { logger } from "back-end/src/util/logger";
import {
  EXPERIMENT_DECISION_LABELS,
  EXPERIMENT_EVENT_LABELS,
  EXPERIMENT_WARNING_LABELS,
  SCHEDULED_STATUS_UPDATE_LABELS,
  type ExperimentDecision,
} from "back-end/src/services/experimentChanges/experimentEventLabels";
import {
  getSrmFields,
  getSrmTotalUnits,
} from "back-end/src/services/experimentChanges/experimentSrmSummary";
import { variationMarkdown } from "back-end/src/services/experimentChanges/experimentStoppedSummary";
import { escapeInlineMarkdown } from "back-end/src/services/notificationCards/markdown";
import type { AlertField } from "./alertMessage";
import {
  type ExperimentIdentity,
  buildExperimentAlertMessage,
} from "./experimentAlertMessage";
import { buildHoldoutAlertMessage } from "./holdoutAlerts";
import {
  buildSdkConnectionAlertMessage,
  buildSdkProxyAlertMessage,
} from "./sdkConnectionAlerts";
import { buildExperimentAlertMessageForEvent } from "./experimentAlerts";

// region Filtering

export type DataForNotificationEvent = {
  filterData: FilterDataForNotificationEvent;
  slackMessage: SlackMessage;
};

export const getSlackMessageForNotificationEvent = async (
  event: EventEnvelope,
  eventId: string,
): Promise<SlackMessage | null> => {
  const stored: StoredEvent = { id: eventId, data: event };
  let invalidEvent: never;

  switch (event.event) {
    case "user.login":
      return null;

    case "feature.created":
      return buildSlackMessageForFeatureCreatedEvent(
        event.data.object.id,
        stored,
      );

    case "feature.updated":
      return buildSlackMessageForFeatureUpdatedEvent(
        event.data.object.id,
        stored,
      );

    case "feature.deleted":
      return buildSlackMessageForFeatureDeletedEvent(
        event.data.object.id,
        stored,
      );

    case "feature.saferollout.ship":
      return buildSlackMessageForSafeRolloutShipEvent(
        event.data.object,
        stored,
      );

    case "feature.saferollout.rollback":
      return buildSlackMessageForSafeRolloutRollbackEvent(
        event.data.object,
        stored,
      );

    case "feature.saferollout.unhealthy":
      return buildSlackMessageForSafeRolloutUnhealthyEvent(
        event.data.object,
        stored,
      );

    case "experiment.created":
      return await buildSlackMessageForExperimentCreatedEvent(
        event.data.object,
        stored,
      );

    case "experiment.updated":
      return await buildSlackMessageForExperimentUpdatedEvent(
        event.data.object,
        stored,
      );

    case "experiment.status.started":
    case "experiment.status.stopped":
    case "experiment.status.endingSoon":
    case "experiment.status.stale":
    case "experiment.guardrailFailed":
    case "experiment.bandit.weightsChanged":
      return buildExperimentAlertMessageForEvent(event);

    case "holdout.created":
    case "holdout.status.changed":
    case "holdout.config.newLinkage":
      return buildHoldoutAlertMessage(event);

    case "sdkConnection.payloadSize.warning":
      return buildSdkConnectionAlertMessage(event);

    case "sdkConnection.proxy.failing":
    case "sdkConnection.proxy.disabled":
    case "sdkConnection.proxy.recovered":
      return buildSdkProxyAlertMessage(event);

    case "sdkConnection.revision.created":
    case "sdkConnection.revision.updated":
    case "sdkConnection.revision.reviewRequested":
    case "sdkConnection.revision.approved":
    case "sdkConnection.revision.changesRequested":
    case "sdkConnection.revision.commented":
    case "sdkConnection.revision.discarded":
    case "sdkConnection.revision.rebased":
    case "sdkConnection.revision.published":
    case "sdkConnection.revision.reverted":
    case "sdkConnection.revision.reopened":
    case "sdkConnection.revision.recalled":
    case "sdkConnection.revision.reviewRetracted":
    case "sdkConnection.revision.publishScheduleChanged":
    case "sdkConnection.revision.publishFailed":
      return buildSlackMessageForSdkConnectionRevisionEvent(
        event.event,
        event.data.object,
        stored,
      );

    case "experiment.warning":
      return buildSlackMessageForExperimentWarningEvent(event.data.object);

    case "experiment.info.significance":
      return buildSlackMessageForExperimentInfoSignificanceEvent(
        event.data.object,
      );

    case "experiment.info.scheduled-status-update":
      return buildSlackMessageForExperimentScheduledStatusUpdateEvent(
        event.data.object,
      );

    case "experiment.deleted":
      return await buildSlackMessageForExperimentDeletedEvent(
        event.data.object,
        stored,
      );

    case "experiment.decision.ship":
      return buildSlackMessageForExperimentDecisionEvent(
        event.data.object,
        "ship",
      );

    case "experiment.decision.rollback":
      return buildSlackMessageForExperimentDecisionEvent(
        event.data.object,
        "rollback",
      );

    case "experiment.decision.review":
      return buildSlackMessageForExperimentDecisionEvent(
        event.data.object,
        "review",
      );

    case "webhook.test":
      return buildSlackMessageForWebhookTestEvent(event.data.object.webhookId);

    case "feature.rampSchedule.created":
    case "feature.rampSchedule.deleted":
    case "feature.rampSchedule.actions.started":
    case "feature.rampSchedule.actions.completed":
    case "feature.rampSchedule.actions.rolledBack":
    case "feature.rampSchedule.actions.jumped":
    case "feature.rampSchedule.actions.step.advanced":
    case "feature.rampSchedule.actions.step.approvalRequired":
    case "feature.rampSchedule.actions.awaitingStartApproval":
    case "feature.rampSchedule.actions.startApproved":
    case "feature.rampSchedule.actions.errorPaused":
    case "feature.rampSchedule.actions.stepHeld":
    case "feature.rampSchedule.actions.stepRetrying":
    case "feature.rampSchedule.actions.stepRecovered":
    case "feature.rampSchedule.actions.paused":
    case "feature.rampSchedule.actions.resumed":
      return buildSlackMessageForRampScheduleEvent(
        event.event,
        event.data.object,
        stored,
      );

    case "feature.revision.created":
    case "feature.revision.updated":
    case "feature.revision.reviewRequested":
    case "feature.revision.approved":
    case "feature.revision.changesRequested":
    case "feature.revision.commented":
    case "feature.revision.discarded":
    case "feature.revision.reopened":
    case "feature.revision.recalled":
    case "feature.revision.reviewRetracted":
    case "feature.revision.reviewersChanged":
    case "feature.revision.commentEdited":
    case "feature.revision.commentDeleted":
    case "feature.revision.publishScheduleChanged":
    case "feature.revision.rebased":
    case "feature.revision.published":
    case "feature.revision.reverted":
    case "feature.revision.publishFailed":
      return buildSlackMessageForRevisionEvent(
        event.event,
        event.data.object,
        stored,
      );

    case "savedGroup.created":
      return buildSlackMessageForSavedGroupCreatedEvent(
        event.data.object,
        stored,
      );

    case "savedGroup.updated":
      return buildSlackMessageForSavedGroupUpdatedEvent(
        event.data.object,
        stored,
      );

    case "savedGroup.deleted":
      return buildSlackMessageForSavedGroupDeletedEvent(
        event.data.object,
        stored,
      );

    case "savedGroup.revision.created":
    case "savedGroup.revision.updated":
    case "savedGroup.revision.reviewRequested":
    case "savedGroup.revision.approved":
    case "savedGroup.revision.changesRequested":
    case "savedGroup.revision.commented":
    case "savedGroup.revision.discarded":
    case "savedGroup.revision.rebased":
    case "savedGroup.revision.published":
    case "savedGroup.revision.reverted":
    case "savedGroup.revision.reopened":
    case "savedGroup.revision.recalled":
    case "savedGroup.revision.reviewRetracted":
    case "savedGroup.revision.reviewersChanged":
    case "savedGroup.revision.commentEdited":
    case "savedGroup.revision.commentDeleted":
    case "savedGroup.revision.publishScheduleChanged":
    case "savedGroup.revision.publishFailed":
      return buildSlackMessageForSavedGroupRevisionEvent(
        event.event,
        event.data.object,
        stored,
      );

    case "constant.created":
      return buildSlackMessageForConstantCreatedEvent(
        event.data.object,
        stored,
      );

    case "constant.updated":
      return buildSlackMessageForConstantUpdatedEvent(
        event.data.object,
        stored,
      );

    case "constant.deleted":
      return buildSlackMessageForConstantDeletedEvent(
        event.data.object,
        stored,
      );

    case "constant.revision.created":
    case "constant.revision.updated":
    case "constant.revision.reviewRequested":
    case "constant.revision.approved":
    case "constant.revision.changesRequested":
    case "constant.revision.commented":
    case "constant.revision.discarded":
    case "constant.revision.rebased":
    case "constant.revision.published":
    case "constant.revision.reverted":
    case "constant.revision.reopened":
    case "constant.revision.recalled":
    case "constant.revision.reviewRetracted":
    case "constant.revision.reviewersChanged":
    case "constant.revision.commentEdited":
    case "constant.revision.commentDeleted":
    case "constant.revision.publishScheduleChanged":
    case "constant.revision.publishFailed":
      return buildSlackMessageForConstantRevisionEvent(
        event.event,
        event.data.object,
        stored,
      );

    case "config.created":
      return buildSlackMessageForConfigCreatedEvent(event.data.object, stored);

    case "config.updated":
      return buildSlackMessageForConfigUpdatedEvent(event.data.object, stored);

    case "config.deleted":
      return buildSlackMessageForConfigDeletedEvent(event.data.object, stored);

    case "config.revision.created":
    case "config.revision.updated":
    case "config.revision.reviewRequested":
    case "config.revision.approved":
    case "config.revision.changesRequested":
    case "config.revision.commented":
    case "config.revision.discarded":
    case "config.revision.rebased":
    case "config.revision.published":
    case "config.revision.reverted":
    case "config.revision.reopened":
    case "config.revision.recalled":
    case "config.revision.reviewRetracted":
    case "config.revision.reviewersChanged":
    case "config.revision.commentEdited":
    case "config.revision.commentDeleted":
    case "config.revision.publishScheduleChanged":
    case "config.revision.publishFailed":
      return buildSlackMessageForConfigRevisionEvent(
        event.event,
        event.data.object,
        stored,
      );

    case "apiKey.expiring":
    case "apiKey.expired":
      return buildSlackMessageForApiKeyExpirationEvent(
        event.event,
        event.data.object,
      );

    default:
      invalidEvent = event;
      throw `Invalid event: ${invalidEvent}`;
  }
};

export const getSlackMessageForLegacyNotificationEvent = async (
  event: LegacyEventEnvelope,
  eventId: string,
): Promise<SlackMessage | null> => {
  const stored: StoredEvent = { id: eventId, data: event };
  let invalidEvent: never;

  switch (event.event) {
    case "user.login":
      return null;

    case "feature.created":
      return buildSlackMessageForFeatureCreatedEvent(
        event.data.current.id,
        stored,
      );

    case "feature.updated":
      return buildSlackMessageForFeatureUpdatedEvent(
        event.data.current.id,
        stored,
      );

    case "feature.deleted":
      return buildSlackMessageForFeatureDeletedEvent(
        event.data.previous.id,
        stored,
      );

    case "experiment.created":
      return await buildSlackMessageForExperimentCreatedEvent(
        event.data.current,
        stored,
      );

    case "experiment.updated":
      return await buildSlackMessageForExperimentUpdatedEvent(
        event.data.current,
        stored,
      );

    case "experiment.warning":
      return buildSlackMessageForExperimentWarningEvent(event.data);

    case "experiment.deleted":
      return await buildSlackMessageForExperimentDeletedEvent(
        event.data.previous,
        stored,
      );

    case "webhook.test":
      return buildSlackMessageForWebhookTestEvent(event.data.webhookId);

    default:
      invalidEvent = event;
      throw `Invalid event: ${invalidEvent}`;
  }
};

export const getSlackDataForNotificationEvent = async (
  event: EventInterface,
): Promise<DataForNotificationEvent | null> => {
  if (event.event === "webhook.test") return null;

  const filterData = getFilterDataForNotificationEvent(event.data);
  if (!filterData) return null;

  const slackMessage = await (event.version
    ? getSlackMessageForNotificationEvent(event.data, event.id)
    : getSlackMessageForLegacyNotificationEvent(event.data, event.id));

  if (!slackMessage) return null;

  return { filterData, slackMessage };
};

// endregion Filtering -> feature

// endregion Filtering

// region Slack API

/**
 * GrowthBook Slack context that should be appended to all messages
 * @param slackIntegration
 */
export const getSlackIntegrationContextBlock = (
  slackIntegration: SlackIntegrationInterface,
): KnownBlock => {
  return {
    type: "context",
    elements: [
      {
        type: "image",
        image_url:
          "https://github.com/growthbook/growthbook/blob/main/packages/front-end/public/logo/Logo-mark.png?raw=true",
        alt_text: "GrowthBook logo",
      },
      {
        type: "plain_text",
        text: `This was sent from your Slack integration: ${slackIntegration.name}`,
      },
    ],
  };
};

// region Event-specific messages

// region Event-specific messages -> Feature

export const getFeatureUrlFormatted = (featureId: string): string =>
  `\n• <${APP_ORIGIN}/features/${featureId}|View Feature>`;

export const getEventUrlFormatted = (eventId: string): string =>
  `\n• <${APP_ORIGIN}/events/${eventId}|View Event>`;

// The stored event a message describes: its id for the event link, and the
// payload the caller already holds, so builders never read it back.
export type StoredEvent = {
  id: string;
  data: { user?: EventEnvelope["user"]; data?: Record<string, unknown> };
};

export const getEventUserFormatted = (
  user: EventEnvelope["user"] | undefined,
): string => {
  if (!user) return "an unknown user";

  if (user.type === "system") return "an automated process";
  if (user.type === "api_key" && !user.name && !eventUserPerson(user)) {
    return `an API request with key ending in ...${user.apiKey.slice(-4)}`;
  }
  return eventUserLabel(user, { withEmail: true }) || "unknown";
};

const buildSlackMessageForFeatureCreatedEvent = (
  featureId: string,
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);

  const text = `The feature ${featureId} has been created by ${eventUser}`;

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The feature *${featureId}* has been created by ${eventUser}.` +
            getFeatureUrlFormatted(featureId) +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

const buildSlackMessageForFeatureUpdatedEvent = (
  featureId: string,
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);

  let changeBlocks: KnownBlock[] = [];

  // Check if we have changes (diff) to format
  if (event?.data?.data && "changes" in event.data.data) {
    const formattedDiff = formatDiffForSlack(
      event.data.data.changes as DiffResult,
      {
        itemLabelFields: [
          "type",
          "value",
          "coverage",
          "condition",
          "savedGroupTargeting",
          "prerequisites",
        ],
      },
    );
    changeBlocks = formattedDiff.blocks;
  }

  const isUnknownUser = eventUser === "an unknown user";
  const text = `The feature ${featureId} has been updated ${isUnknownUser ? "automatically" : `by ${eventUser}`}`;

  // If no change blocks, show a fallback message
  if (changeBlocks.length === 0) {
    changeBlocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "_Changes cannot be displayed here._",
        },
      },
    ];
  }

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The feature *${featureId}* has been updated ${isUnknownUser ? "automatically" : `by ${eventUser}`}.` +
            getFeatureUrlFormatted(featureId) +
            getEventUrlFormatted(event.id),
        },
      },
      ...changeBlocks,
    ],
  };
};

const buildSlackMessageForFeatureDeletedEvent = (
  featureId: string,
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);
  const text = `The feature ${featureId} has been deleted by ${eventUser}.`;

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The feature *${featureId}* has been deleted by ${eventUser}.` +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

const buildSlackMessageForSafeRolloutShipEvent = (
  data: SafeRolloutDecisionNotificationPayload,
  event: StoredEvent,
): SlackMessage => {
  const text = `A Safe Rollout on feature ${data.featureId} in environment ${data.environment} is ready to ship to 100% of traffic.`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            text +
            getFeatureUrlFormatted(data.featureId) +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

const buildSlackMessageForSafeRolloutRollbackEvent = (
  data: SafeRolloutDecisionNotificationPayload,
  event: StoredEvent,
): SlackMessage => {
  const text = `A Safe Rollout on feature ${data.featureId} in environment ${data.environment} has a failing guardrail and should be rolled back.`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            text +
            getFeatureUrlFormatted(data.featureId) +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

const buildSlackMessageForSafeRolloutUnhealthyEvent = (
  data: SafeRolloutUnhealthyNotificationPayload,
  event: StoredEvent,
): SlackMessage => {
  const text = `A Safe Rollout on feature ${data.featureId} in environment ${data.environment} is failing a health check and may not be working as expected.`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            text +
            getFeatureUrlFormatted(data.featureId) +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

// endregion Event-specific messages -> Feature

// region Event-specific messages -> Ramp Schedule

type RampBasePayload = {
  rampName: string;
  currentStepIndex?: number;
  targetStepIndex?: number;
};

const buildSlackMessageForRampScheduleEvent = (
  eventType: string,
  data: RampBasePayload &
    Partial<RampScheduleStepApprovalRequiredPayload> & {
      reason?: string;
      attempts?: number;
    },
  event: StoredEvent,
): SlackMessage => {
  const name = `*${data.rampName}*`;
  const step = (data.currentStepIndex ?? -1) + 1;
  const jumpTarget = (data.targetStepIndex ?? 0) + 1;

  let text: string;
  switch (eventType) {
    case "feature.rampSchedule.created":
      text = `Ramp schedule ${name} was created`;
      break;
    case "feature.rampSchedule.deleted":
      text = `Ramp schedule ${name} was deleted`;
      break;
    case "feature.rampSchedule.actions.started":
      text = `Ramp schedule ${name} has started`;
      break;
    case "feature.rampSchedule.actions.completed":
      text = `Ramp schedule ${name} has completed`;
      break;
    case "feature.rampSchedule.actions.rolledBack":
      text = `Ramp schedule ${name} was rolled back to start${data.reason ? ` (${data.reason})` : ""}`;
      break;
    case "feature.rampSchedule.actions.jumped":
      text = `Ramp schedule ${name} jumped to step ${jumpTarget}`;
      break;
    case "feature.rampSchedule.actions.step.advanced":
      text = `Ramp schedule ${name} advanced to step ${step}`;
      break;
    case "feature.rampSchedule.actions.step.approvalRequired":
      text = `Ramp schedule ${name} step ${step} requires approval`;
      break;
    case "feature.rampSchedule.actions.awaitingStartApproval":
      text = `Ramp schedule ${name} is awaiting start approval`;
      break;
    case "feature.rampSchedule.actions.startApproved":
      text = `Ramp schedule ${name} start was approved`;
      break;
    case "feature.rampSchedule.actions.errorPaused":
      text = `Ramp schedule ${name} paused on an error: ${data.reason}`;
      break;
    case "feature.rampSchedule.actions.stepHeld":
      text = `Ramp schedule ${name} is holding step ${step}: ${data.reason}`;
      break;
    case "feature.rampSchedule.actions.stepRetrying":
      text = `Ramp schedule ${name} is retrying a failed step: ${data.reason}`;
      break;
    case "feature.rampSchedule.actions.stepRecovered":
      text = `Ramp schedule ${name} recovered after ${data.attempts} failed ${data.attempts === 1 ? "attempt" : "attempts"}`;
      break;
    case "feature.rampSchedule.actions.paused":
      text = `Ramp schedule ${name} was paused${data.reason ? `: ${data.reason}` : ""}`;
      break;
    case "feature.rampSchedule.actions.resumed":
      text = `Ramp schedule ${name} was resumed`;
      break;
    default:
      text = `Ramp schedule ${name}: ${eventType}`;
  }

  const blocks: KnownBlock[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: text + getEventUrlFormatted(event.id),
      },
    },
  ];

  if (
    eventType === "feature.rampSchedule.actions.step.approvalRequired" &&
    data.approvalNotes
  ) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `*Approval notes:* ${data.approvalNotes}` },
    });
  }

  return { text, blocks };
};

// endregion Event-specific messages -> Ramp Schedule

// region Event-specific messages -> Feature Revision

// Events saved before revision payloads became references carry the old
// entity field, and still get delivered and retried after an upgrade.
type RevisionSlackData = {
  feature?: { id: string };
  featureId?: string;
  version?: number;
  reviewComment?: string | null;
  revertedToVersion?: number;
  failureReason?: string;
  terminal?: boolean;
  attempts?: number;
};

// Shared suffix for a `*.revision.publishFailed` Slack message: the reason plus
// whether it was terminal or gave up after N retries.
const formatPublishFailedSuffix = (data: {
  failureReason?: string;
  terminal?: boolean;
  attempts?: number;
}): string => {
  const cause = data.terminal
    ? "won't retry"
    : `gave up after ${data.attempts ?? 0} attempts`;
  const reason = data.failureReason ? ` — _${data.failureReason}_` : "";
  return ` (${cause})${reason}`;
};

const buildSlackMessageForRevisionEvent = (
  eventType: string,
  data: RevisionSlackData,
  event: StoredEvent,
): SlackMessage => {
  const featureId = data.feature?.id ?? data.featureId ?? "";
  const feature = `*${featureId}*`;
  const version = `v${data.version ?? "?"}`;
  const reviewerName = eventUserLabel(event.data.user ?? null) || "someone";
  const commentSuffix = data.reviewComment ? ` — _${data.reviewComment}_` : "";

  let text: string;
  switch (eventType) {
    case "feature.revision.created":
      text = `Draft revision ${version} created for feature ${feature}`;
      break;
    case "feature.revision.updated":
      text = `Draft revision ${version} of feature ${feature} was updated`;
      break;
    case "feature.revision.reviewRequested":
      text = `Review requested for revision ${version} of feature ${feature}${commentSuffix}`;
      break;
    case "feature.revision.approved":
      text = `Revision ${version} of feature ${feature} approved by ${reviewerName}${commentSuffix}`;
      break;
    case "feature.revision.changesRequested":
      text = `Changes requested on revision ${version} of feature ${feature} by ${reviewerName}${commentSuffix}`;
      break;
    case "feature.revision.commented":
      text = `Comment on revision ${version} of feature ${feature} by ${reviewerName}${commentSuffix}`;
      break;
    case "feature.revision.discarded":
      text = `Draft revision ${version} of feature ${feature} was discarded`;
      break;
    case "feature.revision.reopened":
      text = `Discarded revision ${version} of feature ${feature} was reopened as a draft`;
      break;
    case "feature.revision.recalled":
      text = `The review request on revision ${version} of Feature Flag ${feature} was recalled`;
      break;
    case "feature.revision.reviewRetracted":
      text = `A review verdict on revision ${version} of Feature Flag ${feature} was retracted`;
      break;
    case "feature.revision.reviewersChanged":
      text = `Reviewers of revision ${version} of Feature Flag ${feature} changed by ${reviewerName}`;
      break;
    case "feature.revision.commentEdited":
      text = `Comment on revision ${version} of Feature Flag ${feature} edited by ${reviewerName}${commentSuffix}`;
      break;
    case "feature.revision.commentDeleted":
      text = `Comment on revision ${version} of Feature Flag ${feature} deleted by ${reviewerName}`;
      break;
    case "feature.revision.publishScheduleChanged":
      text = `The scheduled publish for revision ${version} of Feature Flag ${feature} changed`;
      break;
    case "feature.revision.rebased":
      text = `Draft revision ${version} of feature ${feature} was rebased`;
      break;
    case "feature.revision.published":
      text = `Revision ${version} of feature ${feature} was published`;
      break;
    case "feature.revision.reverted":
      text = `Feature ${feature} was reverted to revision v${data.revertedToVersion ?? "?"}`;
      break;
    case "feature.revision.publishFailed":
      text = `Scheduled publish of revision ${version} for feature ${feature} failed${formatPublishFailedSuffix(data)}`;
      break;
    default:
      text = `Feature ${feature} revision ${version}: ${eventType}`;
  }

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            text +
            getFeatureUrlFormatted(featureId) +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

// endregion Event-specific messages -> Feature Revision

// region Event-specific messages -> Saved Group

export const getSavedGroupUrlFormatted = (savedGroupId: string): string =>
  `\n• <${APP_ORIGIN}/saved-groups/${savedGroupId}|View Saved Group>`;

const buildSlackMessageForSavedGroupCreatedEvent = (
  savedGroup: { id: string; name: string },
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);
  const text = `The saved group ${savedGroup.name} has been created by ${eventUser}.`;

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The saved group *${savedGroup.name}* has been created by ${eventUser}.` +
            getSavedGroupUrlFormatted(savedGroup.id) +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

const buildSlackMessageForSavedGroupUpdatedEvent = (
  savedGroup: { id: string; name: string },
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);

  let changeBlocks: KnownBlock[] = [];
  if (event?.data?.data && "changes" in event.data.data) {
    const formattedDiff = formatDiffForSlack(
      event.data.data.changes as DiffResult,
      {
        itemLabelFields: [
          "name",
          "condition",
          "values",
          "projects",
          "archived",
        ],
      },
    );
    changeBlocks = formattedDiff.blocks;
  }

  const isUnknownUser = eventUser === "an unknown user";
  const text = `The saved group ${savedGroup.name} has been updated ${isUnknownUser ? "automatically" : `by ${eventUser}`}`;

  if (changeBlocks.length === 0) {
    changeBlocks = [
      {
        type: "section",
        text: { type: "mrkdwn", text: "_Changes cannot be displayed here._" },
      },
    ];
  }

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The saved group *${savedGroup.name}* has been updated ${isUnknownUser ? "automatically" : `by ${eventUser}`}.` +
            getSavedGroupUrlFormatted(savedGroup.id) +
            getEventUrlFormatted(event.id),
        },
      },
      ...changeBlocks,
    ],
  };
};

const buildSlackMessageForSavedGroupDeletedEvent = (
  savedGroup: { id: string; name: string },
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);
  const text = `The saved group ${savedGroup.name} has been deleted by ${eventUser}.`;

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The saved group *${savedGroup.name}* has been deleted by ${eventUser}.` +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

type SavedGroupRevisionSlackData = {
  version?: number;
  savedGroup?: { id: string; name: string };
  baseSavedGroup?: { id: string; name: string };
  change?: string;
  reviewComment?: string | null;
  revertedToVersion?: number;
  failureReason?: string;
  terminal?: boolean;
  attempts?: number;
};

const buildSlackMessageForSavedGroupRevisionEvent = (
  eventType: string,
  data: SavedGroupRevisionSlackData,
  event: StoredEvent,
): SlackMessage => {
  const savedGroup = data.savedGroup ?? data.baseSavedGroup;
  const group = `*${savedGroup?.name ?? ""}*`;
  const version = `v${data.version ?? "?"}`;
  const reviewerName = eventUserLabel(event.data.user ?? null) || "someone";
  const commentSuffix = data.reviewComment ? ` — _${data.reviewComment}_` : "";

  let text: string;
  switch (eventType) {
    case "savedGroup.revision.created":
      text = `Draft revision ${version} created for saved group ${group}`;
      break;
    case "savedGroup.revision.updated":
      text = `Draft revision ${version} of saved group ${group} was updated${data.change ? ` (${data.change})` : ""}`;
      break;
    case "savedGroup.revision.reviewRequested":
      text = `Review requested for revision ${version} of saved group ${group}`;
      break;
    case "savedGroup.revision.approved":
      text = `Revision ${version} of saved group ${group} approved by ${reviewerName}${commentSuffix}`;
      break;
    case "savedGroup.revision.changesRequested":
      text = `Changes requested on revision ${version} of saved group ${group} by ${reviewerName}${commentSuffix}`;
      break;
    case "savedGroup.revision.commented":
      text = `Comment on revision ${version} of saved group ${group} by ${reviewerName}${commentSuffix}`;
      break;
    case "savedGroup.revision.discarded":
      text = `Draft revision ${version} of saved group ${group} was discarded`;
      break;
    case "savedGroup.revision.rebased":
      text = `Draft revision ${version} of saved group ${group} was rebased`;
      break;
    case "savedGroup.revision.published":
      text = `Revision ${version} of saved group ${group} was published`;
      break;
    case "savedGroup.revision.reverted":
      text = `Saved group ${group} was reverted${data.revertedToVersion ? ` to revision v${data.revertedToVersion}` : ""}`;
      break;
    case "savedGroup.revision.reopened":
      text = `Draft revision ${version} of saved group ${group} was reopened`;
      break;
    case "savedGroup.revision.recalled":
      text = `The review request on revision ${version} of Saved Group ${group} was recalled`;
      break;
    case "savedGroup.revision.reviewRetracted":
      text = `A review verdict on revision ${version} of Saved Group ${group} was retracted`;
      break;
    case "savedGroup.revision.reviewersChanged":
      text = `Reviewers of revision ${version} of Saved Group ${group} changed by ${reviewerName}`;
      break;
    case "savedGroup.revision.commentEdited":
      text = `Comment on revision ${version} of Saved Group ${group} edited by ${reviewerName}${commentSuffix}`;
      break;
    case "savedGroup.revision.commentDeleted":
      text = `Comment on revision ${version} of Saved Group ${group} deleted by ${reviewerName}`;
      break;
    case "savedGroup.revision.publishScheduleChanged":
      text = `The scheduled publish for revision ${version} of Saved Group ${group} changed`;
      break;
    case "savedGroup.revision.publishFailed":
      text = `Scheduled publish of revision ${version} for saved group ${group} failed${formatPublishFailedSuffix(data)}`;
      break;
    default:
      text = `Saved group ${group} revision ${version}: ${eventType}`;
  }

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            text +
            getSavedGroupUrlFormatted(savedGroup?.id ?? "") +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

// endregion Event-specific messages -> Saved Group

// region Event-specific messages -> Constant

// The detail page is addressed by the constant's `key`, not its internal id.
export const getConstantUrlFormatted = (constantKey: string): string =>
  `\n• <${APP_ORIGIN}/constants/${constantKey}|View Constant>`;

const buildSlackMessageForConstantCreatedEvent = (
  constant: { id: string; name: string; key: string },
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);
  const text = `The Constant ${constant.name} has been created by ${eventUser}.`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The Constant *${constant.name}* has been created by ${eventUser}.` +
            getConstantUrlFormatted(constant.key) +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

const buildSlackMessageForConstantUpdatedEvent = (
  constant: { id: string; name: string; key: string },
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);

  let changeBlocks: KnownBlock[] = [];
  if (event?.data?.data && "changes" in event.data.data) {
    const formattedDiff = formatDiffForSlack(
      event.data.data.changes as DiffResult,
      {
        itemLabelFields: [
          "name",
          "value",
          "environmentValues",
          "description",
          "project",
          "archived",
        ],
      },
    );
    changeBlocks = formattedDiff.blocks;
  }

  const isUnknownUser = eventUser === "an unknown user";
  const text = `The Constant ${constant.name} has been updated ${isUnknownUser ? "automatically" : `by ${eventUser}`}`;

  if (changeBlocks.length === 0) {
    changeBlocks = [
      {
        type: "section",
        text: { type: "mrkdwn", text: "_Changes cannot be displayed here._" },
      },
    ];
  }

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The Constant *${constant.name}* has been updated ${isUnknownUser ? "automatically" : `by ${eventUser}`}.` +
            getConstantUrlFormatted(constant.key) +
            getEventUrlFormatted(event.id),
        },
      },
      ...changeBlocks,
    ],
  };
};

const buildSlackMessageForConstantDeletedEvent = (
  constant: { id: string; name: string },
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);
  const text = `The Constant ${constant.name} has been deleted by ${eventUser}.`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The Constant *${constant.name}* has been deleted by ${eventUser}.` +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

type ConstantRevisionSlackData = {
  version?: number;
  constant?: { id: string; name: string; key: string };
  baseConstant?: { id: string; name: string; key: string };
  change?: string;
  reviewComment?: string | null;
  revertedToVersion?: number;
  failureReason?: string;
  terminal?: boolean;
  attempts?: number;
};

const buildSlackMessageForConstantRevisionEvent = (
  eventType: string,
  data: ConstantRevisionSlackData,
  event: StoredEvent,
): SlackMessage => {
  const constant = data.constant ?? data.baseConstant;
  const name = `*${constant?.name ?? ""}*`;
  const version = `v${data.version ?? "?"}`;
  const reviewerName = eventUserLabel(event.data.user ?? null) || "someone";
  const commentSuffix = data.reviewComment ? ` — _${data.reviewComment}_` : "";

  let text: string;
  switch (eventType) {
    case "constant.revision.created":
      text = `Draft revision ${version} created for Constant ${name}`;
      break;
    case "constant.revision.updated":
      text = `Draft revision ${version} of Constant ${name} was updated${data.change ? ` (${data.change})` : ""}`;
      break;
    case "constant.revision.reviewRequested":
      text = `Review requested for revision ${version} of Constant ${name}`;
      break;
    case "constant.revision.approved":
      text = `Revision ${version} of Constant ${name} approved by ${reviewerName}${commentSuffix}`;
      break;
    case "constant.revision.changesRequested":
      text = `Changes requested on revision ${version} of Constant ${name} by ${reviewerName}${commentSuffix}`;
      break;
    case "constant.revision.commented":
      text = `Comment on revision ${version} of Constant ${name} by ${reviewerName}${commentSuffix}`;
      break;
    case "constant.revision.discarded":
      text = `Draft revision ${version} of Constant ${name} was discarded`;
      break;
    case "constant.revision.rebased":
      text = `Draft revision ${version} of Constant ${name} was rebased`;
      break;
    case "constant.revision.published":
      text = `Revision ${version} of Constant ${name} was published`;
      break;
    case "constant.revision.reverted":
      text = `Constant ${name} was reverted${data.revertedToVersion ? ` to revision v${data.revertedToVersion}` : ""}`;
      break;
    case "constant.revision.reopened":
      text = `Draft revision ${version} of Constant ${name} was reopened`;
      break;
    case "constant.revision.recalled":
      text = `The review request on revision ${version} of Constant ${name} was recalled`;
      break;
    case "constant.revision.reviewRetracted":
      text = `A review verdict on revision ${version} of Constant ${name} was retracted`;
      break;
    case "constant.revision.reviewersChanged":
      text = `Reviewers of revision ${version} of Constant ${name} changed by ${reviewerName}`;
      break;
    case "constant.revision.commentEdited":
      text = `Comment on revision ${version} of Constant ${name} edited by ${reviewerName}${commentSuffix}`;
      break;
    case "constant.revision.commentDeleted":
      text = `Comment on revision ${version} of Constant ${name} deleted by ${reviewerName}`;
      break;
    case "constant.revision.publishScheduleChanged":
      text = `The scheduled publish for revision ${version} of Constant ${name} changed`;
      break;
    case "constant.revision.publishFailed":
      text = `Scheduled publish of revision ${version} for Constant ${name} failed${formatPublishFailedSuffix(data)}`;
      break;
    default:
      text = `Constant ${name} revision ${version}: ${eventType}`;
  }

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            text +
            getConstantUrlFormatted(constant?.key ?? "") +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

// endregion Event-specific messages -> Constant

// region Event-specific messages -> Config

// The detail page is addressed by the config's `key`, not its internal id.
export const getConfigUrlFormatted = (configKey: string): string =>
  `\n• <${APP_ORIGIN}/configs/${configKey}|View Config>`;

const buildSlackMessageForConfigCreatedEvent = (
  config: { id: string; name: string; key: string },
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);
  const text = `The Config ${config.name} has been created by ${eventUser}.`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The Config *${config.name}* has been created by ${eventUser}.` +
            getConfigUrlFormatted(config.key) +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

const buildSlackMessageForConfigUpdatedEvent = (
  config: { id: string; name: string; key: string },
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);

  let changeBlocks: KnownBlock[] = [];
  if (event?.data?.data && "changes" in event.data.data) {
    const formattedDiff = formatDiffForSlack(
      event.data.data.changes as DiffResult,
      {
        itemLabelFields: [
          "name",
          "value",
          "description",
          "project",
          "schema",
          "archived",
        ],
      },
    );
    changeBlocks = formattedDiff.blocks;
  }

  const isUnknownUser = eventUser === "an unknown user";
  const text = `The Config ${config.name} has been updated ${isUnknownUser ? "automatically" : `by ${eventUser}`}`;

  if (changeBlocks.length === 0) {
    changeBlocks = [
      {
        type: "section",
        text: { type: "mrkdwn", text: "_Changes cannot be displayed here._" },
      },
    ];
  }

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The Config *${config.name}* has been updated ${isUnknownUser ? "automatically" : `by ${eventUser}`}.` +
            getConfigUrlFormatted(config.key) +
            getEventUrlFormatted(event.id),
        },
      },
      ...changeBlocks,
    ],
  };
};

// No event user: the expiration sweep is a system actor, not a person.
const buildSlackMessageForApiKeyExpirationEvent = (
  event: "apiKey.expiring" | "apiKey.expired",
  apiKey: {
    id: string;
    description?: string;
    expiresAt: string;
  },
): SlackMessage => {
  const kind = "secret API key";
  const name = apiKey.description || apiKey.id;
  // An expired key can't be rotated, only replaced.
  const keysUrl = `${APP_ORIGIN}/settings/keys`;
  const text =
    event === "apiKey.expired"
      ? `The ${kind} ${name} expired on ${apiKey.expiresAt}.`
      : `The ${kind} ${name} expires on ${apiKey.expiresAt}. Rotate it at ${keysUrl}.`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            event === "apiKey.expired"
              ? `The ${kind} *${name}* expired on ${apiKey.expiresAt}.`
              : `The ${kind} *${name}* expires on ${apiKey.expiresAt}.\n• <${keysUrl}|Rotate API key>`,
        },
      },
    ],
  };
};

const buildSlackMessageForConfigDeletedEvent = (
  config: { id: string; name: string },
  event: StoredEvent,
): SlackMessage => {
  const eventUser = getEventUserFormatted(event.data.user);
  const text = `The Config ${config.name} has been deleted by ${eventUser}.`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `The Config *${config.name}* has been deleted by ${eventUser}.` +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

type ConfigRevisionSlackData = {
  version?: number;
  config?: { id: string; name: string; key: string };
  baseConfig?: { id: string; name: string; key: string };
  change?: string;
  reviewComment?: string | null;
  revertedToVersion?: number;
  failureReason?: string;
  terminal?: boolean;
  attempts?: number;
};

const buildSlackMessageForConfigRevisionEvent = (
  eventType: string,
  data: ConfigRevisionSlackData,
  event: StoredEvent,
): SlackMessage => {
  const config = data.config ?? data.baseConfig;
  const name = `*${config?.name ?? ""}*`;
  const version = `v${data.version ?? "?"}`;
  const reviewerName = eventUserLabel(event.data.user ?? null) || "someone";
  const commentSuffix = data.reviewComment ? ` — _${data.reviewComment}_` : "";

  let text: string;
  switch (eventType) {
    case "config.revision.created":
      text = `Draft revision ${version} created for Config ${name}`;
      break;
    case "config.revision.updated":
      text = `Draft revision ${version} of Config ${name} was updated${data.change ? ` (${data.change})` : ""}`;
      break;
    case "config.revision.reviewRequested":
      text = `Review requested for revision ${version} of Config ${name}`;
      break;
    case "config.revision.approved":
      text = `Revision ${version} of Config ${name} approved by ${reviewerName}${commentSuffix}`;
      break;
    case "config.revision.changesRequested":
      text = `Changes requested on revision ${version} of Config ${name} by ${reviewerName}${commentSuffix}`;
      break;
    case "config.revision.commented":
      text = `Comment on revision ${version} of Config ${name} by ${reviewerName}${commentSuffix}`;
      break;
    case "config.revision.discarded":
      text = `Draft revision ${version} of Config ${name} was discarded`;
      break;
    case "config.revision.rebased":
      text = `Draft revision ${version} of Config ${name} was rebased`;
      break;
    case "config.revision.published":
      text = `Revision ${version} of Config ${name} was published`;
      break;
    case "config.revision.reverted":
      text = `Config ${name} was reverted${data.revertedToVersion ? ` to revision v${data.revertedToVersion}` : ""}`;
      break;
    case "config.revision.reopened":
      text = `Draft revision ${version} of Config ${name} was reopened`;
      break;
    case "config.revision.recalled":
      text = `The review request on revision ${version} of Config ${name} was recalled`;
      break;
    case "config.revision.reviewRetracted":
      text = `A review verdict on revision ${version} of Config ${name} was retracted`;
      break;
    case "config.revision.reviewersChanged":
      text = `Reviewers of revision ${version} of Config ${name} changed by ${reviewerName}`;
      break;
    case "config.revision.commentEdited":
      text = `Comment on revision ${version} of Config ${name} edited by ${reviewerName}${commentSuffix}`;
      break;
    case "config.revision.commentDeleted":
      text = `Comment on revision ${version} of Config ${name} deleted by ${reviewerName}`;
      break;
    case "config.revision.publishScheduleChanged":
      text = `The scheduled publish for revision ${version} of Config ${name} changed`;
      break;
    case "config.revision.publishFailed":
      text = `Scheduled publish of revision ${version} for Config ${name} failed${formatPublishFailedSuffix(data)}`;
      break;
    default:
      text = `Config ${name} revision ${version}: ${eventType}`;
  }

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            text +
            getConfigUrlFormatted(config?.key ?? "") +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

// endregion Event-specific messages -> Config

// region Event-specific messages -> SDK Connection

const getSdkConnectionUrlFormatted = (sdkConnectionId: string): string =>
  `\n• <${APP_ORIGIN}/sdks/${sdkConnectionId}|View SDK Connection>`;

type SdkConnectionRevisionSlackData = {
  version?: number;
  sdkConnection?: { id: string; name: string };
  baseSdkConnection?: { id: string; name: string };
  change?: string;
  reviewComment?: string | null;
  revertedToVersion?: number;
  failureReason?: string;
  terminal?: boolean;
  attempts?: number;
};

const buildSlackMessageForSdkConnectionRevisionEvent = (
  eventType: string,
  data: SdkConnectionRevisionSlackData,
  event: StoredEvent,
): SlackMessage => {
  const sdkConnection = data.sdkConnection ?? data.baseSdkConnection;
  const name = `*${sdkConnection?.name ?? ""}*`;
  const version = `v${data.version ?? "?"}`;
  const reviewerName = eventUserLabel(event.data.user ?? null) || "someone";
  const commentSuffix = data.reviewComment ? ` — _${data.reviewComment}_` : "";

  let text: string;
  switch (eventType) {
    case "sdkConnection.revision.created":
      text = `Draft revision ${version} created for SDK Connection ${name}`;
      break;
    case "sdkConnection.revision.updated":
      text = `Draft revision ${version} of SDK Connection ${name} was updated${data.change ? ` (${data.change})` : ""}`;
      break;
    case "sdkConnection.revision.reviewRequested":
      text = `Review requested for revision ${version} of SDK Connection ${name}`;
      break;
    case "sdkConnection.revision.approved":
      text = `Revision ${version} of SDK Connection ${name} approved by ${reviewerName}${commentSuffix}`;
      break;
    case "sdkConnection.revision.changesRequested":
      text = `Changes requested on revision ${version} of SDK Connection ${name} by ${reviewerName}${commentSuffix}`;
      break;
    case "sdkConnection.revision.commented":
      text = `Comment on revision ${version} of SDK Connection ${name} by ${reviewerName}${commentSuffix}`;
      break;
    case "sdkConnection.revision.discarded":
      text = `Draft revision ${version} of SDK Connection ${name} was discarded`;
      break;
    case "sdkConnection.revision.rebased":
      text = `Draft revision ${version} of SDK Connection ${name} was rebased`;
      break;
    case "sdkConnection.revision.published":
      text = `Revision ${version} of SDK Connection ${name} was published`;
      break;
    case "sdkConnection.revision.reverted":
      text = `SDK Connection ${name} was reverted${data.revertedToVersion ? ` to revision v${data.revertedToVersion}` : ""}`;
      break;
    case "sdkConnection.revision.reopened":
      text = `Draft revision ${version} of SDK Connection ${name} was reopened`;
      break;
    case "sdkConnection.revision.recalled":
      text = `The review request on revision ${version} of SDK Connection ${name} was recalled`;
      break;
    case "sdkConnection.revision.reviewRetracted":
      text = `A review verdict on revision ${version} of SDK Connection ${name} was retracted`;
      break;
    case "sdkConnection.revision.publishScheduleChanged":
      text = `The scheduled publish for revision ${version} of SDK Connection ${name} changed`;
      break;
    case "sdkConnection.revision.publishFailed":
      text = `Scheduled publish of revision ${version} for SDK Connection ${name} failed${formatPublishFailedSuffix(data)}`;
      break;
    default:
      text = `SDK Connection ${name} revision ${version}: ${eventType}`;
  }

  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            text +
            getSdkConnectionUrlFormatted(sdkConnection?.id ?? "") +
            getEventUrlFormatted(event.id),
        },
      },
    ],
  };
};

// endregion Event-specific messages -> SDK Connection

// region Event-specific messages -> Experiment

// "Created by Jane (jane@x.com)" or "Created automatically" for system changes.
const actorField = (verb: string, event: StoredEvent): AlertField => {
  const eventUser = getEventUserFormatted(event.data.user);
  return eventUser === "an unknown user"
    ? { label: verb, value: "Automatically" }
    : { label: `${verb} by`, value: escapeInlineMarkdown(eventUser) };
};

const buildSlackMessageForExperimentCreatedEvent = (
  experiment: ExperimentIdentity,
  event: StoredEvent,
): SlackMessage =>
  buildExperimentAlertMessage({
    experiment,
    label: EXPERIMENT_EVENT_LABELS.created,
    fields: [actorField("Created", event)],
  });

const buildSlackMessageForExperimentUpdatedEvent = (
  experiment: ExperimentIdentity,
  event: StoredEvent,
): SlackMessage => {
  let changeBlocks: KnownBlock[] = [];

  // Check if we have changes (diff) to format
  if (event?.data?.data && "changes" in event.data.data) {
    const metricClassifier = (item: unknown) => {
      if (typeof item === "object" && item !== null && "metricId" in item) {
        const metricId = (item as Record<string, unknown>).metricId;
        if (typeof metricId === "string") {
          if (metricId.startsWith("mg_")) {
            return "metric group";
          } else if (metricId.startsWith("met_")) {
            return "metric";
          }
        }
      }
      return null;
    };
    const formattedDiff = formatDiffForSlack(
      event.data.data.changes as DiffResult,
      {
        itemLabelFields: [
          "name",
          "description",
          "status",
          "hypothesis",
          "metrics",
        ],
        arrayIdFields: {
          variations: "variationId",
          phases: "__index",
        },
        arrayIgnoredFields: {
          variations: ["screenshots", "dom", "css", "js"],
          phases: ["dateStarted", "dateEnded"],
        },
        countArrayFields: ["*"],
        arrayItemNames: {
          goals: "metric",
          secondaryMetrics: "metric",
          guardrails: "metric",
        },
        arrayItemClassifiers: {
          goals: metricClassifier,
          secondaryMetrics: metricClassifier,
          guardrails: metricClassifier,
        },
        arrayZeroBasedIndex: {
          variations: true,
        },
        fieldFormatters: {
          trafficSplit: (val: unknown) => {
            if (Array.isArray(val)) {
              const weights = val.map((item: unknown) => {
                if (
                  typeof item === "object" &&
                  item !== null &&
                  "weight" in item
                ) {
                  return (item as Record<string, unknown>).weight;
                }
                return item;
              });
              return `\`[${weights.join(", ")}]\``;
            }
            return `\`${JSON.stringify(val)}\``;
          },
          resultSummary: (val: unknown) => {
            if (typeof val === "object" && val !== null) {
              const obj = val as Record<string, unknown>;
              const lines: string[] = [];

              // Get current experiment data to look up variation index
              const eventData = event?.data?.data as Record<string, unknown>;
              const currentExperiment = eventData?.object as Record<
                string,
                unknown
              >;
              const variations =
                (currentExperiment?.variations as unknown[]) || [];

              if (obj.status) {
                lines.push(`- status: \`"${obj.status}"\``);
              }

              // Skip winner if empty
              if (obj.winner && obj.winner !== "") {
                // Look up variation index from variations array
                const variationIndex = variations.findIndex(
                  (v: unknown) =>
                    typeof v === "object" &&
                    v !== null &&
                    (v as Record<string, unknown>).variationId === obj.winner,
                );
                const displayIndex =
                  variationIndex >= 0 ? variationIndex : obj.winner;
                lines.push(`- winner: \`${displayIndex}\``);
              }

              // Skip conclusions if empty
              if (obj.conclusions && obj.conclusions !== "") {
                lines.push(`- conclusions: "${obj.conclusions}"`);
              }

              if (obj.releasedVariationId) {
                // Look up variation index from variations array
                const variationIndex = variations.findIndex(
                  (v: unknown) =>
                    typeof v === "object" &&
                    v !== null &&
                    (v as Record<string, unknown>).variationId ===
                      obj.releasedVariationId,
                );
                const displayIndex =
                  variationIndex >= 0
                    ? variationIndex
                    : obj.releasedVariationId;
                lines.push(`- releasedVariationId: \`${displayIndex}\``);
              }

              if (obj.excludeFromPayload !== undefined) {
                lines.push(
                  `- excludeFromPayload: \`${obj.excludeFromPayload}\``,
                );
              }

              return "\n" + lines.join("\n");
            }
            return `\`${JSON.stringify(val)}\``;
          },
          // Individual resultSummary property formatters (for hierarchical modifications)
          status: (val: unknown) => `\`"${val}"\``,
          conclusions: (val: unknown) => `\`"${val}"\``,
          winner: (val: unknown) => {
            if (typeof val === "string" && val !== "") {
              // Get current experiment data to look up variation index
              const eventData = event?.data?.data as Record<string, unknown>;
              const currentExperiment = eventData?.object as Record<
                string,
                unknown
              >;
              const variations =
                (currentExperiment?.variations as unknown[]) || [];
              const variationIndex = variations.findIndex(
                (v: unknown) =>
                  typeof v === "object" &&
                  v !== null &&
                  (v as Record<string, unknown>).variationId === val,
              );
              return variationIndex >= 0 ? `\`${variationIndex}\`` : "none";
            }
            return "none";
          },
          releasedVariationId: (val: unknown) => {
            if (typeof val === "string" && val !== "") {
              // Get current experiment data to look up variation index
              const eventData = event?.data?.data as Record<string, unknown>;
              const currentExperiment = eventData?.object as Record<
                string,
                unknown
              >;
              const variations =
                (currentExperiment?.variations as unknown[]) || [];
              const variationIndex = variations.findIndex(
                (v: unknown) =>
                  typeof v === "object" &&
                  v !== null &&
                  (v as Record<string, unknown>).variationId === val,
              );
              return variationIndex >= 0 ? `\`${variationIndex}\`` : "none";
            }
            return "none";
          },
          excludeFromPayload: (val: unknown) => `\`${val}\``,
        },
      },
    );
    changeBlocks = formattedDiff.blocks;
  }

  // If no change blocks, show a fallback message
  if (changeBlocks.length === 0) {
    changeBlocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "_Changes cannot be displayed here._",
        },
      },
    ];
  }

  return buildExperimentAlertMessage({
    experiment,
    label: EXPERIMENT_EVENT_LABELS.updated,
    fields: [actorField("Updated", event)],
    blocks: changeBlocks,
  });
};

const buildSlackMessageForWebhookTestEvent = (
  webhookId: string,
): SlackMessage => ({
  text: `This is a test event for webhook ${webhookId}`,
  blocks: [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `This is a *test event* for ${webhookId}`,
      },
    },
  ],
});

const buildSlackMessageForExperimentDeletedEvent = (
  experiment: ExperimentIdentity,
  event: StoredEvent,
): SlackMessage =>
  buildExperimentAlertMessage({
    experiment,
    label: EXPERIMENT_EVENT_LABELS.deleted,
    fields: [actorField("Deleted", event)],
  });

const buildSlackMessageForExperimentInfoSignificanceEvent = ({
  metricName,
  experimentName,
  experimentId,
  ownerEmail,
  variationName,
  statsEngine,
  criticalValue,
  winning,
}: ExperimentInfoSignificancePayload): SlackMessage => {
  const percentFormatter = (v: number) => {
    if (v > 0.99) {
      return ">99%";
    }
    if (v < 0.01) {
      return "<1%";
    }
    return formatNumber("#0.%", v * 100);
  };

  const variation = `*${escapeInlineMarkdown(variationName)}*`;
  const detail =
    statsEngine === "frequentist"
      ? `${variation} is ${
          winning ? "beating" : "losing to"
        } the baseline and has reached statistical significance (p-value = ${criticalValue.toFixed(
          3,
        )}).`
      : `${variation} has ${
          winning ? "reached a" : "dropped to a"
        } ${percentFormatter(criticalValue)} chance to beat the baseline.`;

  return buildExperimentAlertMessage({
    experiment: { id: experimentId, name: experimentName, ownerEmail },
    label: EXPERIMENT_EVENT_LABELS.significance,
    // Labels are plain text (escaped for Slack, not parsed as markdown).
    fields: [{ label: metricName, value: detail }],
  });
};

const buildSlackMessageForExperimentScheduledStatusUpdateEvent = (
  data: ExperimentInfoScheduledStatusUpdatePayload,
): SlackMessage => {
  const shippedName = data.shippedVariationName ?? data.shippedVariationId;
  const recommended =
    data.recommendedVariationName ?? data.recommendedVariationId;

  let detail: string;
  switch (data.action) {
    case "started":
      detail = "Started automatically at its scheduled start date.";
      break;
    case "stopped":
      if (data.shipped && shippedName) {
        const shipped = variationMarkdown(shippedName);
        detail = data.forced
          ? `Reached its scheduled end date with no clear winner; the pre-selected variation ${shipped} was shipped.`
          : `Reached its scheduled end date and the winning variation ${shipped} was automatically shipped.`;
      } else {
        detail =
          "Stopped automatically at its scheduled end date. No variation was shipped.";
      }
      break;
    case "kept-running":
      detail = recommended
        ? `Reached its scheduled end date and was kept running. Recommended variation to ship: ${variationMarkdown(recommended)}.`
        : "Reached its scheduled end date and was kept running. There is no clear winner yet.";
      break;
    default: {
      const exhaustiveCheck: never = data.action;
      return exhaustiveCheck;
    }
  }

  return buildExperimentAlertMessage({
    experiment: {
      id: data.experimentId,
      name: data.experimentName,
      ownerEmail: data.ownerEmail,
    },
    label: SCHEDULED_STATUS_UPDATE_LABELS[data.action],
    fields: [{ label: "Scheduled update", value: detail }],
  });
};

const buildSlackMessageForExperimentWarningEvent = (
  data: ExperimentWarningNotificationPayload,
): SlackMessage => {
  let invalidData: never;
  let fields: AlertField[];

  switch (data.type) {
    case "auto-update":
      fields = [
        {
          label: "Details",
          value: data.success
            ? "Automatic updates were turned off after a failed refresh."
            : "Automatic updates could not be turned off after a failed refresh and remain on.",
        },
      ];
      break;

    case "multiple-exposures": {
      const numberFormatter = (v: number) => formatNumber("#,##0.", v);
      const percentFormatter = (v: number) => formatNumber("#0.%", v * 100);
      fields = [
        {
          label: "Details",
          value: `${numberFormatter(data.usersCount)} users (${percentFormatter(
            data.percent,
          )}) saw multiple variations and were automatically removed from results.`,
        },
      ];
      break;
    }

    case "srm":
      fields = getSrmFields(data);
      break;

    case "no-data":
      fields = [
        {
          label: "Details",
          value:
            "The most recent update ran successfully but returned no results. Make sure your experiment is tracking properly.",
        },
      ];
      break;

    case "underpowered":
      fields = [
        {
          label: "Details",
          value:
            "Statistical power is below the configured threshold. Consider increasing traffic, using a more sensitive metric, or accepting a larger minimum detectable effect.",
        },
      ];
      break;

    case "scheduled-status-update-failed": {
      const action =
        data.scheduledStatusUpdateType === "start" ? "start" : "stop";
      const tail = data.willRetry
        ? `Will retry (attempt ${data.attempts} of ${data.maxAttempts}).`
        : `Giving up after ${data.attempts} attempts; the schedule has been cleared and the experiment will not ${action} automatically.`;
      fields = [
        {
          label: `Scheduled ${action}`,
          value: `${escapeInlineMarkdown(data.reason)}. ${tail}`,
        },
      ];
      break;
    }

    case "start-on-publish-skipped":
      fields = [
        {
          label: "Details",
          value: `Feature Flag ${escapeInlineMarkdown(data.featureId)} revision ${data.revisionVersion} published without starting this experiment: ${escapeInlineMarkdown(data.reason)}`,
        },
      ];
      break;

    case "update-failed": {
      const cause = {
        query: "database queries failed",
        analysis: "analysis failed",
        "no-queries": "no queries were generated",
        unknown: "an unexpected error occurred",
      }[data.cause];
      fields = [
        {
          label: "Details",
          value: `Results failed to update because ${cause}.`,
        },
      ];
      break;
    }

    default:
      invalidData = data;
      throw `Invalid data: ${invalidData}`;
  }

  // The SRM payload records the run so far; other warnings carry no counts.
  const units = data.type === "srm" ? getSrmTotalUnits(data) : undefined;
  const durationDays = data.type === "srm" ? data.durationDays : undefined;
  return buildExperimentAlertMessage({
    experiment: {
      id: data.experimentId,
      name: data.experimentName,
      ownerEmail: data.ownerEmail,
    },
    label: EXPERIMENT_WARNING_LABELS[data.type],
    fields,
    ...(durationDays !== undefined ? { durationDays } : {}),
    ...(units !== undefined ? { units } : {}),
  });
};

const buildSlackMessageForExperimentDecisionEvent = (
  data: ExperimentDecisionNotificationPayload,
  decision: ExperimentDecision,
): SlackMessage =>
  buildExperimentAlertMessage({
    experiment: {
      id: data.experimentId,
      name: data.experimentName,
      ownerEmail: data.ownerEmail,
    },
    label: EXPERIMENT_DECISION_LABELS[decision],
    fields: data.decisionDescription
      ? [
          {
            label: "Recommendation",
            value: escapeInlineMarkdown(data.decisionDescription),
          },
        ]
      : [],
  });

// endregion Event-specific messages -> Experiment

// endregion Event-specific messages

export type SlackMessage = {
  text: string;
  blocks: KnownBlock[];
};

// Some senders post an attachments-based payload (e.g. a colored sentiment bar)
// rather than top-level blocks; the webhook transport is identical either way.
export type SlackWebhookMessage =
  | SlackMessage
  | { attachments: MessageAttachment[] };

/**
 * Sends a Slack message.
 * @param slackMessage
 * @param webHookEndpoint
 * @throws Error If the request fails
 */
export const sendSlackMessage = async (
  slackMessage: SlackWebhookMessage,
  webHookEndpoint: string,
): Promise<boolean> => {
  try {
    const { stringBody, responseWithoutBody } = await cancellableFetch(
      webHookEndpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(slackMessage),
      },
      {
        maxTimeMs: 15000,
        maxContentSize: 500,
      },
    );

    if (!responseWithoutBody.ok) {
      logger.error(
        {
          text: stringBody,
        },
        "Failed to send Slack integration message",
      );
    }

    return responseWithoutBody.ok;
  } catch (e) {
    logger.error(e);
    return false;
  }
};

// endregion Slack API

// beginregion Slack diff formatter

export interface FormatOptions {
  itemLabelFields?: string[];
  includeRawJson?: boolean;
  maxJsonLength?: number;
  excludedFields?: string[];
  arrayIdFields?: Record<string, string>;
  arrayIgnoredFields?: Record<string, string[]>;
  countArrayFields?: string[];
  arrayItemNames?: Record<string, string>;
  arrayItemClassifiers?: Record<string, (item: unknown) => string | null>;
  arrayZeroBasedIndex?: Record<string, boolean>;
  fieldFormatters?: Record<string, (value: unknown) => string>;
}

const isSimpleModification = (
  mod: ModificationItem,
): mod is SimpleModification => {
  return "oldValue" in mod && "newValue" in mod;
};

const isHierarchicalModification = (
  mod: ModificationItem,
): mod is HierarchicalModification => {
  return "values" in mod;
};

export function formatDiffForSlack(
  diff: DiffResult,
  options?: FormatOptions,
): SlackMessage {
  const blocks: SlackMessage["blocks"] = [];

  const opts: Required<FormatOptions> = {
    itemLabelFields: [],
    excludedFields: ["dateUpdated", "date", "__v", "_id"],
    includeRawJson: false,
    maxJsonLength: 600,
    ...(options || {}),
  } as Required<FormatOptions>;

  const excludedFields = opts.excludedFields;

  const toOneBased = (n: number | undefined): number | undefined =>
    typeof n === "number" ? n + 1 : undefined;

  const truncate = (text: string, max: number): string =>
    text.length > max ? `${text.slice(0, max - 1)}…` : text;

  const tryGet = (obj: unknown, field: string): unknown =>
    obj && typeof obj === "object" && field in (obj as Record<string, unknown>)
      ? (obj as Record<string, unknown>)[field]
      : undefined;

  const isEmpty = (value: unknown): boolean => {
    if (value === null || value === undefined) return true;
    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed === "" || trimmed === "{}" || trimmed === "[]";
    }
    if (Array.isArray(value)) return value.length === 0;
    if (typeof value === "object") return Object.keys(value).length === 0;
    return false;
  };

  const formatPrimitiveArrayChanges = (
    key: string,
    oldItems: unknown[],
    newItems: unknown[],
    indent: string = "",
    prefix: string = "•",
  ): string[] => {
    const changes: string[] = [];

    // Check for added items
    newItems.forEach((newItem, _index) => {
      if (!oldItems.includes(newItem)) {
        changes.push(
          `${indent}${prefix} Added ${key.slice(0, -1)}: \`${newItem}\``,
        );
      }
    });

    // Check for removed items
    oldItems.forEach((oldItem, _index) => {
      if (!newItems.includes(oldItem)) {
        changes.push(
          `${indent}${prefix} Removed ${key.slice(0, -1)}: \`${oldItem}\``,
        );
      }
    });

    return changes;
  };

  const formatCountArrayChange = (
    key: string,
    oldItems: unknown[],
    newItems: unknown[],
    itemName: string = "item",
  ): string => {
    const oldCount = oldItems.length;
    const newCount = newItems.length;

    // Check if we have a classifier for this field
    const classifier = opts.arrayItemClassifiers?.[key];
    if (classifier) {
      const oldClassified: Record<string, number> = {};
      oldItems.forEach((item) => {
        const classification = classifier(item);
        if (classification) {
          oldClassified[classification] =
            (oldClassified[classification] || 0) + 1;
        }
      });

      const newClassified: Record<string, number> = {};
      newItems.forEach((item) => {
        const classification = classifier(item);
        if (classification) {
          newClassified[classification] =
            (newClassified[classification] || 0) + 1;
        }
      });

      const allTypes = new Set([
        ...Object.keys(oldClassified),
        ...Object.keys(newClassified),
      ]);
      const changes: string[] = [];

      for (const type of allTypes) {
        const oldTypeCount = oldClassified[type] || 0;
        const newTypeCount = newClassified[type] || 0;

        if (oldTypeCount !== newTypeCount) {
          const diff = newTypeCount - oldTypeCount;
          const action = diff > 0 ? "added" : "removed";
          const absDiff = Math.abs(diff);
          changes.push(
            `${action} ${absDiff} ${type}${absDiff === 1 ? "" : "s"} (${oldTypeCount} → ${newTypeCount})`,
          );
        }
      }

      if (changes.length === 0) {
        changes.push(
          `modified ${oldCount} ${itemName}${oldCount === 1 ? "" : "s"} (${oldCount} → ${newCount})`,
        );
      }
      return changes.join(", ");
    }

    if (oldCount === 0 && newCount > 0) {
      return `added ${newCount} ${itemName}${newCount === 1 ? "" : "s"} (0 → ${newCount})`;
    } else if (oldCount > 0 && newCount === 0) {
      return `removed ${oldCount} ${itemName}${oldCount === 1 ? "" : "s"} (${oldCount} → 0)`;
    } else if (oldCount !== newCount) {
      const diff = newCount - oldCount;
      const action = diff > 0 ? "added" : "removed";
      const absDiff = Math.abs(diff);
      return `${action} ${absDiff} ${itemName}${absDiff === 1 ? "" : "s"} (${oldCount} → ${newCount})`;
    } else {
      return `modified ${oldCount} ${itemName}${oldCount === 1 ? "" : "s"} (${oldCount} → ${newCount})`;
    }
  };

  const formatArrayChanges = (
    key: string,
    oldItems: Record<string, unknown>[],
    newItems: Record<string, unknown>[],
    idField: string,
    indent: string = "",
    prefix: string = "•",
    ignoredFields: string[] = [],
  ): string[] => {
    const oldMap = new Map(
      oldItems.map((item, index) => [item[idField] || index, item]),
    );
    const newMap = new Map(
      newItems.map((item, index) => [item[idField] || index, item]),
    );

    const changes: string[] = [];

    // Check for added items
    newItems.forEach((newItem, index) => {
      const id = newItem[idField] || index;
      if (!oldMap.has(id)) {
        const name =
          newItem.name || newItem.key || newItem.title || `Item ${index + 1}`;
        const displayIndex = opts.arrayZeroBasedIndex?.[key]
          ? index
          : index + 1;
        changes.push(
          `${indent}${prefix} Added ${key.slice(0, -1)}: #${displayIndex} ${name}`,
        );
      }
    });

    // Check for removed items
    oldItems.forEach((oldItem, index) => {
      const id = oldItem[idField] || index;
      if (!newMap.has(id)) {
        const name =
          oldItem.name || oldItem.key || oldItem.title || `Item ${index + 1}`;
        const displayIndex = opts.arrayZeroBasedIndex?.[key]
          ? index
          : index + 1;
        changes.push(
          `${indent}${prefix} Removed ${key.slice(0, -1)}: #${displayIndex} ${name}`,
        );
      }
    });

    // Check for modified items
    newItems.forEach((newItem, index) => {
      const id = newItem[idField] || index;
      const oldItem = oldMap.get(id);
      if (oldItem) {
        const fieldChanges: string[] = [];
        Object.keys(newItem).forEach((field) => {
          if (ignoredFields.includes(field)) return;
          const oldVal = oldItem[field];
          const newVal = newItem[field];
          if (!isEqual(oldVal, newVal)) {
            const formatFieldValue = (val: unknown): string => {
              // Check if there's a custom formatter for this field
              if (opts.fieldFormatters?.[field]) {
                return opts.fieldFormatters[field](val);
              }

              if (val === null || val === undefined) return "`null`";
              if (
                typeof val === "string" ||
                typeof val === "number" ||
                typeof val === "boolean"
              ) {
                return `\`${val}\``;
              }
              if (Array.isArray(val) || typeof val === "object") {
                const json = JSON.stringify(val);
                return `\`${truncate(json, opts.maxJsonLength)}\``;
              }
              return `\`${val}\``;
            };
            fieldChanges.push(
              `${field}: ${formatFieldValue(oldVal)} → ${formatFieldValue(newVal)}`,
            );
          }
        });
        if (fieldChanges.length > 0) {
          const name =
            newItem.name || newItem.key || newItem.title || `Item ${index + 1}`;
          const displayIndex = opts.arrayZeroBasedIndex?.[key]
            ? index
            : index + 1;
          changes.push(
            `${indent}${prefix} Modified ${key.slice(0, -1)} #${displayIndex} ${name}:\n${indent}  ${fieldChanges.join(`\n${indent}  `)}`,
          );
        }
      }
    });

    return changes;
  };

  const getItemLabel = (
    obj: unknown,
    position?: number,
    maxLength?: number,
    fieldName?: string,
  ): string => {
    const effectiveMaxLength = maxLength || Math.min(opts.maxJsonLength, 120);

    // Check if there's a custom formatter for this field
    if (fieldName && opts.fieldFormatters?.[fieldName]) {
      const formatted = opts.fieldFormatters[fieldName](obj);
      return position !== undefined ? `#${position} (${formatted})` : formatted;
    }

    // Handle arrays specially
    if (Array.isArray(obj)) {
      if (obj.length === 0) {
        return position !== undefined
          ? `#${position} (empty array)`
          : "empty array";
      }

      // Check if it's an array of primitives
      const isPrimitiveArray =
        typeof obj[0] === "string" ||
        typeof obj[0] === "number" ||
        typeof obj[0] === "boolean";

      if (isPrimitiveArray) {
        const json = JSON.stringify(obj);
        const truncated = `\`${truncate(json, effectiveMaxLength)}\``;
        return position !== undefined
          ? `#${position} (${truncated})`
          : truncated;
      } else {
        // Array of objects - check if it should show count
        const shouldShowCount =
          opts.countArrayFields?.includes("*") ||
          (fieldName && opts.countArrayFields?.includes(fieldName));

        if (shouldShowCount && fieldName) {
          const count = obj.length;
          const itemName =
            opts.arrayItemNames?.[fieldName] || fieldName.slice(0, -1); // Remove 's' from plural
          const result = `${count} ${itemName}${count === 1 ? "" : "s"}`;
          return position !== undefined ? `#${position} (${result})` : result;
        } else {
          // Regular array of objects - show count and first few items
          const preview = obj.slice(0, 2).map((item, _index) => {
            if (typeof item === "object" && item !== null) {
              const keys = Object.keys(item as Record<string, unknown>);
              return `{${keys.join(", ")}}`;
            }
            return String(item);
          });
          const previewStr =
            preview.length > 0 ? preview.join(", ") : "objects";
          const count = obj.length;
          const result = `[${count} items: ${previewStr}${count > 2 ? "..." : ""}]`;
          return position !== undefined ? `#${position} (${result})` : result;
        }
      }
    }

    // If we have multiple fields configured, prefer JSON summary using only specified fields
    if (opts.itemLabelFields.length > 1 && obj && typeof obj === "object") {
      try {
        // Only pick the fields specified in itemLabelFields
        const picked = pick(
          obj as Record<string, unknown>,
          opts.itemLabelFields,
        );
        // Filter out empty fields
        const filtered = Object.fromEntries(
          Object.entries(picked).filter(([_, value]) => !isEmpty(value)),
        );
        const json = JSON.stringify(filtered);
        const truncated = `\`${truncate(json, effectiveMaxLength)}\``;
        return position !== undefined
          ? `#${position} (${truncated})`
          : truncated;
      } catch {
        // Fall through to single field logic
      }
    }

    // Single field or fallback logic
    for (const f of opts.itemLabelFields) {
      const v = tryGet(obj, f);
      if (
        typeof v === "string" ||
        typeof v === "number" ||
        typeof v === "boolean"
      ) {
        const sv = String(v).trim();
        if (sv) {
          const result = sv;
          return position !== undefined ? `#${position} (${result})` : result;
        }
      }
    }

    // Final fallback - use all fields if no itemLabelFields match
    try {
      if (obj && typeof obj === "object") {
        const filtered = Object.fromEntries(
          Object.entries(obj as Record<string, unknown>).filter(
            ([key, value]) =>
              !isEmpty(value) &&
              !excludedFields.includes(key) &&
              key !== "__index",
          ),
        );
        const json = JSON.stringify(filtered);
        const truncated = `\`${truncate(json, effectiveMaxLength)}\``;
        return position !== undefined
          ? `#${position} (${truncated})`
          : truncated;
      }
      const json = JSON.stringify(obj);
      const truncated = `\`${truncate(json, effectiveMaxLength)}\``;
      return position !== undefined ? `#${position} (${truncated})` : truncated;
    } catch {
      return position !== undefined ? `#${position} (item)` : "item";
    }
  };

  // Added properties
  if (Object.keys(diff.added || []).length > 0) {
    const cleanedAdded = omit(diff.added, excludedFields);
    if (Object.keys(cleanedAdded).length > 0) {
      const propertyLines: string[] = [];

      Object.entries(cleanedAdded).forEach(([key, value]) => {
        // Check if there's a custom field formatter for this key
        if (opts.fieldFormatters?.[key]) {
          const formatted = opts.fieldFormatters[key](value);
          propertyLines.push(`${key}:${formatted}`);
        } else {
          // Default formatting
          propertyLines.push(`${key}: ${getItemLabel(value)}`);
        }
      });

      blocks.push({
        type: "section",
        text: {
          type: "mrkdwn",
          text: `⊳ *added properties*\n${propertyLines.join("\n")}`,
        },
      });
    }
  }

  // Removed properties
  if (Object.keys(diff.removed || []).length > 0) {
    const cleanedRemoved = omit(diff.removed, excludedFields);
    if (Object.keys(cleanedRemoved).length > 0) {
      blocks.push({
        type: "section",
        text: {
          type: "mrkdwn",
          text: `⊳ *removed properties*\n\`\`\`\n${truncate(JSON.stringify(cleanedRemoved, null, 2), opts.maxJsonLength)}\n\`\`\``,
        },
      });
    }
  }

  // Modified properties - one block per key
  (diff.modified || []).forEach((mod: ModificationItem) => {
    if (isSimpleModification(mod)) {
      if (excludedFields.includes(mod.key)) return;

      // Special handling for arrays (but not nested arrays)
      if (
        Array.isArray(mod.oldValue) &&
        Array.isArray(mod.newValue) &&
        !mod.key.includes("[") &&
        !mod.key.includes(".")
      ) {
        // Check if this is an array of primitives (strings, numbers, etc.)
        const isPrimitiveArray =
          mod.newValue.length > 0 &&
          (typeof mod.newValue[0] === "string" ||
            typeof mod.newValue[0] === "number" ||
            typeof mod.newValue[0] === "boolean");

        if (isPrimitiveArray) {
          // Handle arrays of primitives (like guardrailMetrics, goalMetrics, etc.)
          const changes = formatPrimitiveArrayChanges(
            mod.key,
            mod.oldValue as unknown[],
            mod.newValue as unknown[],
            "",
            "•",
          );

          if (changes.length > 0) {
            blocks.push({
              type: "section",
              text: {
                type: "mrkdwn",
                text: `*${mod.key}*\n${changes.join("\n")}`,
              },
            });
          }
          return;
        } else if (opts.arrayIdFields?.[mod.key]) {
          // Handle arrays of objects (like variations, phases, etc.)
          const oldItems = mod.oldValue as Record<string, unknown>[];
          const newItems = mod.newValue as Record<string, unknown>[];
          const idField = opts.arrayIdFields[mod.key];
          const ignoredFields = opts.arrayIgnoredFields?.[mod.key] || [];

          const changes = formatArrayChanges(
            mod.key,
            oldItems,
            newItems,
            idField,
            "",
            "•",
            ignoredFields,
          );

          if (changes.length > 0) {
            blocks.push({
              type: "section",
              text: {
                type: "mrkdwn",
                text: `*${mod.key}*\n${changes.join("\n")}`,
              },
            });
          }
          return;
        }
      }

      // Fallback to regular field change display
      {
        blocks.push({
          type: "section",
          text: {
            type: "mrkdwn",
            text: `*${mod.key}*\nold: ${getItemLabel(mod.oldValue)}\nnew: ${getItemLabel(mod.newValue)}`,
          },
        });
      }
    } else if (isHierarchicalModification(mod)) {
      if (excludedFields.includes(mod.key)) return;

      const formatHierarchicalChanges = (
        values: HierarchicalValue[],
      ): string => {
        const sections: string[] = [];

        values.forEach((value) => {
          sections.push(`\t*${value.key}:*`);

          if (value.added && Object.keys(value.added).length > 0) {
            sections.push(`\t⊳ *added:* ${getItemLabel(value.added)}`);
          }

          if (value.removed && Object.keys(value.removed).length > 0) {
            sections.push(`\t⊳ *removed:* ${getItemLabel(value.removed)}`);
          }

          if (value.modified && value.modified.length > 0) {
            value.modified.forEach((change) => {
              if (isSimpleModification(change)) {
                sections.push(
                  `\t⊳ *modified ${change.key}:* ${getItemLabel(change.oldValue)} → ${getItemLabel(change.newValue)}`,
                );
              }
            });
          }

          // Handle array changes (added/removed/modified items)
          if (value.changes) {
            const hasOrderSummaries = !!value.changes.orderSummaries?.length;

            // Use consolidated array formatting if we have array ID fields configured
            if (
              opts.arrayIdFields?.[value.key] &&
              value.changes.added &&
              value.changes.removed &&
              value.changes.modified
            ) {
              const idField = opts.arrayIdFields[value.key];
              const ignoredFields = opts.arrayIgnoredFields?.[value.key] || [];
              const changes = formatArrayChanges(
                value.key,
                value.changes.removed,
                value.changes.added,
                idField,
                "\t  ",
                "•",
                ignoredFields,
              );
              if (changes.length > 0) {
                sections.push(
                  `\t⊳ *${value.key} changes:*\n${changes.join("\n")}`,
                );
              }
            } else {
              // Fallback to original logic for non-configured arrays
              if (value.changes.added?.length) {
                const labels = value.changes.added.map((item) => {
                  const index = (item as Record<string, unknown>)
                    .__index as number;
                  const position =
                    typeof index === "number" ? `#${index + 1}` : "";
                  return `\t  • ${position} (${getItemLabel(item)})`;
                });
                sections.push(
                  `\t⊳ *added ${value.key}:*\n${labels.join("\n")}`,
                );
              }
              if (value.changes.removed?.length) {
                const labels = value.changes.removed.map((item) => {
                  const index = (item as Record<string, unknown>)
                    .__index as number;
                  const position =
                    typeof index === "number" ? `#${index + 1}` : "";
                  return `\t  • ${position} (${getItemLabel(item)})`;
                });
                sections.push(
                  `\t⊳ *removed ${value.key}:*\n${labels.join("\n")}`,
                );
              }
            }
            if (value.changes.orderSummaries?.length) {
              const summaryLines: string[] = [];
              for (const s of value.changes.orderSummaries) {
                if (s.type === "reorderShift") {
                  const fromPos = toOneBased(s.fromIndex);
                  const toPos = toOneBased(s.toIndex);
                  // Try to find the moved item in the modified list to get its data
                  const movedItem = value.changes.modified?.find(
                    (m) => m.id === s.movedId,
                  );
                  const itemData = movedItem?.newValue || movedItem;
                  const summaryLabel = getItemLabel(itemData, fromPos, 100);
                  summaryLines.push(
                    `\t  • moved ${summaryLabel} to #${toPos} (${s.direction}). Shifted ${s.affectedCount} other${s.affectedCount === 1 ? "" : "s"}.`,
                  );
                } else if (s.type === "insertShift") {
                  const atPos = toOneBased(s.insertIndex);
                  summaryLines.push(
                    `\t  • inserted at #${atPos}: shifted ${s.affectedCount} ${s.direction}.`,
                  );
                } else if (s.type === "deleteShift") {
                  const atPos = toOneBased(s.deleteIndex);
                  summaryLines.push(
                    `\t  • deleted at #${atPos}: shifted ${s.affectedCount} ${s.direction}.`,
                  );
                }
              }
              if (summaryLines.length) {
                sections.push(
                  `\t⊳ *reordered ${value.key}:*\n${summaryLines.join("\n")}`,
                );
              }
            }
            if (value.changes.modified?.length) {
              const moveLines: string[] = [];
              const updateLines: string[] = [];
              for (const change of value.changes.modified) {
                const hasIndexMove =
                  typeof change.oldIndex === "number" &&
                  typeof change.newIndex === "number" &&
                  change.oldIndex !== change.newIndex;
                const hasFieldChanges =
                  "fieldChanges" in change && !!change.fieldChanges?.length;

                if (hasIndexMove && !hasFieldChanges) {
                  const fromPos = toOneBased(change.oldIndex);
                  const toPos = toOneBased(change.newIndex);
                  const steps = Math.abs((change.steps as number) || 0);
                  const dir = (change.steps as number) > 0 ? "up" : "down";
                  if (!hasOrderSummaries) {
                    moveLines.push(
                      `\t• ${getItemLabel((change as unknown as { newValue?: unknown }).newValue || change)} moved ${dir} ${steps} to #${toPos} (from #${fromPos})`,
                    );
                  }
                  // Always skip fallback when this is purely a move
                  continue;
                }

                if (hasFieldChanges) {
                  const label = getItemLabel(
                    (change as unknown as { newValue?: unknown }).newValue ||
                      change,
                  );
                  const fieldLines = (
                    change as unknown as { fieldChanges?: ItemFieldChange[] }
                  ).fieldChanges!.map(
                    (fc) =>
                      `\t\t- ${fc.field}: ${getItemLabel(fc.oldValue)} → ${getItemLabel(fc.newValue)}`,
                  );
                  const newValue = (change as unknown as { newValue?: unknown })
                    .newValue;
                  const index =
                    newValue &&
                    typeof newValue === "object" &&
                    "__index" in newValue
                      ? ((newValue as Record<string, unknown>)
                          .__index as number)
                      : change.newIndex;
                  const position =
                    typeof index === "number" ? `#${index + 1} ` : "";
                  updateLines.push(
                    `\t• ${position}${label}\n${fieldLines.join("\n")}`,
                  );
                  continue;
                }

                const newValue = (change as unknown as { newValue?: unknown })
                  .newValue;
                const index =
                  newValue &&
                  typeof newValue === "object" &&
                  "__index" in newValue
                    ? ((newValue as Record<string, unknown>).__index as number)
                    : change.newIndex;
                const position =
                  typeof index === "number" ? `#${index + 1} ` : "";
                updateLines.push(`• ${position} (${getItemLabel(change)})`);
              }
              if (!hasOrderSummaries && moveLines.length)
                sections.push(
                  `\t⊳ *reordered ${value.key}:*\n${moveLines.join("\n")}`,
                );
              if (updateLines.length)
                sections.push(
                  `\t⊳ *updated ${value.key}:*\n${updateLines.join("\n")}`,
                );
            }
            // Reorders are represented within modified entries via oldIndex/newIndex/steps
          }

          // Recurse into nested values
          if (value.values && value.values.length > 0) {
            sections.push(formatHierarchicalChanges(value.values));
          }
        });

        return sections.join("\n");
      };

      const lines: string[] = [];
      // Include top-level added/removed/modified under this hierarchical key
      if (mod.added && Object.keys(mod.added).length > 0) {
        lines.push(`• added: ${getItemLabel(mod.added)}`);
      }
      if (mod.removed && Object.keys(mod.removed).length > 0) {
        lines.push(`• removed: ${getItemLabel(mod.removed)}`);
      }
      if (mod.modified && mod.modified.length > 0) {
        mod.modified.forEach((change: ModificationItem) => {
          if (excludedFields.includes(change.key)) return;
          if (isSimpleModification(change)) {
            // Check if this is an array change within a hierarchical modification
            if (
              Array.isArray(change.oldValue) &&
              Array.isArray(change.newValue)
            ) {
              // Check if this is an array of primitives (strings, numbers, etc.)
              const isPrimitiveArray =
                change.newValue.length > 0 &&
                (typeof change.newValue[0] === "string" ||
                  typeof change.newValue[0] === "number" ||
                  typeof change.newValue[0] === "boolean");

              if (isPrimitiveArray) {
                // Handle arrays of primitives
                const changes = formatPrimitiveArrayChanges(
                  change.key,
                  change.oldValue as unknown[],
                  change.newValue as unknown[],
                  "",
                  "•",
                );
                if (changes.length > 0) {
                  lines.push(...changes);
                }
              } else {
                // Check if this should use count formatting
                const shouldUseCountFormat =
                  opts.countArrayFields?.includes("*") ||
                  opts.countArrayFields?.includes(change.key);

                if (shouldUseCountFormat) {
                  // Handle arrays with count formatting
                  const itemName =
                    opts.arrayItemNames?.[change.key] ||
                    change.key.slice(0, -1); // Remove 's' from plural
                  const countChange = formatCountArrayChange(
                    change.key,
                    change.oldValue as unknown[],
                    change.newValue as unknown[],
                    itemName,
                  );
                  lines.push(`• modified ${change.key}: ${countChange}`);
                } else {
                  // Handle arrays of objects or fallback to regular display
                  lines.push(
                    `• modified ${change.key}: ${getItemLabel(change.oldValue, undefined, undefined, change.key)} → ${getItemLabel(change.newValue, undefined, undefined, change.key)}`,
                  );
                }
              }
            } else {
              // Regular field change
              lines.push(
                `• modified ${change.key}: ${getItemLabel(change.oldValue, undefined, undefined, change.key)} → ${getItemLabel(change.newValue, undefined, undefined, change.key)}`,
              );
            }
          }
        });
      }
      if (mod.values && mod.values.length > 0) {
        const nested = formatHierarchicalChanges(mod.values);
        if (nested) lines.push(nested);
      }

      blocks.push({
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${mod.key}*\n${lines.join("\n")}`,
        },
      });
    }
  });

  return {
    text: "Changes detected",
    blocks,
  };
}

// endregion Slack diff formatter
