import {
  isInReviewCycle,
  teamMembersLookup,
  uniqueReviewerRefs,
} from "shared/enterprise";
import { recipientKey, toRecipient } from "shared/validators";
import type {
  ChannelId,
  NotificationEntity,
  NotificationInterface,
  NotificationPriority,
  NotificationRecipient,
  NotificationType,
  ReviewerRef,
  UserNotificationSettingsInterface,
} from "shared/validators";
import type { Document, Filter } from "mongodb";
import type { Context } from "back-end/src/models/BaseModel";
import {
  notClosedAfter,
  stateNewerThan,
  type RowDraft,
} from "back-end/src/notifications/rowQueries";
import { getAgendaInstance } from "back-end/src/services/queueing";
import { logger } from "back-end/src/util/logger";
import { promiseAllChunks } from "back-end/src/util/promise";
import {
  getDefinitions,
  getFactory,
  kindOf,
  typesShownAsWork,
} from "back-end/src/notifications/registry";
import { countRow, upsertedIndexes } from "back-end/src/notifications/metrics";
import { loadRowEvents } from "back-end/src/notifications/hydrate";
import {
  answerSince,
  askStillOpen,
  newlyMentioned,
  reasonFor,
} from "back-end/src/notifications/definitions/reviews.shared";
import { isOldNews, settledSince } from "back-end/src/notifications/readSettle";
import {
  entityFilter,
  foldFilter,
  foldKey,
  refKey,
  type FoldFields,
} from "back-end/src/notifications/entities";
import type {
  Hydrated,
  NotificationDefinition,
  RevisionEvent,
  RowMatch,
} from "back-end/src/notifications/types";

export const NOTIFICATION_SEND_JOB = "notificationSend";

// A member also named directly is collapsed against the team row at read time.
export function normalizeRecipients(
  candidates: NotificationRecipient[],
  actorId: string | null,
): NotificationRecipient[] {
  return uniqueReviewerRefs(
    candidates.filter((c) => c.type !== "user" || c.userId !== actorId),
  );
}

export function buildRows(
  event: RevisionEvent,
  def: NotificationDefinition,
): RowDraft[] {
  return normalizeRecipients(def.recipients(event), event.actorId).map(
    (recipient) => ({
      recipient,
      priority: def.priority(reasonFor(def.type, event, recipient)),
      type: def.type,
      entity: event.entity,
      commentId: def.perComment ? event.commentId : null,
      eventId: event.id,
      eventDate: event.date,
    }),
  );
}

function reviewerRecipients(
  event: Pick<RevisionEvent, "actorId" | "fulfilledTeamIds">,
): ReviewerRef[] {
  return [
    ...(event.actorId
      ? [{ type: "user" as const, userId: event.actorId }]
      : []),
    ...event.fulfilledTeamIds.map((teamId) => ({
      type: "team" as const,
      teamId,
    })),
  ];
}

function recipientsFor(event: RevisionEvent, match: RowMatch): ReviewerRef[] {
  if (match === "removed") return event.removed;
  if (match === "mentioned") return newlyMentioned(event);
  return reviewerRecipients(event);
}

export function ruleFilter(
  def: Pick<NotificationDefinition, "type">,
  event: RevisionEvent,
  match: Exclude<RowMatch, "note">,
): Record<string, unknown> | null {
  const base = { type: def.type, ...entityFilter(event.entity) };
  if (match === "entity") return base;
  if (match === "comment") {
    return event.commentId ? { ...base, commentId: event.commentId } : null;
  }
  if (match === "mentioned" && !event.commentId) return null;
  const refs = recipientsFor(event, match);
  return refs.length
    ? {
        ...base,
        ...(match === "mentioned" ? { commentId: event.commentId } : {}),
        recipient: { $in: refs.map(toRecipient) },
      }
    : null;
}

