import { Permissions } from "shared/permissions";
import {
  WATCH_LISTS,
  watchTopics,
  type WatchedEntityType,
} from "shared/validators";
import type { EventInterface } from "shared/types/events/event";
import type { Context } from "back-end/src/models/BaseModel";
import { ProjectModel } from "back-end/src/models/ProjectModel";
import { TeamModel } from "back-end/src/models/TeamModel";
import { getDefinition } from "back-end/src/notifications/registry";
import { deletedItem } from "back-end/src/notifications/itemEvent";
import { persist, route } from "back-end/src/notifications/pipeline";
import type { ItemEvent } from "back-end/src/notifications/types";
import { logger } from "back-end/src/util/logger";
import { getUserPermissions } from "back-end/src/util/organization.util";

// Who watches the item, wants this topic, may still see the item, and didn't
// do it or write it themselves.
export async function watchersToTell(
  ctx: Context,
  event: ItemEvent,
): Promise<string[]> {
  const watchers = await ctx.models.watch.getWatchers(
    WATCH_LISTS[event.entity.type as WatchedEntityType],
    event.entity.id,
  );
  const own = new Set([event.actorId, ...event.drafters]);
  const members = new Set((ctx.org.members ?? []).map((m) => m.id));
  const wanted = watchers.filter(
    (w) =>
      !own.has(w.userId) &&
      members.has(w.userId) &&
      (w.topics ?? watchTopics).includes(event.topic),
  );
  if (!wanted.length) return [];
  // The job's context carries neither.
  const [teams, restricted] = await Promise.all([
    TeamModel.dangerousGetTeamsForOrganization(ctx.org.id),
    ProjectModel.dangerousGetRestrictedProjectIds(ctx.org.id),
  ]);
  return wanted
    .map((w) => w.userId)
    .filter((id) =>
      new Permissions(
        getUserPermissions({ id }, ctx.org, teams, restricted),
      ).canReadMultiProjectResource(event.projects),
    );
}

export async function notifyWatchers(
  ctx: Context,
  event: ItemEvent,
  userIds: string[],
  now: Date = new Date(),
): Promise<void> {
  const def = getDefinition(event.topic);
  if (!def || !userIds.length) return;
  const rows = await persist(
    ctx,
    userIds.map((userId) => ({
      recipient: { type: "user", userId },
      priority: def.priority("watcher"),
      type: def.type,
      entity: event.entity,
      commentId: null,
      eventId: event.id,
      eventDate: event.date,
    })),
    event,
    now,
  );
  await route(ctx, def, event, rows);
}

// Watches outlast the item until its watchers have been told it's gone.
export async function forgetDeletedItem(
  ctx: Context,
  event: EventInterface,
): Promise<void> {
  const item = deletedItem(event);
  if (!item) return;
  await ctx.models.watch
    .removeEntityFromAllWatchers({
      type: WATCH_LISTS[item.type],
      item: item.id,
    })
    .catch((e) => logger.error(e, "Error removing watchers of a deleted item"));
}
