import { type NotificationInterface, toRecipient } from "shared/validators";
import type { EventInterface } from "shared/types/events/event";
import type { Context } from "back-end/src/models/BaseModel";
import { getCommentEventsSince } from "back-end/src/models/EventModel";
import { revisionEvents } from "back-end/src/notifications/define";
import { logger } from "back-end/src/util/logger";
import {
  getDefinitions,
  isNotificationEvent,
} from "back-end/src/notifications/registry";
import { countEvent } from "back-end/src/notifications/metrics";
import { notificationsEnabled } from "back-end/src/notifications/enabled";
import { toItemEvent } from "back-end/src/notifications/itemEvent";
import {
  forgetDeletedItem,
  notifyWatchers,
  watchersOf,
  watchersToTell,
} from "back-end/src/notifications/watchers";
import {
  applyRules,
  buildRows,
  openDrafts,
  persist,
  reopenUnanswered,
  route,
  settleOldNews,
} from "back-end/src/notifications/pipeline";
import { toRevisionEvent } from "back-end/src/notifications/revisionEvent";
import {
  notClosedAfter,
  type RowDraft,
} from "back-end/src/notifications/rowQueries";
import type {
  NotificationDefinition,
  RevisionEvent,
} from "back-end/src/notifications/types";
// The handler can run without app.ts (jobs, scripts, tests): register here too.
import "back-end/src/notifications/definitions";

// Edits and deletes of the event's comment stored after it, oldest first.
async function laterCommentEvents(
  ctx: Context,
  event: RevisionEvent,
): Promise<RevisionEvent[]> {
  if (!event.commentId) return [];
  const events = await getCommentEventsSince(
    ctx.org.id,
    event.commentId,
    revisionEvents(["commentEdited", "commentDeleted"]),
    event.date,
  );
  return events.flatMap((e) => toRevisionEvent(e) ?? []);
}

type Write = {
  def: NotificationDefinition;
  drafts: RowDraft[];
  rows: NotificationInterface[];
};

// Safe to run twice for one event, and late. An ask a newer event settled is
// not opened, and rows that follow a deleted comment are not written. Edits
// and deletes of the comment handled before the writes found none of these
// rows, so their rules run again over them.
export async function handleRevisionEvent(
  ctx: Context,
  event: RevisionEvent,
  now: Date = new Date(),
): Promise<void> {
  // Any review event can change who owes this review (back-end/src/work).
  await ctx.models.notificationBadgeStates.dangerousBump(
    [
      ...event.requestedReviewers,
      ...event.added,
      ...event.removed,
      ...event.reRequested,
      ...[event.authorId, ...event.contributorIds].flatMap((userId) =>
        userId ? [{ type: "user" as const, userId }] : [],
      ),
    ].map(toRecipient),
  );
  const defs = getDefinitions();
  await applyRules(ctx, defs, event, now);
  // This is all a watching reviewer hears of a publish, so it counts as much as
  // it does to any other watcher.
  const watching = new Set(
    event.verb === "published"
      ? await watchersOf(ctx, event.entity, "watched.rollout")
      : [],
  );
  const writes: Write[] = defs
    .filter((def) => def.on.includes(event.name))
    .map((def) => ({
      def,
      drafts: buildRows(event, def).map((draft) =>
        draft.recipient.type === "user" && watching.has(draft.recipient.userId)
          ? { ...draft, priority: "important" }
          : draft,
      ),
      rows: [],
    }));
  const deleted =
    writes.some((w) => w.def.perComment && w.drafts.length > 0) &&
    (await laterCommentEvents(ctx, event)).some(
      (e) => e.verb === "commentDeleted",
    );
  for (const w of writes) {
    if (deleted && w.def.perComment) continue;
    const drafts = await openDrafts(ctx, w.def, event, w.drafts);
    w.rows = await persist(ctx, drafts, event, now);
    await reopenUnanswered(ctx, w.def, event, now);
  }
  const written = writes.flatMap((w) => w.rows.map((r) => r.id));
  const later = written.length ? await laterCommentEvents(ctx, event) : [];
  if (later.length) {
    for (const e of later) await applyRules(ctx, defs, e, now);
    const standing = new Set(
      (
        await ctx.models.notifications.dangerousFind({
          id: { $in: written },
          ...notClosedAfter(event.date),
        })
      ).map((r) => r.id),
    );
    for (const w of writes) w.rows = w.rows.filter((r) => standing.has(r.id));
  }
  await settleOldNews(ctx, event, now);
  for (const w of writes) await route(ctx, w.def, event, w.rows);
}

export async function notificationsEventHandler(
  event: EventInterface,
  ctx: Context,
): Promise<void> {
  const name = event.data.event;
  if (!isNotificationEvent(name)) return;
  if (!notificationsEnabled(ctx)) {
    countEvent(name, "skipped_flag_off");
    return;
  }
  const revisionEvent = toRevisionEvent(event);
  const item = toItemEvent(event);
  if (item) await notifyWatchers(ctx, item, await watchersToTell(ctx, item));
  await forgetDeletedItem(ctx, event);
  if (!revisionEvent && !name.includes(".revision.")) {
    countEvent(name, item ? "handled" : "not_news");
    return;
  }
  if (!revisionEvent) {
    countEvent(name, "invalid");
    logger.warn(
      { eventId: event.id, name },
      "notifications: event payload failed validation",
    );
    return;
  }
  await handleRevisionEvent(ctx, revisionEvent);
  countEvent(name, "handled");
}