// Pinned to the matched event, so a verdict that folds in before the write keeps its own note.
async function rowFilter(
  ctx: Context,
  def: Pick<NotificationDefinition, "type">,
  event: RevisionEvent,
  match: RowMatch,
): Promise<Record<string, unknown> | null> {
  if (match !== "note") return ruleFilter(def, event, match);
  if (!event.commentId) return null;
  const rows = await ctx.models.notifications.dangerousFind({
    type: def.type,
    ...entityFilter(event.entity),
  });
  const decided = await loadRowEvents(
    ctx,
    rows.map((r) => ({ eventId: r.eventId })),
  );
  const hits = rows.filter(
    (r) => decided.get(r.eventId)?.commentId === event.commentId,
  );
  return hits.length
    ? {
        type: def.type,
        $or: hits.map((r) => ({ id: r.id, eventId: r.eventId })),
      }
    : null;
}

// Idempotent for retried events; dated, so a row a newer event decided keeps its state.
export async function applyRules(
  ctx: Context,
  defs: NotificationDefinition[],
  event: RevisionEvent,
  now: Date = new Date(),
): Promise<void> {
  const model = ctx.models.notifications;
  const hits = <R extends { events: string[] }>(rules: R[] | undefined) =>
    (rules ?? []).filter((r) => r.events.includes(event.name));
  for (const def of defs) {
    for (const rule of hits(def.closesOn)) {
      const filter = await rowFilter(ctx, def, event, rule.match);
      if (filter) await model.dangerousClose(filter, now, event.date);
    }
    for (const rule of hits(def.removesOn)) {
      const filter = await rowFilter(ctx, def, event, rule.match);
      if (filter) await model.dangerousRemove(filter);
    }
    for (const rule of hits(def.updatesOn)) {
      const filter = await rowFilter(ctx, def, event, rule.match);
      if (filter) await model.dangerousPointAt(filter, event, now);
    }
    for (const rule of hits(def.reopensOn)) {
      const recipients = recipientsFor(event, rule.match);
      if (recipients.length) {
        await reopen(ctx, def, event, recipients, now);
      }
    }
  }
}

// Review requests stay: they follow the draft, which may be the one that unarchives it.
export async function settleOldNews(
  ctx: Context,
  event: RevisionEvent,
  now: Date = new Date(),
): Promise<void> {
  const factory = getFactory(event.entity.type);
  if (!factory) return;
  const model = ctx.models.notifications;
  let live: Hydrated | undefined;
  try {
    live = (await factory.loadMany(ctx, [event.entity])).get(
      refKey(event.entity),
    );
  } catch (e) {
    logger.error(e, "notifications: could not check for old news");
    return;
  }
  if (event.verb === "published" && live?.archived) {
    await model.dangerousClose(
      {
        "entity.type": event.entity.type,
        "entity.id": event.entity.id,
        type: { $nin: typesShownAsWork() },
        eventId: { $ne: event.id },
      },
      now,
      event.date,
    );
  }
  const rows = await model.dangerousFind({
    type: {
      $in: getDefinitions()
        .filter((d) => d.stillNews)
        .map((d) => d.type),
    },
    ...entityFilter(event.entity),
    open: true,
  });
  const events = await loadRowEvents(ctx, rows);
  await model.dangerousSettle(
    rows.filter((r) =>
      isOldNews(
        { type: r.type, actorId: events.get(r.eventId)?.actorId ?? null },
        live,
      ),
    ),
    now,
  );
}

// An ask dismissed or commented on has no event of its own, so its rows close here.
export async function closeAnsweredAsks(
  ctx: Context,
  entity: NotificationEntity,
  recipients: ReviewerRef[],
  date: Date,
): Promise<void> {
  if (!recipients.length) return;
  await ctx.models.notificationBadgeStates.dangerousBump(
    recipients.map(toRecipient),
  );
  const type: NotificationType = "reviews.requested";
  await ctx.models.notifications.dangerousClose(
    {
      type,
      ...entityFilter(entity),
      recipient: { $in: recipients.map(toRecipient) },
    },
    new Date(),
    date,
  );
}

