import { z } from "zod";
import { createBaseSchemaWithPrimaryKey } from "./base-model";

// What can happen to an item someone watches. Each is a notification type, so
// a person picks channels for it like any other.
export const watchTopics = [
  // What SDKs serve: values, rules, targeting, variations and traffic.
  "watched.rollout",
  // Started, stopped, ending soon, archived, unarchived or deleted.
  "watched.lifecycle",
  // Significant metrics, and decisions the results support.
  "watched.results",
  // Failing guardrails and anything that puts the results in doubt.
  "watched.health",
  // Every other edit: metrics, owner, tags, description.
  "watched.details",
] as const;
export const watchTopicSchema = z.enum(watchTopics);
export type WatchTopic = z.infer<typeof watchTopicSchema>;

export const watchedEntityTypes = [
  "feature",
  "experiment",
  "config",
  "constant",
  "saved-group",
] as const;
export const watchedEntityTypeSchema = z.enum(watchedEntityTypes);
export type WatchedEntityType = z.infer<typeof watchedEntityTypeSchema>;

// Where a watch doc keeps the ids of each kind of item.
export const WATCH_LISTS = {
  feature: "features",
  experiment: "experiments",
  config: "configs",
  constant: "constants",
  "saved-group": "savedGroups",
} as const satisfies Record<WatchedEntityType, string>;

export const watchListSchema = z.enum(WATCH_LISTS);
export type WatchList = z.infer<typeof watchListSchema>;

export const watchSchema = createBaseSchemaWithPrimaryKey({
  userId: z.string(),
  organization: z.string(),
}).safeExtend({
  experiments: z.array(z.string()),
  features: z.array(z.string()),
  configs: z.array(z.string()).optional(),
  constants: z.array(z.string()).optional(),
  savedGroups: z.array(z.string()).optional(),
  // Items this user hears about only some topics of. Any other item they watch
  // is about every topic.
  topics: z
    .array(
      z
        .object({
          type: watchListSchema,
          item: z.string(),
          topics: z.array(watchTopicSchema),
        })
        .strict(),
    )
    .optional(),
});

export type WatchInterface = z.infer<typeof watchSchema>;

export const updateWatchSchema = z.strictObject({
  userId: z.string(),
  type: watchListSchema,
  item: z.string(),
});

export type UpdateWatchOptions = z.infer<typeof updateWatchSchema>;

// How much a person hears about one item: everything that happens to it, only
// what involves them, or that without email or Slack.
export const watchLevels = ["watching", "involved", "muted"] as const;
export const watchLevelSchema = z.enum(watchLevels);
export type WatchLevel = z.infer<typeof watchLevelSchema>;

export const putWatchLevelBody = z
  .object({
    type: watchedEntityTypeSchema,
    id: z.string().min(1),
    level: watchLevelSchema,
    // Only with "watching": the topics wanted, or every one when absent.
    topics: z.array(watchTopicSchema).min(1).optional(),
  })
  .strict();
export type PutWatchLevelBody = z.infer<typeof putWatchLevelBody>;
