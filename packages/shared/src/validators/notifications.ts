import { z } from "zod";
import { revisionTargetType } from "./revisions";
import { watchTopics } from "./watch";

export const NOTIFICATION_DETAIL_MAX = 280;

// Who a notification row is for: one user, or every member of a team.
export const recipientSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), userId: z.string().min(1) }).strict(),
  z.object({ type: z.literal("team"), teamId: z.string().min(1) }).strict(),
]);
export type NotificationRecipient = z.infer<typeof recipientSchema>;

// The one way to build a stored recipient. Mongo matches embedded documents by
// exact field order, so every write and every query goes through this.
export function toRecipient(r: NotificationRecipient): NotificationRecipient {
  return r.type === "user"
    ? { type: "user", userId: r.userId }
    : { type: "team", teamId: r.teamId };
}

// An in-memory key for de-duplicating recipients.
export function recipientKey(r: NotificationRecipient): string {
  return r.type === "user" ? `user:${r.userId}` : `team:${r.teamId}`;
}

// Why a row reached its recipient. Derived when the row is shown, from the
// row's event and definition; never stored.
export const notificationReasons = [
  "direct",
  "mention",
  "author",
  "owner",
  "contributor",
  "team",
  "watcher",
] as const;
export const reasonSchema = z.enum(notificationReasons);
export type NotificationReason = z.infer<typeof reasonSchema>;

// Set on each notification definition: an ask stays open until answered.
export const kindSchema = z.enum(["action", "info"]);
export type NotificationKind = z.infer<typeof kindSchema>;

// How much a notification matters to the one who gets it, set by its definition
// and stored on the row. The bell counts and lists only the important ones.
export const notificationPriorities = ["important", "normal"] as const;
export const notificationPrioritySchema = z.enum(notificationPriorities);
export type NotificationPriority = z.infer<typeof notificationPrioritySchema>;

// How much something waiting on a person matters, whatever it's about: an
// alert is urgent, an action is theirs to do, a notice is to know.
export const workSeverities = ["alert", "action", "notice"] as const;
export type WorkSeverity = (typeof workSeverities)[number];

// What a notification is about: the entity, plus the revision under review
// when there is one. A new entity type is one new variant.
export const notificationEntitySchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("feature"),
      id: z.string().min(1),
      // The Feature Flag revision being reviewed.
      version: z.number().int().min(1).optional(),
    })
    .strict(),
  z
    .object({
      type: z.enum(revisionTargetType),
      id: z.string().min(1),
      // The generic engine revision ("rev_…") being reviewed.
      revisionId: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ type: z.literal("experiment"), id: z.string().min(1) }).strict(),
]);
export type NotificationEntity = z.infer<typeof notificationEntitySchema>;
export const notificationEntityTypes = [
  "feature",
  ...revisionTargetType,
  "experiment",
] as const;

// Like toRecipient: a fixed field order, so the fold index sees one entity.
export function toEntity(e: NotificationEntity): NotificationEntity {
  if (e.type === "feature") {
    return e.version === undefined
      ? { type: e.type, id: e.id }
      : { type: e.type, id: e.id, version: e.version };
  }
  if (e.type === "experiment") return { type: e.type, id: e.id };
  return e.revisionId === undefined
    ? { type: e.type, id: e.id }
    : { type: e.type, id: e.id, revisionId: e.revisionId };
}

// Who acted, as the bell shows it. Read from the row's event.
export const notificationActorSchema = z
  .object({
    type: z.enum(["user", "api_key", "system"]),
    id: z.string(),
  })
  .strict();
export type NotificationActor = z.infer<typeof notificationActorSchema>;

export const channelIds = ["in-app", "email", "slack-dm"] as const;
export const channelIdSchema = z.enum(channelIds);
export type ChannelId = z.infer<typeof channelIdSchema>;

// Channels a user can turn on or off; in-app is always on.
export const pushChannelIds = ["email", "slack-dm"] as const;
export const pushChannelSchema = z.enum(pushChannelIds);
export type PushChannel = z.infer<typeof pushChannelSchema>;

// Every type with a registered definition; the back-end checks they match.
export const notificationTypes = [
  "reviews.requested",
  "reviews.verdict",
  "reviews.retracted",
  "reviews.commented",
  "mentions.created",
  "reviews.published",
  "reviews.discarded",
  "reviews.recalled",
  ...watchTopics,
] as const;
export const notificationTypeSchema = z.enum(notificationTypes);
export type NotificationType = z.infer<typeof notificationTypeSchema>;

// Ids and state only. What happened is read from the event (eventId); what is
// true now is loaded live through the entity factories.
export const notificationSchema = z
  .object({
    id: z.string(),
    organization: z.string(),
    recipient: recipientSchema,
    type: notificationTypeSchema,
    entity: notificationEntitySchema,
    // The review comment the row came from, on comment and mention rows.
    commentId: z.string().nullable(),
    // The event that decided what the row shows: the one that wrote it, or
    // the newest one that folded into it.
    eventId: z.string(),
    // When that event happened. An older event never folds over a newer one,
    // and an edit never moves it. Absent on rows written before it was stored.
    eventDate: z.date().optional(),
    // The newest edit of that event's comment, shown in its place. A fold
    // clears it, and an older edit never replaces a newer one.
    editEventId: z.string().optional(),
    editEventDate: z.date().optional(),
    // When the newest event that opened, closed or kept open the row
    // happened. An older event never changes whether the row is open. Absent
    // on rows written before it was stored: eventDate stands in.
    stateEventDate: z.date().optional(),
    open: z.boolean(),
    priority: notificationPrioritySchema,
    resolvedAt: z.date().nullable(),
    // Users who have read the row since it last changed; emptied on each fold.
    readBy: z.array(z.string()),
    dateCreated: z.date(),
    dateUpdated: z.date(),
  })
  .strict();
export type NotificationInterface = z.infer<typeof notificationSchema>;

// One per recipient. `version` moves whenever that recipient's rows change;
// a user's doc also keeps their badge as last counted, and the versions it
// was counted from. A poll returns it while those still match.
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
    // To-dos (by WorkItem key) this user set aside, oldest first.
    dismissedWork: z
      .array(z.object({ key: z.string(), at: z.date() }).strict())
      .optional(),
    dateCreated: z.date(),
    dateUpdated: z.date(),
  })
  .strict();
export type NotificationBadgeState = z.infer<
  typeof notificationBadgeStateSchema
>;

// settings.notifications on the organization. In-app is always on, so only
// push channels can be pinned off.
export const orgNotificationSettingsSchema = z
  .object({
    channelsEnabled: z
      .object({
        email: z.boolean().optional(),
        "slack-dm": z.boolean().optional(),
      })
      .strict()
      .optional(),
    reviewSlaHours: z
      .number()
      .int()
      .min(1)
      .max(24 * 90)
      .optional(),
  })
  .strict();
export type OrgNotificationSettings = z.infer<
  typeof orgNotificationSettingsSchema
>;