export function reopenRecipients(
  recipients: ReviewerRef[],
  hydrated: Hydrated | undefined,
): ReviewerRef[] {
  if (!hydrated?.exists) return [];
  if (hydrated.status !== undefined && !isInReviewCycle(hydrated.status))
    return [];
  const asks = hydrated.asks;
  const fulfilled = new Set(hydrated.fulfilledTeams ?? []);
  return recipients.filter(
    (r) =>
      askStillOpen(r, asks) && (r.type !== "team" || !fulfilled.has(r.teamId)),
  );
}

// A recipient with an open row is left alone: the fold index allows only one.
export function rowsToReopen(
  rows: Pick<
    NotificationInterface,
    "id" | "recipient" | "type" | "open" | "resolvedAt" | "dateCreated"
  >[],
  recipients: ReviewerRef[],
): string[] {
  return recipients.flatMap((p) => {
    const key = recipientKey(p);
    const theirs = rows.filter((r) => recipientKey(r.recipient) === key);
    if (theirs.some((r) => r.open)) return [];
    const latest = theirs
      .filter((r) => kindOf(r.type) === "action" && r.resolvedAt !== null)
      .sort((a, b) => b.dateCreated.getTime() - a.dateCreated.getTime())[0];
    return latest ? [latest.id] : [];
  });
}

// Open asks are dated too: the withdrawn verdict, handled later, must not close them.
export async function reopen(
  ctx: Context,
  def: Pick<NotificationDefinition, "type">,
  event: Pick<RevisionEvent, "entity" | "date">,
  candidates: ReviewerRef[],
  now: Date = new Date(),
): Promise<number> {
  const factory = getFactory(event.entity.type);
  if (!factory) return 0;
  const loaded = await factory.loadMany(ctx, [event.entity]);
  const recipients = reopenRecipients(
    candidates,
    loaded.get(refKey(event.entity)),
  );
  if (!recipients.length) return 0;
  const model = ctx.models.notifications;
  const rows = await model.dangerousFind({
    type: def.type,
    ...entityFilter(event.entity),
    recipient: { $in: recipients.map(toRecipient) },
  });
  await model.dangerousHoldOpen(
    rows.filter((r) => r.open).map((r) => r.id),
    event.date,
    now,
  );
  return model.dangerousReopen(rowsToReopen(rows, recipients), now, event.date);
}

// An ask only a verdict answered is kept closed, so a withdrawal can reopen it.
export async function openDrafts(
  ctx: Context,
  def: Pick<NotificationDefinition, "stillOpen" | "reopensOn">,
  event: Pick<RevisionEvent, "entity" | "date">,
  drafts: RowDraft[],
): Promise<RowDraft[]> {
  const factory = getFactory(event.entity.type);
  if (!def.stillOpen || !factory || !drafts.length) return drafts;
  const loaded = await factory.loadMany(ctx, [event.entity]);
  const live = loaded.get(refKey(event.entity)) ?? {
    name: "",
    exists: false,
    canView: false,
  };
  const membersOf = teamMembersLookup(ctx.org);
  const settled = (d: RowDraft, state: Hydrated) =>
    settledSince(def, d.recipient, event.date, state, membersOf);
  return drafts.flatMap((d) => {
    if (!settled(d, live)) return [d];
    const answer =
      def.reopensOn?.length && !settled(d, { ...live, verdicts: [] })
        ? answerSince(d.recipient, live.verdicts, membersOf, event.date)
        : null;
    return answer ? [{ ...d, answer }] : [];
  });
}

// A verdict can be withdrawn between openDrafts' read and the write, so check again after it.
export async function reopenUnanswered(
  ctx: Context,
  def: Pick<NotificationDefinition, "type" | "stillOpen" | "reopensOn">,
  event: Pick<RevisionEvent, "id" | "entity" | "date">,
  now: Date = new Date(),
): Promise<void> {
  if (!def.stillOpen || !def.reopensOn?.length) return;
  const closed = await ctx.models.notifications.dangerousFind({
    eventId: event.id,
    type: def.type,
    open: false,
  });
  if (!closed.length) return;
  const readAt = new Date();
  const drafts = closed.map((r) => ({
    recipient: r.recipient,
    priority: r.priority,
    type: r.type,
    entity: r.entity,
    commentId: r.commentId,
    eventId: r.eventId,
    eventDate: r.eventDate ?? event.date,
  }));
  const unanswered = (await openDrafts(ctx, def, event, drafts)).filter(
    (d) => !d.answer,
  );
  if (!unanswered.length) return;
  await reopen(
    ctx,
    def,
    { entity: event.entity, date: readAt },
    unanswered.map((d) => d.recipient),
    now,
  );
}

