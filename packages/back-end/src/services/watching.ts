import {
  WATCH_LISTS,
  watchedEntityTypeSchema,
  type MuteChanges,
  type PutWatchLevelBody,
  type WatchedEntityType,
  type WatchLevel,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { notificationsEnabled } from "back-end/src/notifications/enabled";
import { NotFoundError } from "back-end/src/util/errors";
import { hydrateRefs } from "back-end/src/notifications/hydrate";
import { refKey } from "back-end/src/notifications/entities";

type Item = { type: WatchedEntityType; id: string };

async function assertCanView(context: Context, item: Item) {
  const entity = (await hydrateRefs(context, [item])).get(refKey(item));
  if (!entity?.canView) throw new NotFoundError("Could not find that item");
}

const isItem = (item: Item) => (m: { type: string; id: string }) =>
  m.type === item.type && m.id === item.id;

export async function getWatchLevel(
  context: Context,
  item: Item,
): Promise<{ level: WatchLevel; watcherIds: string[] }> {
  await assertCanView(context, item);
  const [watchers, { muted }] = await Promise.all([
    context.models.watch.getWatchers(WATCH_LISTS[item.type], item.id),
    context.models.userNotificationSettings.getMine(),
  ]);
  const watcherIds = watchers.map((w) => w.userId);
  return {
    level: muted.some(isItem(item))
      ? "muted"
      : watcherIds.includes(context.userId)
        ? "watching"
        : "involved",
    watcherIds,
  };
}

export async function setWatchLevel(
  context: Context,
  { type, id, level, topics }: PutWatchLevelBody,
): Promise<void> {
  const item = { type, id };
  await assertCanView(context, item);
  const mine = { userId: context.userId, type: WATCH_LISTS[type], item: id };
  if (level === "watching") {
    await context.models.watch.upsertWatch(mine);
    await context.models.watch.setTopics(mine, topics ?? null);
  } else {
    await context.models.watch.deleteWatchedByEntity(mine);
  }
  await context.models.userNotificationSettings.changeMutes(
    level === "muted"
      ? { add: [item], remove: [] }
      : { add: [], remove: [item] },
  );
}

// Muting an item stops watching it, wherever it's muted from.
export async function changeMutes(
  context: Context,
  changes: MuteChanges,
): Promise<void> {
  await context.models.userNotificationSettings.changeMutes(changes);
  for (const { type, id } of changes.add) {
    const watched = watchedEntityTypeSchema.safeParse(type).data;
    if (!watched) continue;
    await context.models.watch.deleteWatchedByEntity({
      userId: context.userId,
      type: WATCH_LISTS[watched],
      item: id,
    });
  }
}

// With notifications on, a deleted item's watchers are forgotten once they've
// been told (forgetDeletedItem). Non-fatal: a stale watch must not undo the
// delete.
export async function forgetWatchers(
  context: Context,
  { type, id }: Item,
): Promise<void> {
  if (notificationsEnabled(context)) return;
  await context.models.watch
    .removeEntityFromAllWatchers({ type: WATCH_LISTS[type], item: id })
    .catch((e) => {
      context.logger.error(e, "Error removing watchers of a deleted item");
    });
}

// Creating something is a reason to follow it.
export async function watchCreatedItem(
  context: Context,
  { type, id }: Item,
): Promise<void> {
  if (!context.userId || !notificationsEnabled(context)) return;
  try {
    await context.models.watch.upsertWatch({
      userId: context.userId,
      type: WATCH_LISTS[type],
      item: id,
    });
  } catch (e) {
    context.logger.error(e, "Error watching a new item");
  }
}

// Touching an experiment isn't a reason to follow it, so only the watching
// that came before notifications does this.
export async function watchEditedExperiment(
  context: Context,
  userId: string,
  experimentId: string,
): Promise<void> {
  if (notificationsEnabled(context)) return;
  await context.models.watch.upsertWatch({
    userId,
    type: "experiments",
    item: experimentId,
  });
}
