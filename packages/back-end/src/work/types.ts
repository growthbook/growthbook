import type {
  NotificationEntity,
  NotificationRecipient,
  NotificationType,
  WorkSeverity,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { refKey } from "back-end/src/notifications/entities";
import type {
  RowContext,
  SentenceParts,
} from "back-end/src/notifications/types";

export function workKey(source: string, subject: NotificationEntity): string {
  return `${source}:${refKey(subject)}`;
}

// Something a person owes, read from live state and never stored: it is done
// when the work is (or they dismiss it), not when they look at it.
export type WorkItem = {
  // Stable across reads: the source and its subject.
  key: string;
  source: string;
  // Notifications about the subject that say the same thing. They aren't listed
  // or counted beside it.
  standsFor: NotificationType[];
  // Those belong in my inbox, and so does this.
  inInbox: boolean;
  subject: NotificationEntity;
  // Me, or the team of mine that was asked.
  recipient: NotificationRecipient;
  // When it became theirs.
  since: Date;
  severity: WorkSeverity;
  sentence: SentenceParts;
  // What was asked or happened, by the icon names notifications use.
  icon: string;
  context: RowContext | null;
  path: string | null;
};

// One kind of work. A new kind is one new source in the registry.
export type WorkSource = {
  type: string;
  standsFor: NotificationType[];
  // The caller's open items, at most `limit`.
  list(
    ctx: Context,
    limit: number,
  ): Promise<Omit<WorkItem, "key" | "source" | "standsFor" | "inInbox">[]>;
  // Declines the caller's item about this subject; nothing open changes
  // nothing.
  dismiss(ctx: Context, subject: NotificationEntity): Promise<void>;
};