// Indexes of ops that lost an insert race on the partial-unique fold index.
export function duplicateKeyOpIndexes(err: unknown): number[] {
  if (!err || typeof err !== "object") return [];
  const writeErrors = (err as { writeErrors?: unknown }).writeErrors;
  const list = Array.isArray(writeErrors)
    ? writeErrors
    : writeErrors
      ? [writeErrors]
      : [];
  return list
    .map(
      (e) =>
        e as {
          code?: number;
          index?: number;
          err?: { code?: number; index?: number };
        },
    )
    .map((e) => ({
      code: e.code ?? e.err?.code,
      index: e.index ?? e.err?.index,
    }))
    .filter(
      (e): e is { code: number; index: number } =>
        e.code === 11000 && typeof e.index === "number",
    )
    .map((e) => e.index);
}

const draftKey = (
  r: Pick<RowDraft, "recipient" | "type" | "entity" | "commentId">,
) => `${recipientKey(r.recipient)}|${foldKey(r)}`;

// An older event must not open a new row beside one a newer event settled.
export function supersededFilter(
  drafts: FoldFields[],
  date: Date,
): Filter<Document> {
  return { open: false, $and: [stateNewerThan(date), foldFilter(drafts)] };
}

// Drafts in foldOps' op order: op 2i inserts draft i, op 2i+1 folds it.
const draftOfOp = (opIndex: number) => Math.floor(opIndex / 2);

// A row closed on read still stands, so a retried event still routes it.
export async function persist(
  ctx: Context,
  drafts: RowDraft[],
  event: Pick<RevisionEvent, "id" | "date">,
  now: Date = new Date(),
): Promise<NotificationInterface[]> {
  if (!drafts.length) return [];
  const model = ctx.models.notifications;
  const done = new Set(
    (await model.dangerousFind({ eventId: event.id })).map(draftKey),
  );
  const pending = drafts.filter((d) => !done.has(draftKey(d)));
  const superseded = pending.length
    ? new Set(
        (await model.dangerousFind(supersededFilter(pending, event.date))).map(
          draftKey,
        ),
      )
    : new Set<string>();
  const unsettled = pending.filter((d) => !superseded.has(draftKey(d)));
  const answered = unsettled.flatMap((d) =>
    d.answer ? [{ ...d, answer: d.answer }] : [],
  );
  // An open row already stands for the ask; the verdict closes that one.
  const standing = answered.length
    ? new Set(
        (
          await model.dangerousFind({ open: true, ...foldFilter(answered) })
        ).map(draftKey),
      )
    : new Set<string>();
  await model.dangerousInsertSettled(
    answered.filter((d) => !standing.has(draftKey(d))),
    now,
  );
  const fresh = unsettled.filter((d) => !d.answer);
  let inserted: Set<number> = new Set();
  if (fresh.length) {
    try {
      inserted =
        upsertedIndexes(await model.dangerousFold(fresh, now)) ?? inserted;
    } catch (e) {
      const lost = duplicateKeyOpIndexes(e);
      if (!lost.length) throw e;
      inserted =
        upsertedIndexes((e as { result?: unknown }).result) ?? inserted;
      // A concurrent writer inserted the open row first; the retry folds into it.
      await model.dangerousFold(
        [...new Set(lost.map(draftOfOp))].map((i) => fresh[i]),
        now,
      );
    }
  }
  const created = new Set(
    [...inserted].map((op) => draftKey(fresh[draftOfOp(op)])),
  );
  const freshKeys = new Set(fresh.map(draftKey));
  const wanted = new Set(drafts.map(draftKey));
  const rows = (
    await model.dangerousFind({
      eventId: event.id,
      $and: [foldFilter(drafts), notClosedAfter(event.date)],
    })
  ).filter((r) => wanted.has(draftKey(r)));
  rows
    .filter((r) => freshKeys.has(draftKey(r)))
    .forEach((r) =>
      countRow(
        r.type,
        kindOf(r.type),
        created.has(draftKey(r)) ? "created" : "folded",
      ),
    );
  return rows;
}

