import type { EventInterface } from "shared/types/events/event";
import type { Context } from "back-end/src/models/BaseModel";
import { hasCommentEventSince } from "back-end/src/models/EventModel";
import { revisionEvents } from "back-end/src/notifications/define";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
} from "back-end/src/services/growthbook";
import { logger } from "back-end/src/util/logger";
import {
  getDefinitions,
  isNotificationEvent,
} from "back-end/src/notifications/registry";
import { countEvent } from "back-end/src/notifications/metrics";
import {
  applyRules,
  buildRows,
  persist,
  route,
} from "back-end/src/notifications/pipeline";
import { toRevisionEvent } from "back-end/src/notifications/revisionEvent";
import type { RevisionEvent } from "back-end/src/notifications/types";
// The handler can run without app.ts (jobs, scripts, tests): register here too.
import "back-end/src/notifications/definitions";

export function notificationsEnabled(ctx: Context): boolean {
  return getBackendFeatureValue(
    "notification-center",
    false,
    getTrustedOrgAttributes(ctx.org),
  );
}

// A delete leaves no row to carry a date, so a late event about the comment
// asks the events instead.
async function commentDeletedSince(
  ctx: Context,
  event: RevisionEvent,
): Promise<boolean> {
  if (!event.commentId) return false;
  return hasCommentEventSince(
    ctx.org.id,
    event.commentId,
    revisionEvents(["commentDeleted"]),
    event.date,
  );
}

// Safe to run twice for one event. Rows that follow a comment are not written
// again once a newer event deleted the comment.
export async function handleRevisionEvent(
  ctx: Context,
  event: RevisionEvent,
  now: Date = new Date(),
): Promise<void> {
  const defs = getDefinitions();
  await applyRules(ctx, defs, event, now);
  const writers = defs.filter((d) => d.on.includes(event.name));
  const deleted =
    writers.some((d) => d.perComment) &&
    (await commentDeletedSince(ctx, event));
  for (const def of writers) {
    if (deleted && def.perComment) continue;
    const rows = await persist(ctx, buildRows(event, def), event, now);
    await route(ctx, def, event, rows);
  }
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
