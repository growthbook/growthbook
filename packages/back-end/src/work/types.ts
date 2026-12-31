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
  severity: WorkSeverity;
  sentence: SentenceParts;
  icon: string;
  context: RowContext | null;
  path: string | null;
};

export type WorkSource = {
  type: string;
  standsFor: NotificationType[];
  list(
    ctx: Context,
    limit: number,
  ): Promise<Omit<WorkItem, "key" | "source" | "standsFor" | "inInbox">[]>;
  dismiss(
    ctx: Context,
    item: Pick<WorkItem, "subject" | "recipient">,
  ): Promise<void>;
};
