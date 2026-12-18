import { z } from "zod";
import { createBaseSchemaWithPrimaryKey } from "./base-model";
import {
  notificationEntityTypes,
  notificationTypeSchema,
  pushChannelSchema,
} from "./notifications";

// The user's master switch per push channel. Per-type choices are kept while a
// channel is off, so turning it back on restores them.
export const userChannelsEnabledSchema = z
  .object({ email: z.boolean(), "slack-dm": z.boolean() })
  .strict();
export type UserChannelsEnabled = z.infer<typeof userChannelsEnabledSchema>;

// Push channels for one notification type, replacing the type's defaults.
export const typeChannelsSchema = z
  .object({
    type: notificationTypeSchema,
    channels: z.array(pushChannelSchema),
  })
  .strict();
export type TypeChannels = z.infer<typeof typeChannelsSchema>;

// An entity whose notifications never push; they still show in-app.
export const mutedTargetSchema = z
  .object({
    type: z.enum(notificationEntityTypes),
    id: z.string(),
  })
  .strict();
export type MutedTarget = z.infer<typeof mutedTargetSchema>;

// Push channels for asks that reach this user through a team.
export const teamAskChannelsSchema = z
  .object({ teamId: z.string(), channels: z.array(pushChannelSchema) })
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

// Only what changed, since an item can also be muted from its own page.
export const muteChangesSchema = z
  .object({
    add: z.array(mutedTargetSchema).max(200),
    remove: z.array(mutedTargetSchema).max(200),
  })
  .strict();
export type MuteChanges = z.infer<typeof muteChangesSchema>;

export const putUserNotificationSettingsBody = z
  .object({
    typeChannels: z.array(typeChannelsSchema).max(100),
    muted: muteChangesSchema,
    teamAsks: z.array(teamAskChannelsSchema).max(200).optional(),
    channelsEnabled: userChannelsEnabledSchema.optional(),
  })
  .strict();
export type PutUserNotificationSettingsBody = z.infer<
  typeof putUserNotificationSettingsBody
>;
