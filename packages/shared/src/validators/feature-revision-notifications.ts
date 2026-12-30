import { z } from "zod";
import { featureRevisionWebhookPayload } from "./feature-webhook-schemas";
import {
  revisionReviewFields,
  revisionWebhookReview,
} from "./revision-webhook-reference";
import {
  bulkPublishIdField,
  revisionPublishFailedExtension,
} from "./revision-publish-failed";

export const featureRevisionCreatedPayload =
  featureRevisionWebhookPayload.strict();
export type FeatureRevisionCreatedPayload = z.infer<
  typeof featureRevisionCreatedPayload
>;

export const featureRevisionUpdatedPayload = featureRevisionWebhookPayload
  .extend({
    // What kind of mutation occurred. Useful for filtering noisy integrations.
    change: z.enum([
      "rule.add",
      "rule.update",
      "rule.delete",
      "rule.reorder",
      "rule.rampSchedule.set",
      "rule.rampSchedule.remove",
      "experimentStart.set",
      "experimentStart.remove",
      "toggle",
      "defaultValue",
      "prerequisites",
      "holdout",
      "archive",
      "metadata",
    ]),
    // Environments touched (empty for feature-scoped changes like defaultValue/metadata).
    environments: z.array(z.string()).optional(),
  })
  .strict();
export type FeatureRevisionUpdatedPayload = z.infer<
  typeof featureRevisionUpdatedPayload
>;

// `reviewComment` is the requester's note.
export const featureRevisionReviewRequestedPayload =
  featureRevisionWebhookPayload
    .extend({
      reviewComment: z.string().nullable(),
    })
    .strict();
export type FeatureRevisionReviewRequestedPayload = z.infer<
  typeof featureRevisionReviewRequestedPayload
>;

export const featureRevisionReviewApprovedPayload =
  featureRevisionWebhookPayload
    .extend({ ...revisionWebhookReview, ...revisionReviewFields.verdict })
    .strict();
export type FeatureRevisionReviewApprovedPayload = z.infer<
  typeof featureRevisionReviewApprovedPayload
>;

export const featureRevisionChangesRequestedPayload =
  featureRevisionWebhookPayload
    .extend({ ...revisionWebhookReview, ...revisionReviewFields.verdict })
    .strict();
export type FeatureRevisionChangesRequestedPayload = z.infer<
  typeof featureRevisionChangesRequestedPayload
>;

export const featureRevisionCommentedPayload = featureRevisionWebhookPayload
  .extend({
    ...revisionWebhookReview,
    reviewComment: z.string(),
    ...revisionReviewFields.comment,
  })
  .strict();
export type FeatureRevisionCommentedPayload = z.infer<
  typeof featureRevisionCommentedPayload
>;

export const featureRevisionDiscardedPayload =
  featureRevisionWebhookPayload.strict();
export type FeatureRevisionDiscardedPayload = z.infer<
  typeof featureRevisionDiscardedPayload
>;

export const featureRevisionReopenedPayload =
  featureRevisionWebhookPayload.strict();
export type FeatureRevisionReopenedPayload = z.infer<
  typeof featureRevisionReopenedPayload
>;

export const featureRevisionRecalledPayload =
  featureRevisionWebhookPayload.strict();
export type FeatureRevisionRecalledPayload = z.infer<
  typeof featureRevisionRecalledPayload
>;

export const featureRevisionReviewRetractedPayload =
  featureRevisionWebhookPayload.extend(revisionReviewFields.retracted).strict();
export type FeatureRevisionReviewRetractedPayload = z.infer<
  typeof featureRevisionReviewRetractedPayload
>;

export const featureRevisionPublishScheduleChangedPayload =
  featureRevisionWebhookPayload.strict();
export type FeatureRevisionPublishScheduleChangedPayload = z.infer<
  typeof featureRevisionPublishScheduleChangedPayload
>;

export const featureRevisionRebasedPayload =
  featureRevisionWebhookPayload.strict();
export type FeatureRevisionRebasedPayload = z.infer<
  typeof featureRevisionRebasedPayload
>;

export const featureRevisionPublishedPayload = featureRevisionWebhookPayload
  .extend({ bulkPublishId: bulkPublishIdField })
  .strict();
export type FeatureRevisionPublishedPayload = z.infer<
  typeof featureRevisionPublishedPayload
>;

export const featureRevisionRevertedPayload = featureRevisionWebhookPayload
  .extend({
    // The version that was reverted *to* (source of truth for the new published state).
    revertedToVersion: z.number().int(),
    bulkPublishId: bulkPublishIdField,
  })
  .strict();
export type FeatureRevisionRevertedPayload = z.infer<
  typeof featureRevisionRevertedPayload
>;

export const featureRevisionPublishFailedPayload = featureRevisionWebhookPayload
  .extend(revisionPublishFailedExtension)
  .strict();
export type FeatureRevisionPublishFailedPayload = z.infer<
  typeof featureRevisionPublishFailedPayload
>;

// Notification-only: never delivered to webhooks or Slack.
export const featureRevisionReviewersChangedPayload =
  featureRevisionWebhookPayload
    .extend(revisionReviewFields.reviewersChanged)
    .strict();
export type FeatureRevisionReviewersChangedPayload = z.infer<
  typeof featureRevisionReviewersChangedPayload
>;

export const featureRevisionCommentEditedPayload = featureRevisionWebhookPayload
  .extend(revisionReviewFields.commentEdited)
  .strict();
export type FeatureRevisionCommentEditedPayload = z.infer<
  typeof featureRevisionCommentEditedPayload
>;

export const featureRevisionCommentDeletedPayload =
  featureRevisionWebhookPayload
    .extend(revisionReviewFields.commentDeleted)
    .strict();
export type FeatureRevisionCommentDeletedPayload = z.infer<
  typeof featureRevisionCommentDeletedPayload
>;
