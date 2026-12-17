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
  foldFilter,
  type FoldFields,
} from "back-end/src/notifications/entities";
import type { Answer } from "back-end/src/notifications/definitions/reviews.shared";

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
  // One open row per recipient, type, entity and comment: new events fold in.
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
  // The badge.
  { fields: { organization: 1, recipient: 1, open: 1, dateCreated: 1 } },
  // The bell list.
  { fields: { organization: 1, recipient: 1, dateCreated: -1, id: -1 } },
  // Closing everything about one draft; the variant field filters on top.
  { fields: { organization: 1, "entity.id": 1, open: 1 } },
  // Comment edits and deletes.
  {
    fields: { organization: 1, commentId: 1 },
    name: "ntf_comment",
    partialFilterExpression: { commentId: { $type: "string" } },
  },
  // A retried event finds the rows it already wrote.
  { fields: { organization: 1, eventId: 1 } },
  { fields: { dateCreated: 1 }, expireAfterSeconds: TTL_SECONDS },
];

export type NotificationCursor = { dateCreated: Date; id: string };

export type RowDraft = Pick<
  NotificationInterface,
  "recipient" | "type" | "entity" | "commentId" | "eventId" | "priority"
> & {
  eventDate: Date;
  // Written closed: this verdict answered the ask before its event was handled.
  answer?: Answer;
};

export type RowWrite = {
  filter: Filter<Document>;
  update: UpdateFilter<Document>;
};

// Matches rows whose event is not newer than `date`, and rows from before
// eventDate was stored.
export const notNewerThan = (date: Date) => ({
  eventDate: { $not: { $gt: date } },
});

// Matches rows whose open or closed state no event newer than `date` decided.
// A row from before stateEventDate was stored goes by its eventDate.
export const stateNotNewerThan = (date: Date): Filter<Document> => ({
  $or: [
    { stateEventDate: { $lte: date } },
    { stateEventDate: null, ...notNewerThan(date) },
  ],
});

// Rows no event after `date` closed: open, or closed on read only. A close on
// read leaves the state date as it was.
export const notClosedAfter = (date: Date): Filter<Document> => ({
  $or: [{ open: true }, stateNotNewerThan(date)],
});

export const stateNewerThan = (date: Date): Filter<Document> => ({
  $or: [
    { stateEventDate: { $gt: date } },
    { stateEventDate: null, eventDate: { $gt: date } },
  ],
});

// Two ops per draft on its open fold row. The first inserts the row when there
// is none open; the second folds a different, not newer event into the open
// row, so a replayed older event never moves a row back. A fold makes the row
// float (dateCreated) and empties readBy so it is unread again for everyone;
// the row's state date moves only forward, and the new event shows as written,
// not under an edit of the one before. Recipient and entity are rebuilt in
// their fixed field order, since the filter's equality fields become the
// inserted document. Op 2i inserts draft i.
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

// Inserts each draft closed at its answer, so a withdrawal of that answer can
// reopen it, and read by whoever gave it: they have seen the ask. Keyed on the
// event, so a retried event inserts nothing twice; the row sits in the bell
// where the ask was made.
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

// The writes that settle rows. With the date of the event that settles them,
// a row a newer event decided keeps its state, and every row reached, open or
// settled, records the date: an older event handled later can then neither
// reopen nor refill it. Without one (a read-time settle), open rows close.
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

// Records a newer event on open rows it keeps open, so an older event that
// would settle them, handled later, leaves them open.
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

// Reopens one settled row, unless an event newer than `eventDate` settled it.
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

// Shows an edit in place of the row's event. A row that shows it already, or
// whose event or edit is newer, keeps what it shows. An edit moves neither the
// event that decides the row, which orders folds, nor whether the row is open.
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

// Reading my own row of an info type also closes it; an ask stays open until
// answered, and a team row stays open for the members who have not read it yet.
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

// What the bell shows by default: open rows I haven't resolved. Opening one,
// or what it's about, resolves it, whatever it asks.
const unresolvedBy = (userId: string) => ({
  open: true as const,
  readBy: { $ne: userId },
});

const resolvedBy = (userId: string) => ({
  $or: [{ open: false }, { readBy: userId }],
});

export type ResolvedState = "unresolved" | "resolved";

export type PageFilters = {
  // inboxFilter, to list only what's in the inbox.
  inbox?: Filter<Document> | null;
  // Resolved or not as this person sees it.
  state?: { is: ResolvedState; userId: string } | null;
  types?: NotificationType[] | null;
  // Left out unless `types` names them.
  exceptTypes?: string[];
  entityTypes?: NotificationEntity["type"][] | null;
  oldestFirst?: boolean;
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
  }: PageFilters = {},
) {
  const past = oldestFirst ? "$gt" : "$lt";
  const dir = oldestFirst ? (1 as const) : (-1 as const);
  const all = [
    ...(state?.is === "resolved" ? [resolvedBy(state.userId)] : []),
    ...(inbox ? [inbox] : []),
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

// The badge's walk: the rows the bell shows by default.
export function relevantRowsQuery(
  organization: string,
  mine: NotificationRecipient[],
  userId: string,
  inbox: Filter<Document>,
  exceptTypes: string[] = [],
) {
  return {
    filter: {
      organization,
      recipient: { $in: mine },
      ...unresolvedBy(userId),
      $and: [inbox],
      ...(exceptTypes.length ? { type: { $nin: exceptTypes } } : {}),
    },
    sort: { dateCreated: -1 } as const,
  };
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

// The fold index refused the write: another open row for the key stands.
export function isDuplicateKey(err: unknown): boolean {
  return (
    !!err &&
    typeof err === "object" &&
    (err as { code?: unknown }).code === 11000
  );
}
