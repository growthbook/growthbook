import type { Response } from "express";
import type { z } from "zod";
import type {
  ChannelId,
  NotificationEntity,
  NotificationInterface,
  NotificationType,
  PutWatchLevelBody,
  putUserNotificationSettingsBody,
  WatchedEntityType,
} from "shared/validators";
import { recipientKey } from "shared/validators";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { NotFoundError } from "back-end/src/util/errors";
import { refKey } from "back-end/src/notifications/entities";
import { hydrateRefs, loadRowEvents } from "back-end/src/notifications/hydrate";
import {
  listNotifications,
  NOTIFICATION_PAGE,
  parseCursor,
  withActors,
} from "back-end/src/notifications/list";
import {
  BADGE_CAP,
  storedBadgeStands,
  BADGE_WALK,
  badgeCount,
  pairTokens,
  teamCommentIds,
  unpairedTeamRows,
} from "back-end/src/notifications/center";
import { emailStateForUser } from "back-end/src/notifications/channels/email";
import { slackStateForUser } from "back-end/src/notifications/channels/slackDm";
import {
  getChannels,
  getDefinitions,
  typesShownAsWork,
} from "back-end/src/notifications/registry";
import { listNotificationsQuery } from "back-end/src/routers/notifications/notifications.validators";
import {
  changeMutes,
  getWatchLevel,
  setWatchLevel,
} from "back-end/src/services/watching";
import { listWork } from "back-end/src/work/registry";

export async function getNotifications(
  req: AuthRequest<unknown, unknown, z.input<typeof listNotificationsQuery>>,
  res: Response,
) {
  // The middleware checks the query and leaves it as sent.
  const query = listNotificationsQuery.parse(req.query);
  res.status(200).json({
    status: 200,
    ...(await listNotifications(getContextFromReq(req), {
      cursor: parseCursor(query.cursor),
      limit: Math.min(
        Math.max(Number(query.limit) || NOTIFICATION_PAGE, 1),
        NOTIFICATION_PAGE,
      ),
      all: query.view === "all",
      important: query.priority !== "all",
      types: query.types ?? null,
      entityTypes: query.entityTypes ?? null,
      recipients: query.recipients ?? null,
      text: query.q?.trim() ?? "",
      oldestFirst: query.sort === "oldest",
      repeats: query.repeats === "show",
    })),
  });
}

async function countShown(
  context: ReturnType<typeof getContextFromReq>,
  rows: NotificationInterface[],
) {
  const model = context.models.notifications;
  const [events, paired, mentioned] = await Promise.all([
    loadRowEvents(context, rows),
    model.myRowsLike(unpairedTeamRows(rows)),
    model.myMentionedCommentIds(teamCommentIds(rows)),
  ]);
  return badgeCount(
    withActors(rows, events),
    context.userId,
    pairTokens(paired),
    mentioned,
  );
}

// Most polls find nothing changed for me or my teams since the last count,
// and return it from one small read.
export async function getBadge(req: AuthRequest, res: Response) {
  const context = getContextFromReq(req);
  const model = context.models.notifications;
  const recipients = model.myRecipients();
  const states =
    await context.models.notificationBadgeStates.getFor(recipients);
  const versions = Object.fromEntries(
    recipients.map((r) => {
      const key = recipientKey(r);
      return [key, states.get(key)?.version ?? 0];
    }),
  );
  const now = new Date();
  const stored =
    states.get(recipientKey({ type: "user", userId: context.userId }))?.badge ??
    null;
  if (stored && storedBadgeStands(stored, versions, now)) {
    return res.status(200).json({
      status: 200,
      count: stored.count,
      capped: stored.count >= BADGE_CAP,
    });
  }
  const [rows, work] = await Promise.all([
    model.getRelevantRows(BADGE_WALK, typesShownAsWork()),
    listWork(context, BADGE_CAP),
  ]);
  // The bell lists both. A full walk shows as the cap without joining
  // anything: past it, the filters below rarely drop enough to matter, and
  // the list has the rest.
  const count = Math.min(
    BADGE_CAP,
    work.length +
      (rows.length === BADGE_WALK
        ? BADGE_CAP
        : await countShown(context, rows)),
  );
  // Saved with the versions read before counting: a write since leaves them
  // behind, and the next poll counts again.
  await context.models.notificationBadgeStates.dangerousSaveBadge(
    { type: "user", userId: context.userId },
    { count, versions, computedAt: now },
  );
  res.status(200).json({ status: 200, count, capped: count >= BADGE_CAP });
}

export async function postRead(
  req: AuthRequest<unknown, { id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const row = await context.models.notifications.getById(req.params.id);
  if (!row) throw new NotFoundError("Could not find notification");
  await context.models.notifications.markRead(row.id);
  res.status(200).json({ status: 200 });
}

export async function postResolve(
  req: AuthRequest<{ entity: NotificationEntity; type?: NotificationType }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const resolved = await context.models.notifications.markReadAbout(
    req.body.entity,
    req.body.type,
  );
  res.status(200).json({ status: 200, resolved });
}

export async function postReadAll(
  req: AuthRequest<{ important: boolean }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  await context.models.notifications.markAllRead(new Date(), {
    important: req.body.important,
  });
  res.status(200).json({ status: 200 });
}

export async function getWatching(
  req: AuthRequest<unknown, { type: WatchedEntityType; id: string }>,
  res: Response,
) {
  res.status(200).json({
    status: 200,
    ...(await getWatchLevel(getContextFromReq(req), req.params)),
  });
}

export async function putWatching(
  req: AuthRequest<PutWatchLevelBody>,
  res: Response,
) {
  await setWatchLevel(getContextFromReq(req), req.body);
  res.status(200).json({ status: 200 });
}

export async function getSettings(req: AuthRequest, res: Response) {
  const context = getContextFromReq(req);
  const [{ typeChannels, muted, teamAsks, channelsEnabled }, slack, email] =
    await Promise.all([
      context.models.userNotificationSettings.getMine(),
      slackStateForUser(context, context.userId),
      emailStateForUser(context.userId),
    ]);
  const mutedItems = await hydrateRefs(context, muted);
  const enabled: Partial<Record<ChannelId, boolean>> =
    context.org.settings?.notifications?.channelsEnabled ?? {};
  const channels = await Promise.all(
    getChannels().map(async (c) => ({
      id: c.id,
      // A lookup that failed reads as unavailable here. `email` and `slack` say
      // why a channel isn't available.
      available:
        enabled[c.id] !== false &&
        (await c.isAvailable(context, context.userId).catch(() => false)),
    })),
  );
  res.status(200).json({
    status: 200,
    typeChannels,
    muted: muted.map((m) => ({
      ...m,
      name: mutedItems.get(refKey(m))?.name || m.id,
    })),
    teamAsks,
    channelsEnabled,
    email: email.state,
    slack,
    channels,
    types: getDefinitions().map((d) => ({
      type: d.type,
      category: d.type.split(".")[0],
      kind: d.kind,
      defaults: d.defaults,
    })),
  });
}

export async function putSettings(
  req: AuthRequest<z.infer<typeof putUserNotificationSettingsBody>>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const myTeams = new Set(context.models.notifications.myTeamIds());
  const teamAsks = req.body.teamAsks?.filter((t) => myTeams.has(t.teamId));
  await context.models.userNotificationSettings.setMine({
    typeChannels: req.body.typeChannels,
    teamAsks,
    channelsEnabled: req.body.channelsEnabled,
  });
  await changeMutes(context, req.body.muted);
  res.status(200).json({ status: 200 });
}
