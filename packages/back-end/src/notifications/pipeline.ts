import { isInReviewCycle, teamMembersLookup } from "shared/enterprise";
import { recipientKey, toRecipient } from "shared/validators";
import type {
  ChannelId,
  NotificationEntity,
  NotificationInterface,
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
import {
  getDefinitions,
  getFactory,
  kindOf,
  typesShownAsWork,
} from "back-end/src/notifications/registry";
import { countRow, upsertedIndexes } from "back-end/src/notifications/metrics";
import {
  asRevisionEvent,
  loadRowEvents,
} from "back-end/src/notifications/hydrate";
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
  NotificationEvent,
  RevisionEvent,
  RowMatch,
} from "back-end/src/notifications/types";

export const NOTIFICATION_SEND_JOB = "notificationSend";

// Teams stay teams; a member named directly is collapsed against the team row
// at read time, since the rest of the team needs it.
export function normalizeRecipients(
  candidates: NotificationRecipient[],
  actorId: string | null,
): NotificationRecipient[] {
  const seen = new Map<string, NotificationRecipient>();
  for (const c of candidates) {
    if (c.type === "user" && c.userId === actorId) continue;
    const key = recipientKey(c);
    if (!seen.has(key)) seen.set(key, toRecipient(c));
  }
  return [...seen.values()];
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

export function reviewerRecipients(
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

// ruleFilter, and for "note" the rows whose event carries the event's comment:
// one verdict row per draft shows the latest verdict's note. Each row is pinned
// to the event it was matched on, so a verdict that folds in before the write
// keeps its own note.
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
    (r) =>
      asRevisionEvent(decided.get(r.eventId) ?? null)?.commentId ===
      event.commentId,
  );
  return hits.length
    ? {
        type: def.type,
        $or: hits.map((r) => ({ id: r.id, eventId: r.eventId })),
      }
    : null;
}

// Each rule is idempotent, so a retried event changes nothing twice, and each
// but a removal is dated: a row a newer event decided keeps its state.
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

// Settles what this event made old news: a withdrawn approval, a withdrawal
// that other reviews have made up for, and everything else about an entity the
// event archived. Review requests stay: they follow the draft, which may be the
// one that unarchives it. A lookup that fails leaves it to the next read.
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
        // The archive itself is still news to whoever watches it.
        type: { $nin: [...typesShownAsWork(), "watched.lifecycle"] },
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
  await model.dangerousSettleByIds(
    rows
      .filter((r) =>
        isOldNews(
          { type: r.type, actorId: events.get(r.eventId)?.actorId ?? null },
          live,
        ),
      )
      .map((r) => r.id),
    now,
  );
}