type ChannelSwitches = Partial<Record<ChannelId, boolean>>;

type PushSettings = Pick<
  UserNotificationSettingsInterface,
  "typeChannels" | "muted" | "teamAsks"
> &
  Partial<Pick<UserNotificationSettingsInterface, "channelsEnabled">>;

const NO_SETTINGS: PushSettings = { typeChannels: [], muted: [], teamAsks: [] };

function switchedOn(
  c: ChannelId,
  orgEnabled: ChannelSwitches,
  userEnabled: ChannelSwitches,
) {
  return c !== "in-app" && orgEnabled[c] !== false && userEnabled[c] !== false;
}

export function isMuted(
  muted: PushSettings["muted"],
  entity: NotificationEntity,
): boolean {
  return muted.some((m) => m.type === entity.type && m.id === entity.id);
}

// An ask through a team uses only that team's opt-in; a team's news needs both choices.
export function pushChannelsFor({
  settings,
  defaults,
  type,
  priority,
  entity,
  viaTeamId = null,
  orgEnabled,
}: {
  settings: PushSettings;
  defaults: ChannelSwitches;
  type: string;
  priority: NotificationPriority;
  entity: NotificationEntity;
  viaTeamId?: string | null;
  orgEnabled: ChannelSwitches;
}): ChannelId[] {
  if (isMuted(settings.muted, entity)) return [];
  const forType = settings.typeChannels.find(
    (t) => t.type === type && t.priority === priority,
  );
  let chosen = forType
    ? forType.channels
    : (Object.entries(defaults) as [ChannelId, boolean][])
        .filter(([, on]) => on)
        .map(([id]) => id);
  if (viaTeamId !== null) {
    const forTeam =
      settings.teamAsks.find((t) => t.teamId === viaTeamId)?.channels ?? [];
    chosen =
      kindOf(type) === "action"
        ? forTeam
        : forTeam.filter((c) => chosen.includes(c));
  }
  const userEnabled = settings.channelsEnabled ?? {};
  return [...new Set(chosen)].filter((c) =>
    switchedOn(c, orgEnabled, userEnabled),
  );
}

const ENQUEUE_AT_ONCE = 10;

type SendPlan = { rowId: string; userId: string; channel: ChannelId };

type OrgMembers = { members?: { id: string; teams?: string[] }[] };

export function currentTeamIds(
  org: OrgMembers,
  userId: string,
): string[] | null {
  const member = (org.members ?? []).find((m) => m.id === userId);
  return member ? (member.teams ?? []) : null;
}

// Asked when planning and again when sending, since choices and membership change meanwhile.
export function rowPushChannels({
  row,
  userId,
  teamIds,
  def,
  settings,
  orgEnabled,
}: {
  row: Pick<
    NotificationInterface,
    "recipient" | "type" | "priority" | "entity"
  >;
  userId: string;
  teamIds: string[] | null;
  def: Pick<NotificationDefinition, "defaults">;
  settings: PushSettings | null;
  orgEnabled: ChannelSwitches;
}): ChannelId[] {
  const { recipient } = row;
  if (teamIds === null) return [];
  if (recipient.type === "user" && recipient.userId !== userId) return [];
  if (recipient.type === "team" && !teamIds.includes(recipient.teamId)) {
    return [];
  }
  return pushChannelsFor({
    settings: settings ?? NO_SETTINGS,
    defaults: def.defaults,
    type: row.type,
    priority: row.priority,
    entity: row.entity,
    viaTeamId: recipient.type === "team" ? recipient.teamId : null,
    orgEnabled,
  });
}

