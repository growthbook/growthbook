import {
  ExperimentWarningNotificationPayload,
  ApiExperiment,
  FeatureWebhookPayload,
} from "shared/validators";
import { LegacyEventPayload } from "./base-types";
import { UserLoginEventProperties } from "./event-types";

export { EventEnvelope } from "./base-types";

// region User

export type LegacyUserLoginEvent = LegacyEventPayload<
  "user",
  "user.login",
  {
    current: UserLoginEventProperties;
  }
>;

// endregion User

// region Feature

export type LegacyFeatureCreatedEvent = LegacyEventPayload<
  "feature",
  "feature.created",
  {
    current: FeatureWebhookPayload;
  }
>;

export type LegacyFeatureUpdatedEvent = LegacyEventPayload<
  "feature",
  "feature.updated",
  {
    current: FeatureWebhookPayload;
    previous: FeatureWebhookPayload;
  }
>;

export type LegacyFeatureDeletedEvent = LegacyEventPayload<
  "feature",
  "feature.deleted",
  {
    previous: FeatureWebhookPayload;
  }
>;

// endregion Feature

// region Experiment

export type LegacyExperimentCreatedEvent = LegacyEventPayload<
  "experiment",
  "experiment.created",
  {
    current: ApiExperiment;
  }
>;

export type LegacyExperimentUpdatedEvent = LegacyEventPayload<
  "experiment",
  "experiment.updated",
  {
    current: ApiExperiment;
    previous: ApiExperiment;
  }
>;

export type LegacyExperimentDeletedEvent = LegacyEventPayload<
  "experiment",
  "experiment.deleted",
  {
    previous: ApiExperiment;
  }
>;

export type LegacyExperimentWarningEvent = LegacyEventPayload<
  "experiment",
  "experiment.warning",
  ExperimentWarningNotificationPayload
>;

export type LegacyWebhookTestEvent = LegacyEventPayload<
  "webhook",
  "webhook.test",
  { webhookId: string }
>;

// endregion Experiment

/**
 * All supported event types in the database
 */
export type LegacyEventEnvelope =
  | LegacyUserLoginEvent
  | LegacyFeatureCreatedEvent
  | LegacyFeatureUpdatedEvent
  | LegacyFeatureDeletedEvent
  | LegacyExperimentCreatedEvent
  | LegacyExperimentUpdatedEvent
  | LegacyExperimentDeletedEvent
  | LegacyExperimentWarningEvent
  | LegacyWebhookTestEvent;
