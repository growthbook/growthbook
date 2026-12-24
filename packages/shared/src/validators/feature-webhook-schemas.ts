// Webhook payload schemas for feature and feature-revision events. Feature
// payloads are loosely typed (z.any() for nested rules/environments); the
// strict API-response versions live in features.ts. Kept as a leaf file to
// avoid circular imports with the broader validator graph.

import { z } from "zod";
import { ownerEmailField, ownerField } from "./owner-field";
import { revisionWebhookReference } from "./revision-webhook-reference";

const deprecated = <T extends z.ZodType>(schema: T, instead: string) =>
  schema.describe(`Deprecated: use ${instead}.`).meta({ deprecated: true });

const revisionPrerequisite = z.object({
  id: z.string().describe("Feature ID"),
  condition: z.string(),
});

export const featureRevisionWebhookPayload = revisionWebhookReference
  .extend({
    feature: z.object({ id: z.string() }),
    contributors: z
      .array(z.string())
      .describe("User IDs of everyone who edited the draft")
      .optional(),
    featureId: deprecated(z.string(), "`feature.id`"),
    date: deprecated(z.string(), "`dateCreated`"),
    createdBy: deprecated(z.string().optional(), "`author`"),
    publishedBy: deprecated(
      z.string().optional(),
      "the `user` on `feature.revision.published`",
    ),
    defaultValue: z.string().describe("The draft's default value").optional(),
    // Loosely typed; the REST API documents each rule's full shape.
    rules: z.record(z.string(), z.array(z.unknown())),
    environmentsEnabled: z.record(z.string(), z.boolean()).optional(),
    prerequisites: z.array(revisionPrerequisite).optional(),
    metadata: z.object({}).passthrough().optional(),
    rampActions: z
      .array(z.unknown())
      .describe("Ramp schedule steps the draft attaches to its rules")
      .optional(),
    experimentActions: z
      .array(z.unknown())
      .describe("Draft experiments the draft starts when it publishes")
      .optional(),
  })
  .strict();

export type FeatureRevisionWebhookPayload = z.infer<
  typeof featureRevisionWebhookPayload
>;

export const featureWebhookPayload = z
  .object({
    id: z.string(),
    dateCreated: z.string(),
    dateUpdated: z.string(),
    archived: z.boolean(),
    description: z.string(),
    owner: ownerField,
    ownerEmail: ownerEmailField,
    project: z.string(),
    valueType: z.enum(["boolean", "string", "number", "json"]),
    defaultValue: z.string(),
    tags: z.array(z.string()),
    // Environment objects contain typed rules in the API schema; loose here.
    environments: z.record(z.string(), z.any()),
    prerequisites: z
      .array(z.string())
      .describe("Feature IDs. Each feature must evaluate to `true`")
      .optional(),
    revision: z.object({
      version: z.number().int(),
      comment: z.string(),
      date: z.string(),
      createdBy: z.string(),
      publishedBy: z.string(),
    }),
    customFields: z.record(z.string(), z.object({}).passthrough()).optional(),
    holdout: z
      .object({
        id: z.string().describe("Holdout ID"),
        value: z
          .string()
          .describe(
            "The feature value assigned to users in the holdout treatment group",
          ),
      })
      .nullable()
      .optional(),
  })
  .strict();

export type FeatureWebhookPayload = z.infer<typeof featureWebhookPayload>;
