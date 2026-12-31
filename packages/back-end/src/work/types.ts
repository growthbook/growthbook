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

export type WorkItem = {
  key: string;
  source: string;
  // Notifications that say the same thing, so aren't listed or counted beside it.
  standsFor: NotificationType[];
  inInbox: boolean;
  subject: NotificationEntity;
  recipient: NotificationRecipient;
  since: Date;
  dismissedAt: Date | null;
  // Set aside by commenting on it rather than by dismissing it.
  acknowledged: boolean;
  severity: WorkSeverity;
  sentence: SentenceParts;
  icon: string;
  context: RowContext | null;
  path: string | null;
};

export type WorkSource = {
  type: string;
  standsFor: NotificationType[];
  // What I owe, or with `dismissed` what I would had I not set it aside.
  list(
    ctx: Context,
    limit: number,
    dismissed: boolean,
  ): Promise<Omit<WorkItem, "key" | "source" | "standsFor" | "inInbox">[]>;
  dismiss(
    ctx: Context,
    item: Pick<WorkItem, "subject" | "recipient">,
  ): Promise<void>;
  restore(
    ctx: Context,
    item: Pick<WorkItem, "subject" | "recipient">,
  ): Promise<void>;
};