// An ask answered without a verdict (dismissed, or commented on) has no event
// of its own; its rows close here, and stillOpen settles any that land later.
export async function closeAnsweredAsks(
  ctx: Context,
  entity: NotificationEntity,
  recipients: ReviewerRef[],
  date: Date,
): Promise<void> {
  if (!recipients.length) return;
  // Their review is no longer owed (back-end/src/work).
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

// Only asks that still stand: in review, not withdrawn or answered, and for a
// team not fulfilled by another member.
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

// A recipient with an open row already is left alone: the fold index allows
// only one.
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

// An ask the event finds still open is dated too: the verdict it withdraws,
// handled later, must not close it.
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

// Drops the asks an event after this one already settled (see stillOpen).
// That event found no row to close or date: this one is a retry, or ran late.
// An ask that only a verdict answered is kept, closed at that verdict, when
// the definition can reopen it. A failed lookup throws, so the event runs again.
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

// The verdict behind a closed ask can be withdrawn before the withdrawal can
// find its row: after openDrafts read it and before the write, or before a
// retry of this event. So after the write every closed row of this event is
// read again, and an ask that no verdict answers now reopens. Only for asks
// that can reopen.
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

// Settled rows of these fold keys whose state a newer event decided: an older
// event must not open a new row beside them.
export function supersededFilter(
  drafts: FoldFields[],
  date: Date,
): Filter<Document> {
  return { open: false, $and: [stateNewerThan(date), foldFilter(drafts)] };
}

// Drafts in foldOps' op order: op 2i inserts draft i, op 2i+1 folds it.
const draftOfOp = (opIndex: number) => Math.floor(opIndex / 2);

// Writes or folds the drafts in one bulk write, then returns the rows this
// event wrote that no later event closed: a row closed on read still stands,
// so a retried event still routes it. A row this event already wrote is
// skipped, so a retried event writes nothing twice and only re-routes. An
// event older than the one that decided a row changes nothing: the fold is
// guarded on eventDate, and a row closed after a newer event is not opened
// again by an older one.
export async function persist(
  ctx: Context,
  drafts: RowDraft[],
  event: Pick<RevisionEvent, "id" | "date">,
  now: Date = new Date(),
): Promise<NotificationInterface[]> {
  if (!drafts.length) return [];
  const model = ctx.models.notifications;
  const done = new Set(
    (await model.dangerousFindEventRows(event.id)).map(draftKey),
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
  // An open row already stands for the ask: the verdict closes that one.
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

export type PushSettings = Pick<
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

// In order: a muted entity pushes nothing; an ask through a team uses that
// team's opt-in; otherwise the user's choice for the type; otherwise the
// type's defaults. The org's and the user's channel switches filter every step.
export function pushChannelsFor({
  settings,
  defaults,
  type,
  entity,
  viaTeamId = null,
  orgEnabled,
}: {
  settings: PushSettings;
  defaults: ChannelSwitches;
  type: string;
  entity: NotificationEntity;
  viaTeamId?: string | null;
  orgEnabled: ChannelSwitches;
}): ChannelId[] {
  if (isMuted(settings.muted, entity)) return [];
  let chosen: ChannelId[];
  if (viaTeamId !== null) {
    chosen =
      settings.teamAsks.find((t) => t.teamId === viaTeamId)?.channels ?? [];
  } else {
    const forType = settings.typeChannels.find((t) => t.type === type);
    chosen = forType
      ? forType.channels
      : (Object.entries(defaults) as [ChannelId, boolean][])
          .filter(([, on]) => on)
          .map(([id]) => id);
  }
  const userEnabled = settings.channelsEnabled ?? {};
  return [...new Set(chosen)].filter((c) =>
    switchedOn(c, orgEnabled, userEnabled),
  );
}

export type SendPlan = { rowId: string; userId: string; channel: ChannelId };

type OrgMembers = { members?: { id: string; teams?: string[] }[] };

export function currentTeamIds(
  org: OrgMembers,
  userId: string,
): string[] | null {
  const member = (org.members ?? []).find((m) => m.id === userId);
  return member ? (member.teams ?? []) : null;
}

// The push channels a row reaches a user on, by the choices as they stand.
// None once the row is no longer theirs: they left the org, or the team the
// row names. Planning and the send job both ask this, so a send that was
// right when queued is checked again when it goes out.
export function rowPushChannels({
  row,
  userId,
  teamIds,
  def,
  settings,
  orgEnabled,
}: {
  row: Pick<NotificationInterface, "recipient" | "type" | "entity">;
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
  // One send per person and channel, as the job's unique key allows. Their
  // own ask wins over a team's, so the send does not hang on a team they may
  // leave or a team ask a teammate may answer first.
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
  event: Pick<NotificationEvent, "id" | "actorId">,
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
  const enqueued = await Promise.allSettled(
    plans.map(async (plan) => {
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
        // One push per person, channel and event: a re-request folded into an
        // ask still pushes, and a retried or replayed event never pushes twice,
        // whichever row it lands on.
        job.unique(
          {
            "data.organization": ctx.org.id,
            "data.userId": plan.userId,
            "data.channel": plan.channel,
            ...(def.batchMs
              ? { "data.rowId": plan.rowId }
              : { "data.eventId": event.id }),
          },
          { insertOnly: !def.batchMs },
        );
        job.schedule(new Date(Date.now() + (def.batchMs ?? 0)));
        await job.save();
      } catch (e) {
        logger.error(
          { err: e, ...plan },
          "notifications: failed to enqueue send",
        );
        throw e;
      }
    }),
  );
  // Thrown once every send was tried, so the event is retried; the unique key
  // keeps the sends already queued from going twice.
  const failed = enqueued.find(
    (r): r is PromiseRejectedResult => r.status === "rejected",
  );
  if (failed) throw failed.reason;
  return plans;
}
