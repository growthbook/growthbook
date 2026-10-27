import { recipientKey, toRecipient } from "shared/validators";
import type {
  ChannelId,
  NotificationEntity,
  NotificationInterface,
  NotificationRecipient,
  ReviewerRef,
  UserNotificationSettingsInterface,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import type { RowDraft } from "back-end/src/models/NotificationModel";
import { getAgendaInstance } from "back-end/src/services/queueing";
import { logger } from "back-end/src/util/logger";
import { getFactory, kindOf } from "back-end/src/notifications/registry";
import { countRow, upsertedIndexes } from "back-end/src/notifications/metrics";
import {
  TERMINAL_STATUSES,
  newlyMentioned,
} from "back-end/src/notifications/definitions/reviews.shared";
import {
  entityFilter,
  foldFilter,
  foldKey,
  refKey,
} from "back-end/src/notifications/entities";
import type {
  Hydrated,
  NotificationDefinition,
  RevisionEvent,
  RowMatch,
} from "back-end/src/notifications/types";

export const NOTIFICATION_SEND_JOB = "notificationSend";

export type { RowDraft };

// The actor is never told about their own action, and each recipient is
// named once. Teams stay teams; a member named directly is collapsed against
// the team row at read time, since the rest of the team needs it.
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
      type: def.type,
      entity: event.entity,
      commentId: def.perComment ? event.commentId : null,
      eventId: event.id,
      eventDate: event.date,
    }),
  );
}

// The asks a verdict or a withdrawn verdict names: whoever gave it, and the
// requested teams it answered.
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

// The rows of a definition an event reaches, or null when it reaches none.
export function ruleFilter(
  def: Pick<NotificationDefinition, "type">,
  event: RevisionEvent,
  match: RowMatch,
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

// Every definition's closesOn, updatesOn, removesOn and reopensOn for this
// event. Each is idempotent, so a retried event changes nothing twice.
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
      const filter = ruleFilter(def, event, rule.match);
      if (filter) await model.dangerousClose(filter, now);
    }
    for (const rule of hits(def.removesOn)) {
      const filter = ruleFilter(def, event, rule.match);
      if (filter) await model.dangerousRemove(filter);
    }
    for (const rule of hits(def.updatesOn)) {
      const filter = ruleFilter(def, event, rule.match);
      if (filter) await model.dangerousPointAt(filter, event, now);
    }
    for (const rule of hits(def.reopensOn)) {
      const recipients = recipientsFor(event, rule.match);
      if (recipients.length) {
        await reopen(ctx, def, event.entity, recipients, now);
      }
    }
  }
}

// Recipients whose ask is still live on the entity as it stands now: not
// closed, and for a team, no other member's verdict still fulfills it.
export function reopenRecipients(
  recipients: ReviewerRef[],
  hydrated: Hydrated | undefined,
): ReviewerRef[] {
  if (!hydrated?.exists) return [];
  if (hydrated.status !== undefined && TERMINAL_STATUSES.has(hydrated.status))
    return [];
  const fulfilled = new Set(hydrated.fulfilledTeams ?? []);
  return recipients.filter(
    (r) => r.type !== "team" || !fulfilled.has(r.teamId),
  );
}

// Each recipient's latest settled row of the type. A recipient with an open
// row already is left alone: the fold index allows only one.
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

export async function reopen(
  ctx: Context,
  def: Pick<NotificationDefinition, "type">,
  entity: NotificationEntity,
  candidates: ReviewerRef[],
  now: Date = new Date(),
): Promise<number> {
  const factory = getFactory(entity.type);
  if (!factory) return 0;
  const loaded = await factory.loadMany(ctx, [entity]);
  const recipients = reopenRecipients(candidates, loaded.get(refKey(entity)));
  if (!recipients.length) return 0;
  const rows = await ctx.models.notifications.dangerousFind({
    type: def.type,
    ...entityFilter(entity),
    recipient: { $in: recipients.map(toRecipient) },
  });
  return ctx.models.notifications.dangerousReopen(
    rowsToReopen(rows, recipients),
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

// Drafts in foldOps' op order: op 2i inserts draft i, op 2i+1 folds it.
const draftOfOp = (opIndex: number) => Math.floor(opIndex / 2);

// Writes or folds the drafts in one bulk write, then returns the open rows
// this event wrote. A row this event already wrote is skipped, so a retried
// event writes nothing twice and only re-routes. An event older than the one
// a row already shows changes nothing: the fold is guarded on eventDate, and
// a row closed after a newer event is not opened again by an older one.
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
        (
          await model.dangerousFind({
            open: false,
            eventDate: { $gt: event.date },
            ...foldFilter(pending),
          })
        ).map(draftKey),
      )
    : new Set<string>();
  const fresh = pending.filter((d) => !superseded.has(draftKey(d)));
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
      open: true,
      eventId: event.id,
      ...foldFilter(drafts),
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

// A push channel goes out only when neither the org nor the user switched it off.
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

export function planSends({
  rows,
  def,
  settingsByUser,
  teamOptIns,
  orgEnabled,
  actorUserId,
}: {
  rows: NotificationInterface[];
  def: NotificationDefinition;
  settingsByUser: Map<string, PushSettings>;
  teamOptIns: Map<string, string[]>;
  orgEnabled: ChannelSwitches;
  actorUserId: string | null;
}): SendPlan[] {
  const plans: SendPlan[] = [];
  const channelsFor = (
    userId: string,
    row: NotificationInterface,
    viaTeamId: string | null,
  ) =>
    pushChannelsFor({
      settings: settingsByUser.get(userId) ?? NO_SETTINGS,
      defaults: def.defaults,
      type: row.type,
      entity: row.entity,
      viaTeamId,
      orgEnabled,
    });
  for (const row of rows) {
    if (row.recipient.type === "user") {
      const userId = row.recipient.userId;
      for (const channel of channelsFor(userId, row, null)) {
        plans.push({ rowId: row.id, userId, channel });
      }
    } else if (row.recipient.type === "team") {
      const teamId = row.recipient.teamId;
      for (const userId of teamOptIns.get(teamId) ?? []) {
        if (userId === actorUserId) continue;
        for (const channel of channelsFor(userId, row, teamId)) {
          plans.push({ rowId: row.id, userId, channel });
        }
      }
    }
  }
  return plans;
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
  });

  const agenda = getAgendaInstance();
  await Promise.all(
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
      }
    }),
  );
  return plans;
}
