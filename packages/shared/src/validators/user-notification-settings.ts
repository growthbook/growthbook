import { z } from "zod";
import { createBaseSchemaWithPrimaryKey } from "./base-model";
import {
  channelIdSchema,
  notificationPrioritySchema,
  notificationTypeSchema,
} from "./notifications";
import { revisionTargetType } from "./revisions";

// The user's master switch per push channel. Per-type choices are kept while a
// channel is off, so turning it back on restores them.
export const userChannelsEnabledSchema = z
  .object({ email: z.boolean(), "slack-dm": z.boolean() })
  .strict();
export type UserChannelsEnabled = z.infer<typeof userChannelsEnabledSchema>;

// Where one kind of notification shows up, replacing its defaults: "in-app" is
// the inbox, and what's left out of it is still listed elsewhere in the app.
// A type's priority tells a drafter's copy from a reviewer's.
export const typeChannelsSchema = z
  .object({
    type: notificationTypeSchema,
    priority: notificationPrioritySchema,
    channels: z.array(channelIdSchema),
  })
  .strict();
export type TypeChannels = z.infer<typeof typeChannelsSchema>;

// An entity whose notifications never push; they still show in-app.
export const mutedTargetSchema = z
  .object({
    type: z.enum(["feature", ...revisionTargetType]),
    id: z.string(),
  })
  .strict();
export type MutedTarget = z.infer<typeof mutedTargetSchema>;

// The same for what reaches this user through a team. A team without an entry
// is in the inbox only.
export const teamAskChannelsSchema = z
  .object({ teamId: z.string(), channels: z.array(channelIdSchema) })
  .strict();
export type TeamAskChannels = z.infer<typeof teamAskChannelsSchema>;

export const userNotificationSettingsSchema = createBaseSchemaWithPrimaryKey({
  userId: z.string(),
  organization: z.string(),
}).safeExtend({
  typeChannels: z.array(typeChannelsSchema),
  muted: z.array(mutedTargetSchema),
  channelsEnabled: userChannelsEnabledSchema,
  teamAsks: z.array(teamAskChannelsSchema),
});
export type UserNotificationSettingsInterface = z.infer<
  typeof userNotificationSettingsSchema
>;

export const putUserNotificationSettingsBody = z
  .object({
    typeChannels: z.array(typeChannelsSchema).max(100),
    muted: z.array(mutedTargetSchema).max(200),
    teamAsks: z.array(teamAskChannelsSchema).max(200).optional(),
    channelsEnabled: userChannelsEnabledSchema.optional(),
  })
  .strict();
export type PutUserNotificationSettingsBody = z.infer<
  typeof putUserNotificationSettingsBody
>;
