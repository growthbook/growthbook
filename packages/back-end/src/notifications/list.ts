import type {
  NotificationEntity,
  NotificationInterface,
  NotificationType,
} from "shared/validators";
import { recipientKey } from "shared/validators";
import { matchesWords } from "shared/util";
import type { Context } from "back-end/src/models/BaseModel";
import { listDismissedWork, listWork } from "back-end/src/work/registry";
import type { WorkItem } from "back-end/src/work/types";
import {
  collapseRepeats,
  hideMentionedComments,
  isUnread,
  pairTokens,
  teamCommentIds,
  unpairedTeamRows,
  visibleRows,
  withoutOwed,
} from "back-end/src/notifications/center";
import { reasonFor } from "back-end/src/notifications/definitions/reviews.shared";
import {
  absoluteUrl,
  eventActor,
  hydrateRefs,
  loadRowEvents,
  renderRow,
  rowRefs,
  shownEventId,
} from "back-end/src/notifications/hydrate";
import { plainDetail } from "back-end/src/notifications/mentions";
import { settleLazily } from "back-end/src/notifications/readSettle";
import { kindOf, typesShownAsWork } from "back-end/src/notifications/registry";
import {
  standingFilters,
  type NotificationCursor,
  type ResolvedState,
  type RowStanding,
} from "back-end/src/notifications/rowQueries";
import type { RevisionEvent } from "back-end/src/notifications/types";

export const NOTIFICATION_PAGE = 30;
// A row's words aren't stored, so a text search renders at most this many rows per request.
const SEARCH_BATCH = 100;
const SEARCH_BATCHES = 5;

export const notificationSorts = [
  "newest",
  "oldest",
  "active",
  "cleared",
] as const;
type NotificationSort = (typeof notificationSorts)[number];

// Sorted by status, the list is one section per status, each newest first.
type ListCursor = { section: number; after: NotificationCursor | null };

const STATUS_SECTIONS: Partial<Record<NotificationSort, RowStanding[]>> = {
  active: ["active", "dismissed", "acknowledged", "cleared"],
  cleared: ["cleared", "acknowledged", "dismissed", "active"],
};

export type NotificationListQuery = {
  cursor: ListCursor | null;
  limit: number;
  state: ResolvedState | null;
  inboxOnly: boolean;
  types: NotificationType[] | null;
  entityTypes: NotificationEntity["type"][] | null;
  recipients: string[] | null;
  text: string;
  sort: NotificationSort;
  repeats: boolean;
};

export function parseCursor(raw: string | undefined): ListCursor | null {
  const [, section, date, id] = raw?.match(/^(\d)\.(?:(\d+)_(ntf_.+))?$/) ?? [];
  if (!section) return null;
  const dateCreated = new Date(Number(date));
  return {
    section: Number(section),
    after: id && !isNaN(dateCreated.getTime()) ? { dateCreated, id } : null,
  };
}

function writeCursor({ section, after }: ListCursor): string {
  return `${section}.${after ? `${after.dateCreated.getTime()}_${after.id}` : ""}`;
}

async function sectionsOf(
  context: Context,
  sort: NotificationSort,
  state: ResolvedState | null,
  owed: WorkItem[],
) {
  const standings = STATUS_SECTIONS[sort];
  if (!standings) return [null];
  const filters = standingFilters(
    context.userId,
    owed,
    await listDismissedWork(context),
  );
  return standings
    .filter((s) => state !== "resolved" || s !== "active")
    .map((s) => filters[s]);
}

export function withActors<T extends NotificationInterface>(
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

async function renderRows(
  context: Context,
  rows: NotificationInterface[],
  { state, mineToo }: { state: ResolvedState | null; mineToo: boolean },
) {
  const model = context.models.notifications;
  const [events, paired, mentioned] = await Promise.all([
    loadRowEvents(context, rows),
    // A team's row gives way to my own copy only where that's listed.
    mineToo ? model.myRowsLike(unpairedTeamRows(rows)) : [],
    mineToo ? model.myMentionedCommentIds(teamCommentIds(rows)) : [],
  ]);
  const shown = hideMentionedComments(
    visibleRows(withActors(rows, events), context.userId, pairTokens(paired)),
    mentioned,
  );
  const hydrated = await hydrateRefs(
    context,
    shown.flatMap((i) => rowRefs(i.row, i.event)),
  );
  const settled = settleLazily(
    context,
    shown.map((i) => ({ ...i.row, actorId: i.actorId })),
    hydrated,
  );
  return shown
    .filter((i) => state !== "unresolved" || !settled.has(i.row.id))
    .map(({ row, event }) => {
      const {
        rendered,
        path,
        entity,
        actor,
        context: draft,
      } = renderRow(row, event, hydrated);
      const resolved = settled.has(row.id);
      return {
        type: row.type,
        entity: row.entity,
        json: {
          id: row.id,
          type: row.type,
          kind: kindOf(row.type),
          reason: reasonFor(row.type, event, row.recipient),
          recipient: row.recipient,
          target: row.entity,
          anchor: entity.canView ? (event?.anchor ?? null) : null,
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
          state: entity.status ?? null,
          context: draft
            ? { title: draft.title, version: draft.version }
            : null,
        },
      };
    });
}

export async function listNotifications(
  context: Context,
  query: NotificationListQuery,
) {
  const { state, limit, text, recipients } = query;
  const mineToo =
    recipients === null ||
    recipients.includes(recipientKey({ type: "user", userId: context.userId }));

  // Seen isn't resolved while I still owe what it asks.
  const owed =
    state === "resolved" || STATUS_SECTIONS[query.sort]
      ? await listWork(context)
      : [];
  const sections = await sectionsOf(context, query.sort, state, owed);

  const found: Awaited<ReturnType<typeof renderRows>> = [];
  let cursor: ListCursor | null = query.cursor ?? { section: 0, after: null };
  let left = text ? SEARCH_BATCH * SEARCH_BATCHES : limit;
  while (cursor && left > 0 && found.length < limit) {
    const { section, after }: ListCursor = cursor;
    const batch = Math.min(left, text ? SEARCH_BATCH : limit);
    const rows = await context.models.notifications.getPage({
      cursor: after,
      limit: batch,
      state,
      inboxOnly: query.inboxOnly,
      types: query.types,
      exceptTypes: typesShownAsWork(),
      entityTypes: query.entityTypes,
      recipients,
      oldestFirst: query.sort === "oldest",
      within: sections[section],
    });
    const rendered = await renderRows(
      context,
      state === "resolved" ? withoutOwed(rows, owed) : rows,
      { state, mineToo },
    );
    found.push(
      ...(text
        ? rendered.filter(({ json }) =>
            matchesWords(text, [
              json.title,
              json.body,
              json.detail,
              json.context?.title,
              json.context?.version,
            ]),
          )
        : rendered),
    );
    left -= rows.length;
    cursor =
      rows.length === batch
        ? { section, after: rows[rows.length - 1] }
        : section + 1 < sections.length
          ? { section: section + 1, after: null }
          : null;
  }

  return {
    notifications: (query.repeats ? found : collapseRepeats(found)).map(
      ({ json }) => json,
    ),
    nextCursor: cursor ? writeCursor(cursor) : null,
  };
}
