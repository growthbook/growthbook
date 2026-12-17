import { Permissions } from "shared/permissions";
import {
  eventUserPersonId,
  WATCH_LISTS,
  watchedEntityTypeSchema,
  watchTopics,
  type NotificationEntity,
  type WatchTopic,
} from "shared/validators";
import type { EventInterface } from "shared/types/events/event";
import type { Context } from "back-end/src/models/BaseModel";
import { getRevisionSummariesByPairs } from "back-end/src/models/FeatureRevisionModel";
import { ProjectModel } from "back-end/src/models/ProjectModel";
import { TeamModel } from "back-end/src/models/TeamModel";
import { getDefinition } from "back-end/src/notifications/registry";
import { deletedItem } from "back-end/src/notifications/itemEvent";
import { persist, route } from "back-end/src/notifications/pipeline";
import type { ItemEvent } from "back-end/src/notifications/types";
import { logger } from "back-end/src/util/logger";
import { getUserPermissions } from "back-end/src/util/organization.util";

export async function watchersOf(
  ctx: Context,
  { type, id }: NotificationEntity,
  topic: WatchTopic,
): Promise<string[]> {
  const watched = watchedEntityTypeSchema.safeParse(type).data;
  if (!watched) return [];
  const watchers = await ctx.models.watch.getWatchers(WATCH_LISTS[watched], id);
  return watchers
    .filter((w) => (w.topics ?? watchTopics).includes(topic))
    .map((w) => w.userId);
}

// The people who wrote or were asked to review what an event published.
async function participantsIn(
  ctx: Context,
  { entity, version, participants }: ItemEvent,
): Promise<string[]> {
  if (entity.type !== "feature" || version === null) return participants;
  const [revision] = await getRevisionSummariesByPairs(ctx.org.id, [
    { featureId: entity.id, version },
  ]);
  if (!revision) return [];
  return [
    eventUserPersonId(revision.createdBy),
    ...(revision.contributors ?? []),
    ...(revision.requestedReviewers ?? []).map((r) =>
      r.type === "user" ? r.userId : null,
    ),
  ].flatMap((id) => id ?? []);
}

// Who watches the item for this topic, may still see it, and doesn't know
// already: they didn't do it, and a publish has no notification of its own for
// them.
export async function watchersToTell(
  ctx: Context,
  event: ItemEvent,
): Promise<string[]> {
  const watchers = await watchersOf(ctx, event.entity, event.topic);
  if (!watchers.length) return [];
  const members = new Set((ctx.org.members ?? []).map((m) => m.id));
  const told = new Set<string | null>(
    event.topic === "watched.rollout" ? await participantsIn(ctx, event) : [],
  );
  // A refresh that finds a problem isn't the problem's author.
  if (event.says.active !== null) told.add(event.actorId);
  const wanted = watchers.filter((id) => members.has(id) && !told.has(id));
  if (!wanted.length) return [];
  // The job's context carries neither.
  const [teams, restricted] = await Promise.all([
    TeamModel.dangerousGetTeamsForOrganization(ctx.org.id),
    ProjectModel.dangerousGetRestrictedProjectIds(ctx.org.id),
  ]);
  return wanted.filter((id) =>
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
