import { z } from "zod";
import { revisionTargetType } from "./revisions";

export const NOTIFICATION_DETAIL_MAX = 280;

export const recipientSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), userId: z.string().min(1) }).strict(),
  z.object({ type: z.literal("team"), teamId: z.string().min(1) }).strict(),
]);
export type NotificationRecipient = z.infer<typeof recipientSchema>;

// Mongo matches embedded documents by field order, so every write and query goes through this.
export function toRecipient(r: NotificationRecipient): NotificationRecipient {
  return r.type === "user"
    ? { type: "user", userId: r.userId }
    : { type: "team", teamId: r.teamId };
}

export function recipientKey(r: NotificationRecipient): string {
  return r.type === "user" ? `user:${r.userId}` : `team:${r.teamId}`;
}

export type NotificationReason =
  | "direct"
  | "mention"
  | "author"
  | "owner"
  | "contributor"
  | "team";

// An action stays open until answered.
export type NotificationKind = "action" | "info";

export const notificationPriorities = ["important", "normal"] as const;
export const notificationPrioritySchema = z.enum(notificationPriorities);
export type NotificationPriority = z.infer<typeof notificationPrioritySchema>;

export type WorkSeverity = "alert" | "action" | "notice";

export const notificationEntitySchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("feature"),
      id: z.string().min(1),
      version: z.number().int().min(1).optional(),
    })
    .strict(),
  z
    .object({
      type: z.enum(revisionTargetType),
      id: z.string().min(1),
      revisionId: z.string().min(1).optional(),
    })
    .strict(),
]);
export type NotificationEntity = z.infer<typeof notificationEntitySchema>;
export const notificationEntityTypes = [
  "feature",
  ...revisionTargetType,
] as const;

// Fixed field order, like toRecipient, so the fold index sees one entity.
export function toEntity(e: NotificationEntity): NotificationEntity {
  if (e.type === "feature") {
    return e.version === undefined
      ? { type: e.type, id: e.id }
      : { type: e.type, id: e.id, version: e.version };
  }
  return e.revisionId === undefined
    ? { type: e.type, id: e.id }
    : { type: e.type, id: e.id, revisionId: e.revisionId };
}

export type NotificationActor = {
  type: "user" | "api_key" | "system";
  id: string;
};

export const channelIdSchema = z.enum(["in-app", "email", "slack-dm"]);
export type ChannelId = z.infer<typeof channelIdSchema>;

export const pushChannelIds = ["email", "slack-dm"] as const;

export const notificationTypes = [
  "reviews.requested",
  "reviews.verdict",
  "reviews.retracted",
  "reviews.commented",
  "mentions.created",
  "reviews.published",
  "reviews.discarded",
  "reviews.recalled",
] as const;
export const notificationTypeSchema = z.enum(notificationTypes);
export type NotificationType = z.infer<typeof notificationTypeSchema>;

// Ids and state only: what happened is read from the event, what's true now is loaded live.
export const notificationSchema = z
  .object({
    id: z.string(),
    organization: z.string(),
    recipient: recipientSchema,
    type: notificationTypeSchema,
    entity: notificationEntitySchema,
    commentId: z.string().nullable(),
    eventId: z.string(),
    // An older event never folds over a newer one. Absent on rows from before it was stored.
    eventDate: z.date().optional(),
    // Shown in place of the comment as written; an older edit never replaces a newer one.
    editEventId: z.string().optional(),
    editEventDate: z.date().optional(),
    // An older event never opens or closes the row. When absent, eventDate stands in.
    stateEventDate: z.date().optional(),
    open: z.boolean(),
    priority: notificationPrioritySchema,
    resolvedAt: z.date().nullable(),
    readBy: z.array(z.string()),
    dateCreated: z.date(),
    dateUpdated: z.date(),
  })
  .strict();
export type NotificationInterface = z.infer<typeof notificationSchema>;

// `version` moves whenever that recipient's rows change, which invalidates `badge`.
export const notificationBadgeStateSchema = z
  .object({
    id: z.string(),
    organization: z.string(),
    recipient: recipientSchema,
    version: z.number().int().min(0),
    badge: z
      .object({
        count: z.number().int().min(0),
        // recipientKey -> that recipient's version when counted.
        versions: z.record(z.string(), z.number().int().min(0)),
        computedAt: z.date(),
      })
      .strict()
      .nullable(),
    // By WorkItem key, oldest first.
    dismissedWork: z
      .array(
        z
          .object({
            key: z.string(),
            at: z.date(),
            byComment: z.boolean().optional(),
          })
          .strict(),
      )
      .optional(),
    dateCreated: z.date(),
    dateUpdated: z.date(),
  })
  .strict();
export type NotificationBadgeState = z.infer<
  typeof notificationBadgeStateSchema
>;

// In-app is always on, so only push channels can be pinned off.
export const orgNotificationSettingsSchema = z
  .object({
    channelsEnabled: z
      .object({
        email: z.boolean().optional(),
        "slack-dm": z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type OrgNotificationSettings = z.infer<
  typeof orgNotificationSettingsSchema
>;
