import type { EventInterface } from "shared/types/events/event";
import type { Context } from "back-end/src/models/BaseModel";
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

// Applies every definition's rules, then writes or folds rows and enqueues the
// sends. Safe to run twice for one event.
export async function handleRevisionEvent(
  ctx: Context,
  event: RevisionEvent,
  now: Date = new Date(),
): Promise<void> {
  const defs = getDefinitions();
  await applyRules(ctx, defs, event, now);
  for (const def of defs.filter((d) => d.on.includes(event.name))) {
    const rows = await persist(ctx, buildRows(event, def), event.id, now);
    await route(ctx, def, event, rows);
  }
}

// The notifications listener on eventCreated, next to webhooks and Slack.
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
