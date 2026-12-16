import type {
  NotificationEntity,
  NotificationRecipient,
  WorkSeverity,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import type {
  RowContext,
  SentenceParts,
} from "back-end/src/notifications/types";

// Something a person owes, read from live state and never stored: it is done
// when the work is (or they dismiss it), not when they look at it.
export type WorkItem = {
  // Stable across reads: the source and its subject.
  key: string;
  source: string;
  subject: NotificationEntity;
  // Me, or the team of mine that was asked.
  recipient: NotificationRecipient;
  // When it became theirs.
  since: Date;
  // What kind of thing it is, by the notification icon names, e.g.
  // "clipboard" for a review; its severity colours it.
  icon: string;
  severity: WorkSeverity;
  sentence: SentenceParts;
  context: RowContext | null;
  path: string | null;
};

// One kind of work. A new kind is one new source in the registry.
export type WorkSource = {
  type: string;
  // The caller's open items, at most `limit`.
  list(
    ctx: Context,
    limit: number,
  ): Promise<Omit<WorkItem, "key" | "source">[]>;
  // Declines the caller's item about this subject; nothing open changes
  // nothing.
  dismiss(ctx: Context, subject: NotificationEntity): Promise<void>;
};
