import type {
  NotificationEntity,
  NotificationInterface,
  NotificationType,
} from "shared/validators";
import { recipientKey } from "shared/validators";
import { matchesWords } from "shared/util";
import type { Context } from "back-end/src/models/BaseModel";
import { listWork } from "back-end/src/work/registry";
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
import { plainDetail } from "back-end/src/notifications/mentions";
import { settleLazily } from "back-end/src/notifications/readSettle";
import { kindOf, typesShownAsWork } from "back-end/src/notifications/registry";
import type {
  NotificationCursor,
  ResolvedState,
} from "back-end/src/notifications/rowQueries";
import type { RevisionEvent } from "back-end/src/notifications/types";

export const NOTIFICATION_PAGE = 30;
// The words a row shows aren't stored on it, so a text search renders rows to
// match them: at most this many per request, then Load more continues.
const SEARCH_BATCH = 100;
const SEARCH_BATCHES = 5;

export type NotificationListQuery = {
  cursor: NotificationCursor | null;
  limit: number;
  // Null for both.
  state: ResolvedState | null;
  inboxOnly: boolean;
  // Asked for by name, types the to-dos stand for are listed as well.
  types: NotificationType[] | null;
  entityTypes: NotificationEntity["type"][] | null;
  // recipientKeys; any that aren't mine match nothing.
  recipients: string[] | null;
  text: string;
  oldestFirst: boolean;
  // Every row, rather than one per kind of news about one subject.
  repeats: boolean;
};

export function parseCursor(
  raw: string | undefined,
): NotificationCursor | null {
  if (!raw) return null;
  const [date, id] = raw.split("_ntf_");
  const dateCreated = new Date(Number(date));
  if (!id || isNaN(dateCreated.getTime())) return null;
  return { dateCreated, id: `ntf_${id}` };
}

function writeCursor({ dateCreated, id }: NotificationCursor): string {
  return `${dateCreated.getTime()}_${id}`;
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
    // A team's row gives way to my own copy of it only where that's listed.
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
  const batch = text ? SEARCH_BATCH : limit;
  const mineToo =
    recipients === null ||
    recipients.includes(recipientKey({ type: "user", userId: context.userId }));

  // Seen isn't resolved while I still owe what it asks.
  const owed = state === "resolved" ? await listWork(context) : [];

  const found: Awaited<ReturnType<typeof renderRows>> = [];
  let cursor = query.cursor;
  let more = true;
  for (let i = 0; i < (text ? SEARCH_BATCHES : 1); i++) {
    const rows = await context.models.notifications.getPage({
      cursor,
      limit: batch,
      state,
      inboxOnly: query.inboxOnly,
      types: query.types,
      exceptTypes: typesShownAsWork(),
      entityTypes: query.entityTypes,
      recipients,
      oldestFirst: query.oldestFirst,
    });
    const rendered = await renderRows(context, withoutOwed(rows, owed), {
      state,
      mineToo,
    });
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
    cursor = rows[rows.length - 1] ?? cursor;
    more = rows.length === batch;
    if (!more || found.length >= limit) break;
  }

  return {
    notifications: (query.repeats ? found : collapseRepeats(found)).map(
      ({ json }) => json,
    ),
    nextCursor: more && cursor ? writeCursor(cursor) : null,
  };
}
