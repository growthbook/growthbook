import type { Response } from "express";
import type { z } from "zod";
import type {
  ChannelId,
  NotificationEntity,
  NotificationInterface,
  putUserNotificationSettingsBody,
} from "shared/validators";
import { recipientKey } from "shared/validators";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { NotFoundError } from "back-end/src/util/errors";
import { refKey } from "back-end/src/notifications/entities";
import {
  absoluteUrl,
  eventActor,
  hydrateRefs,
  loadRowEvents,
  renderRow,
  rowRefs,
  shownEventId,
} from "back-end/src/notifications/hydrate";
import { settleLazily } from "back-end/src/notifications/readSettle";
import { plainDetail } from "back-end/src/notifications/mentions";
import {
  BADGE_CAP,
  storedBadgeStands,
  BADGE_LIMIT,
  BADGE_WALK,
  badgeCount,
  collapseRepeats,
  hideMentionedComments,
  isUnread,
  pairTokens,
  teamCommentIds,
  unpairedTeamRows,
  visibleRows,
  withOpenAsks,
} from "back-end/src/notifications/center";
import { reasonFor } from "back-end/src/notifications/definitions/reviews.shared";
import { slackStateForUser } from "back-end/src/notifications/channels/slackDm";
import {
  getChannels,
  getDefinitions,
  kindOf,
  typesClosedByRead,
  typesOfKind,
} from "back-end/src/notifications/registry";
import type { RevisionEvent } from "back-end/src/notifications/types";

const PAGE = 30;

function parseCursor(raw: string | undefined) {
  if (!raw) return null;
  const [date, id] = raw.split("_ntf_");
  const dateCreated = new Date(Number(date));
  if (!id || isNaN(dateCreated.getTime())) return null;
  return { dateCreated, id: `ntf_${id}` };
}

function withActors<T extends NotificationInterface>(
  rows: T[],
  events: Map<string, RevisionEvent>,
) {
  return rows.map((row) => {
    const event = events.get(shownEventId(row)) ?? null;
    const actor = event ? eventActor(event.actor) : null;
    return {
      row,
      event,
      ...row,
      actorId: actor?.type === "user" ? actor.id : null,
    };
  });
}

const relevantTo = (userId: string) => ({
  userId,
  askTypes: typesOfKind("action"),
});

export async function getNotifications(
  req: AuthRequest<
    unknown,
    unknown,
    { cursor?: string; limit?: string; view?: "relevant" | "all" }
  >,
  res: Response,
) {
  const context = getContextFromReq(req);
  const model = context.models.notifications;
  const limit = Math.min(Math.max(Number(req.query.limit) || PAGE, 1), PAGE);
  const cursor = parseCursor(req.query.cursor);
  const all = req.query.view === "all";
  const [recent, openAsks] = await Promise.all([
    model.getPage({
      cursor,
      limit,
      relevantTo: all ? null : relevantTo(context.userId),
    }),
    model.getOpenRows(typesOfKind("action"), BADGE_LIMIT),
  ]);
  const page = withOpenAsks(openAsks, recent, cursor === null);
  const [events, paired, mentioned] = await Promise.all([
    loadRowEvents(context, page),
    model.myRowsLike(unpairedTeamRows(page)),
    model.myMentionedCommentIds(teamCommentIds(page)),
  ]);
  const shown = hideMentionedComments(
    visibleRows(withActors(page, events), context.userId, pairTokens(paired)),
    mentioned,
  );
  const hydrated = await hydrateRefs(
    context,
    shown.flatMap((i) => rowRefs(i.row, i.event)),
  );
  const settled = settleLazily(
    context,
    shown.map((i) => i.row),
    hydrated,
  );
  const items = collapseRepeats(
    all ? shown : shown.filter((i) => !settled.has(i.row.id)),
  );

  const last = recent[recent.length - 1];
  res.status(200).json({
    status: 200,
    notifications: items.map(({ row, event }) => {
      const {
        rendered,
        path,
        actor,
        context: draft,
      } = renderRow(row, event, hydrated);
      const resolved = settled.has(row.id);
      return {
        id: row.id,
        type: row.type,
        kind: kindOf(row.type),
        reason: reasonFor(row.type, event, row.recipient),
        recipient: row.recipient,
        target: row.entity,
        anchor: event?.anchor ?? null,
        detail: plainDetail(rendered.detail),
        open: resolved ? false : row.open,
        resolvedAt: resolved ? new Date() : row.resolvedAt,
        unread: isUnread(row, context.userId),
        dateCreated: row.dateCreated,
        actor,
        title: rendered.title,
        sentence: rendered.sentence ?? null,
        body: rendered.body ?? null,
        icon: rendered.icon,
        url: absoluteUrl(path),
        state: hydrated.get(refKey(row.entity))?.status ?? null,
        context: draft ? { title: draft.title, version: draft.version } : null,
      };
    }),
    nextCursor:
      recent.length === limit && last
        ? `${last.dateCreated.getTime()}_${last.id}`
        : null,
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
  const rows = await model.getRelevantRows(
    relevantTo(context.userId),
    BADGE_WALK,
  );
  // A full walk shows as the cap without joining anything: past it, the
  // filters below rarely drop enough to matter, and the list has the rest.
  const count =
    rows.length === BADGE_WALK
      ? BADGE_CAP
      : Math.min(BADGE_CAP, await countShown(context, rows));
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
  await context.models.notifications.markRead(row.id, typesClosedByRead());
  res.status(200).json({ status: 200 });
}

export async function postResolve(
  req: AuthRequest<{ entity: NotificationEntity }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const resolved = await context.models.notifications.markReadAbout(
    req.body.entity,
    typesClosedByRead(),
  );
  res.status(200).json({ status: 200, resolved });
}

export async function postReadAll(req: AuthRequest, res: Response) {
  const context = getContextFromReq(req);
  await context.models.notifications.markAllRead(
    new Date(),
    typesClosedByRead(),
  );
  res.status(200).json({ status: 200 });
}

export async function getSettings(req: AuthRequest, res: Response) {
  const context = getContextFromReq(req);
  const [{ typeChannels, muted, teamAsks, channelsEnabled }, slack] =
    await Promise.all([
      context.models.userNotificationSettings.getMine(),
      slackStateForUser(context, context.userId),
    ]);
  const enabled: Partial<Record<ChannelId, boolean>> =
    context.org.settings?.notifications?.channelsEnabled ?? {};
  const channels = await Promise.all(
    getChannels().map(async (c) => ({
      id: c.id,
      // A lookup that failed reads as unavailable here; `slack` says why.
      available:
        enabled[c.id] !== false &&
        (await c.isAvailable(context, context.userId).catch(() => false)),
    })),
  );
  res.status(200).json({
    status: 200,
    typeChannels,
    muted,
    teamAsks,
    channelsEnabled,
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
    muted: req.body.muted,
    teamAsks,
    channelsEnabled: req.body.channelsEnabled,
  });
  res.status(200).json({ status: 200 });
}