export function planSends({
  rows,
  def,
  settingsByUser,
  teamOptIns,
  orgEnabled,
  actorUserId,
  org,
}: {
  rows: NotificationInterface[];
  def: NotificationDefinition;
  settingsByUser: Map<string, PushSettings>;
  teamOptIns: Map<string, string[]>;
  orgEnabled: ChannelSwitches;
  actorUserId: string | null;
  org: OrgMembers;
}): SendPlan[] {
  // Their own ask wins over a team's, which they may leave or a teammate may answer first.
  const plans = new Map<string, SendPlan & { direct: boolean }>();
  for (const row of rows) {
    const direct = row.recipient.type === "user";
    const userIds =
      row.recipient.type === "user"
        ? [row.recipient.userId]
        : (teamOptIns.get(row.recipient.teamId) ?? []).filter(
            (userId) => userId !== actorUserId,
          );
    for (const userId of userIds) {
      const channels = rowPushChannels({
        row,
        userId,
        teamIds: currentTeamIds(org, userId),
        def,
        settings: settingsByUser.get(userId) ?? null,
        orgEnabled,
      });
      for (const channel of channels) {
        const key = `${userId}|${channel}`;
        const prior = plans.get(key);
        if (!prior || (direct && !prior.direct)) {
          plans.set(key, { rowId: row.id, userId, channel, direct });
        }
      }
    }
  }
  return [...plans.values()].map(({ rowId, userId, channel }) => ({
    rowId,
    userId,
    channel,
  }));
}

export type NotificationSendJobData = {
  organization: string;
  rowId: string;
  userId: string;
  channel: ChannelId;
  eventId: string;
  attempt: number;
};

export async function route(
  ctx: Context,
  def: NotificationDefinition,
  event: Pick<RevisionEvent, "id" | "actorId">,
  rows: NotificationInterface[],
): Promise<SendPlan[]> {
  if (!rows.length) return [];
  const teamIds = rows.flatMap((r) =>
    r.recipient.type === "team" ? [r.recipient.teamId] : [],
  );
  const directUserIds = rows.flatMap((r) =>
    r.recipient.type === "user" ? [r.recipient.userId] : [],
  );
  const optedIn = teamIds.length
    ? await ctx.models.userNotificationSettings.dangerousGetTeamOptIns(teamIds)
    : [];
  const teamOptIns = new Map<string, string[]>();
  for (const s of optedIn) {
    for (const teamId of teamIds) {
      if (s.teamAsks.some((t) => t.teamId === teamId && t.channels.length)) {
        teamOptIns.set(teamId, [...(teamOptIns.get(teamId) ?? []), s.userId]);
      }
    }
  }
  const settings =
    await ctx.models.userNotificationSettings.dangerousGetForUsers([
      ...new Set([...directUserIds, ...optedIn.map((s) => s.userId)]),
    ]);
  const plans = planSends({
    rows,
    def,
    settingsByUser: new Map(settings.map((s) => [s.userId, s])),
    teamOptIns,
    orgEnabled: ctx.org.settings?.notifications?.channelsEnabled ?? {},
    actorUserId: event.actorId,
    org: ctx.org,
  });

  const agenda = getAgendaInstance();
  const failures: unknown[] = [];
  await promiseAllChunks(
    plans.map((plan) => async () => {
      try {
        const job = agenda.create<NotificationSendJobData>(
          NOTIFICATION_SEND_JOB,
          {
            organization: ctx.org.id,
            ...plan,
            eventId: event.id,
            attempt: 0,
          },
        );
        // Keyed on the event, not the row: a folded re-request still pushes, a retry never pushes twice.
        job.unique(
          {
            "data.organization": ctx.org.id,
            "data.userId": plan.userId,
            "data.channel": plan.channel,
            "data.eventId": event.id,
          },
          { insertOnly: true },
        );
        job.schedule(new Date());
        await job.save();
      } catch (e) {
        logger.error(
          { err: e, ...plan },
          "notifications: failed to enqueue send",
        );
        failures.push(e);
      }
    }),
    ENQUEUE_AT_ONCE,
  );
  // Thrown after every send was tried, so the event is retried.
  if (failures.length) throw failures[0];
  return plans;
}
