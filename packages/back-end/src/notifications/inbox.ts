import type { Document, Filter } from "mongodb";
import {
  notificationPriorities,
  notificationTypes,
  toRecipient,
} from "shared/validators";
import type {
  NotificationInterface,
  UserNotificationSettingsInterface,
} from "shared/validators";

export type InboxSettings = Pick<
  UserNotificationSettingsInterface,
  "typeChannels" | "teamAsks"
>;

const teamLeftOut = (settings: InboxSettings, teamId: string) =>
  settings.teamAsks.some(
    (t) => t.teamId === teamId && !t.channels.includes("in-app"),
  );

const kindChosen = (
  { typeChannels }: InboxSettings,
  { type, priority }: Pick<NotificationInterface, "type" | "priority">,
): boolean =>
  typeChannels
    .find((t) => t.type === type && t.priority === priority)
    ?.channels.includes("in-app") ?? priority === "important";

// Whether a notification belongs in this person's inbox and on their badge.
// Their choice for its kind decides, else its priority.
export function inInbox(
  settings: InboxSettings,
  row: Pick<NotificationInterface, "type" | "priority" | "recipient">,
): boolean {
  return (
    kindChosen(settings, row) &&
    (row.recipient.type !== "team" ||
      !teamLeftOut(settings, row.recipient.teamId))
  );
}

// inInbox, as a query.
export function inboxFilter(settings: InboxSettings): Filter<Document> {
  return {
    recipient: {
      $nin: settings.teamAsks
        .filter((t) => teamLeftOut(settings, t.teamId))
        .map((t) => toRecipient({ type: "team", teamId: t.teamId })),
    },
    $or: notificationPriorities.map((priority) => ({
      priority,
      type: {
        $in: notificationTypes.filter((type) =>
          kindChosen(settings, { type, priority }),
        ),
      },
    })),
  };
}
