import type {
  AnyBulkWriteOperation,
  Document,
  Filter,
  SetFields,
  UpdateFilter,
} from "mongodb";
import uniqid from "uniqid";
import { teamsForMember } from "shared/permissions";
import {
  NotificationEntity,
  NotificationInterface,
  NotificationRecipient,
  NotificationType,
  toEntity,
  toRecipient,
} from "shared/validators";
import type { IndexableFieldPath } from "back-end/src/models/BaseModel";
import {
  entityFilter,
  foldFilter,
  type FoldFields,
} from "back-end/src/notifications/entities";
import type { Answer } from "back-end/src/notifications/definitions/reviews.shared";
import type { WorkItem } from "back-end/src/work/types";

export const NOTIFICATION_FOLD_INDEX = "ntf_open_fold";
const TTL_SECONDS = 90 * 24 * 60 * 60;

type NotificationIndex = {
  fields: Partial<Record<IndexableFieldPath<NotificationInterface>, 1 | -1>>;
  unique?: boolean;
  name?: string;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

export const NOTIFICATION_INDEXES: NotificationIndex[] = [
  {
    fields: {
      organization: 1,
      recipient: 1,
      type: 1,
      entity: 1,
      commentId: 1,
    },
    unique: true,
    name: NOTIFICATION_FOLD_INDEX,
    partialFilterExpression: { open: true },
  },
  { fields: { organization: 1, recipient: 1, open: 1, dateCreated: 1 } },
  { fields: { organization: 1, recipient: 1, dateCreated: -1, id: -1 } },
  { fields: { organization: 1, "entity.id": 1, open: 1 } },
  {
    fields: { organization: 1, commentId: 1 },
    name: "ntf_comment",
    partialFilterExpression: { commentId: { $type: "string" } },
  },
  { fields: { organization: 1, eventId: 1 } },
  { fields: { dateCreated: 1 }, expireAfterSeconds: TTL_SECONDS },
];

export type NotificationCursor = { dateCreated: Date; id: string };

export type RowDraft = Pick<
  NotificationInterface,
  "recipient" | "type" | "entity" | "commentId" | "eventId" | "priority"
> & {
  eventDate: Date;
  answer?: Answer;
};

type RowWrite = {
  filter: Filter<Document>;
  update: UpdateFilter<Document>;
};

// Also matches rows from before eventDate was stored.
const notNewerThan = (date: Date) => ({
  eventDate: { $not: { $gt: date } },
});

// A row from before stateEventDate was stored goes by its eventDate.
export const stateNotNewerThan = (date: Date): Filter<Document> => ({
  $or: [
    { stateEventDate: { $lte: date } },
    { stateEventDate: null, ...notNewerThan(date) },
  ],
});

// A close on read leaves the state date as it was, so those rows match too.
export const notClosedAfter = (date: Date): Filter<Document> => ({
  $or: [{ open: true }, stateNotNewerThan(date)],
});

export const stateNewerThan = (date: Date): Filter<Document> => ({
  $or: [
    { stateEventDate: { $gt: date } },
    { stateEventDate: null, eventDate: { $gt: date } },
  ],
});

// Op 2i inserts draft i, op 2i+1 folds it; a replayed older event never moves a row back.
export function foldOps(
  organization: string,
  drafts: RowDraft[],
  now: Date,
  newId: () => string = () => uniqid("ntf_"),
): AnyBulkWriteOperation<Document>[] {
  return drafts.flatMap((d) => {
    const key = {
      organization,
      recipient: toRecipient(d.recipient),
      type: d.type,
      entity: toEntity(d.entity),
      commentId: d.commentId,
      open: true,
    };
    const written = {
      priority: d.priority,
      eventId: d.eventId,
      eventDate: d.eventDate,
      readBy: [],
      dateCreated: now,
      dateUpdated: now,
    };
    return [
      {
        updateOne: {
          filter: key,
          update: {
            $setOnInsert: {
              id: newId(),
              resolvedAt: null,
              ...written,
              stateEventDate: d.eventDate,
            },
          },
          upsert: true,
        },
      },
      {
        updateOne: {
          filter: {
            ...key,
            eventId: { $ne: d.eventId },
            ...notNewerThan(d.eventDate),
          },
          update: {
            $set: written,
            $max: { stateEventDate: d.eventDate },
            $unset: { editEventId: "", editEventDate: "" },
          },
        },
      },
    ];
  });
}

// Kept closed so a withdrawal can reopen it; keyed on the event so a retry inserts nothing twice.
export function settledInsertOps(
  organization: string,
  drafts: (RowDraft & { answer: Answer })[],
  now: Date,
  newId: () => string = () => uniqid("ntf_"),
): AnyBulkWriteOperation<Document>[] {
  return drafts.map((d) => ({
    updateOne: {
      filter: {
        organization,
        recipient: toRecipient(d.recipient),
        type: d.type,
        entity: toEntity(d.entity),
        commentId: d.commentId,
        eventId: d.eventId,
      },
      update: {
        $setOnInsert: {
          id: newId(),
          priority: d.priority,
          eventDate: d.eventDate,
          stateEventDate: d.answer.at,
          open: false,
          resolvedAt: d.answer.at,
          readBy: [d.answer.by],
          dateCreated: d.eventDate,
          dateUpdated: now,
        },
      },
      upsert: true,
    },
  }));
}

// Closed rows are dated too, so an older event handled later can't reopen or refill them.
export function closeWrites(
  organization: string,
  filter: Filter<Document>,
  now: Date,
  eventDate: Date | null,
): { close: RowWrite; date: RowWrite | null } {
  const scope = eventDate
    ? { $and: [filter, stateNotNewerThan(eventDate)], organization }
    : { ...filter, organization };
  const dated = eventDate ? { stateEventDate: eventDate } : {};
  return {
    close: {
      filter: { ...scope, open: true },
      update: {
        $set: { open: false, resolvedAt: now, dateUpdated: now, ...dated },
      },
    },
    date: eventDate
      ? { filter: { ...scope, open: false }, update: { $set: dated } }
      : null,
  };
}

// Dates rows kept open, so an older event handled later can't settle them.
export function holdOpenWrite(
  organization: string,
  ids: string[],
  eventDate: Date,
  now: Date,
): RowWrite {
  return {
    filter: {
      organization,
      id: { $in: ids },
      open: true,
      ...stateNotNewerThan(eventDate),
    },
    update: { $set: { stateEventDate: eventDate, dateUpdated: now } },
  };
}

export function reopenWrite(
  organization: string,
  id: string,
  now: Date,
  eventDate: Date | null,
): RowWrite {
  return {
    filter: {
      organization,
      id,
      open: false,
      ...(eventDate ? stateNotNewerThan(eventDate) : {}),
    },
    update: {
      $set: {
        open: true,
        resolvedAt: null,
        dateUpdated: now,
        ...(eventDate ? { stateEventDate: eventDate } : {}),
      },
    },
  };
}

// An edit moves neither the event that orders folds nor whether the row is open.
export function pointAtWrite(
  organization: string,
  filter: Filter<Document>,
  event: { id: string; date: Date },
  now: Date,
): RowWrite {
  return {
    filter: {
      ...filter,
      ...notNewerThan(event.date),
      editEventId: { $ne: event.id },
      editEventDate: { $not: { $gt: event.date } },
      organization,
    },
    update: {
      $set: {
        editEventId: event.id,
        editEventDate: event.date,
        dateUpdated: now,
      },
    },
  };
}

// Plain updates rather than a pipeline update, for DocumentDB/CosmosDB.
export function readWrites({
  organization,
  userId,
  mine,
  scope,
  now,
}: {
  organization: string;
  userId: string;
  mine: NotificationRecipient[];
  scope: Filter<Document>;
  now: Date;
}): { own: RowWrite; rest: RowWrite } {
  const unread = { ...scope, organization, readBy: { $ne: userId } };
  const read: SetFields<NotificationInterface> = { readBy: userId };
  return {
    own: {
      filter: {
        ...unread,
        recipient: toRecipient({ type: "user", userId }),
      },
      update: { $addToSet: read, $set: { open: false, dateUpdated: now } },
    },
    rest: {
      filter: { ...unread, recipient: { $in: mine } },
      update: { $addToSet: read, $set: { dateUpdated: now } },
    },
  };
}

const unresolvedBy = (userId: string) => ({
  open: true as const,
  readBy: { $ne: userId },
});

const resolvedBy = (userId: string) => ({
  $or: [{ open: false }, { readBy: userId }],
});

export type ResolvedState = "unresolved" | "resolved";

export type RowStanding = "active" | "dismissed" | "acknowledged" | "cleared";
type StandsFor = Pick<WorkItem, "standsFor" | "subject" | "since">;
type Owed = StandsFor & Pick<WorkItem, "recipient">;
type SetAside = StandsFor & Pick<WorkItem, "acknowledged">;

// Splits rows as the list labels them.
export function standingFilters(
  userId: string,
  owed: Owed[],
  dismissed: SetAside[],
): Record<RowStanding, Filter<Document>> {
  const about = (w: StandsFor) => ({
    type: { $in: w.standsFor },
    ...entityFilter(toEntity(w.subject)),
  });
  // Rows from before it was last asked are old news.
  const current = (w: StandsFor) => ({
    ...about(w),
    dateCreated: { $gte: w.since },
  });
  const stillOpen = (w: StandsFor) => ({ ...about(w), open: true });
  const stillOwed = owed.flatMap((w) => [
    { ...current(w), recipient: toRecipient(w.recipient) },
    stillOpen(w),
  ]);
  const rowsFor = (items: SetAside[]) =>
    items.flatMap((w) => [current(w), stillOpen(w)]);
  const resolvedExcept = (rows: Filter<Document>[]) =>
    rows.length
      ? { $and: [resolvedBy(userId), { $nor: rows }] }
      : resolvedBy(userId);
  const setAside = (items: SetAside[]) =>
    items.length
      ? { $and: [resolvedExcept(stillOwed), { $or: rowsFor(items) }] }
      : { id: { $in: [] } };
  return {
    active: { $or: [unresolvedBy(userId), ...stillOwed] },
    dismissed: setAside(dismissed.filter((w) => !w.acknowledged)),
    acknowledged: setAside(dismissed.filter((w) => w.acknowledged)),
    cleared: resolvedExcept([...stillOwed, ...rowsFor(dismissed)]),
  };
}

export type PageFilters = {
  inbox?: Filter<Document> | null;
  state?: { is: ResolvedState; userId: string } | null;
  types?: NotificationType[] | null;
  exceptTypes?: string[];
  entityTypes?: NotificationEntity["type"][] | null;
  oldestFirst?: boolean;
  within?: Filter<Document> | null;
};

export function pageQuery(
  organization: string,
  mine: NotificationRecipient[],
  cursor: NotificationCursor | null,
  {
    inbox = null,
    state = null,
    types = null,
    exceptTypes = [],
    entityTypes = null,
    oldestFirst = false,
    within = null,
  }: PageFilters = {},
) {
  const past = oldestFirst ? "$gt" : "$lt";
  const dir = oldestFirst ? (1 as const) : (-1 as const);
  const all = [
    ...(state?.is === "resolved" ? [resolvedBy(state.userId)] : []),
    ...(inbox ? [inbox] : []),
    ...(within ? [within] : []),
  ];
  return {
    filter: {
      organization,
      recipient: { $in: mine },
      ...(state?.is === "unresolved" ? unresolvedBy(state.userId) : {}),
      ...(all.length ? { $and: all } : {}),
      ...(types
        ? { type: { $in: types } }
        : exceptTypes.length
          ? { type: { $nin: exceptTypes } }
          : {}),
      ...(entityTypes ? { "entity.type": { $in: entityTypes } } : {}),
      ...(cursor
        ? {
            $or: [
              { dateCreated: { [past]: cursor.dateCreated } },
              { dateCreated: cursor.dateCreated, id: { [past]: cursor.id } },
            ],
          }
        : {}),
    },
    sort: { dateCreated: dir, id: dir },
  };
}

export function relevantRowsQuery(
  organization: string,
  mine: NotificationRecipient[],
  userId: string,
  inbox: Filter<Document>,
  exceptTypes: string[] = [],
) {
  const { filter } = pageQuery(organization, mine, null, {
    inbox,
    state: { is: "unresolved", userId },
    exceptTypes,
  });
  // Matches the badge's index, which has no id.
  return { filter, sort: { dateCreated: -1 } as const };
}

export function myRowsLikeFilter(
  organization: string,
  userId: string,
  rows: FoldFields[],
): Filter<Document> {
  return {
    organization,
    recipient: toRecipient({ type: "user", userId }),
    ...foldFilter(rows),
  };
}

export function myMentionsFilter(
  organization: string,
  userId: string,
  commentIds: string[],
): Filter<Document> {
  return {
    organization,
    commentId: { $in: commentIds },
    recipient: toRecipient({ type: "user", userId }),
    type: "mentions.created",
  };
}

export function recipientsOf(
  userId: string,
  org: Parameters<typeof teamsForMember>[1],
  teams: Parameters<typeof teamsForMember>[2],
): NotificationRecipient[] {
  return [
    toRecipient({ type: "user", userId }),
    ...teamsForMember(userId, org, teams).map((t) =>
      toRecipient({ type: "team", teamId: t.id }),
    ),
  ];
}
