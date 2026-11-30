import type {
  AnyBulkWriteOperation,
  Filter,
  Document,
  SetFields,
  UpdateFilter,
} from "mongodb";
import uniqid from "uniqid";
import { teamsForMember } from "shared/permissions";
import {
  NotificationInterface,
  NotificationRecipient,
  notificationSchema,
  toEntity,
  toRecipient,
} from "shared/validators";
import { dbSafeBulkWrite } from "back-end/src/util/mongo.util";
import {
  foldFilter,
  type FoldFields,
} from "back-end/src/notifications/entities";
import { invalidateOrgBadges } from "back-end/src/notifications/center";
import { MakeModelClass, type IndexableFieldPath } from "./BaseModel";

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

const BaseClass = MakeModelClass({
  schema: notificationSchema,
  collectionName: "notifications",
  idPrefix: "ntf_",
  globallyUniquePrimaryKeys: true,
  additionalIndexes: NOTIFICATION_INDEXES,
  // The recipientKey/groupKey/kind indexes of the first row shape.
  indexesToRemove: [
    "ntf_open_recipient_key_group",
    "organization_1_recipientKey_1_kind_1_resolvedAt_1_dateCreated_1",
    "organization_1_recipientKey_1_dateCreated_-1_id_-1",
    "organization_1_target.id_1_kind_1_resolvedAt_1",
  ],
});

export type NotificationCursor = { dateCreated: Date; id: string };

export type RowDraft = Pick<
  NotificationInterface,
  "recipient" | "type" | "entity" | "commentId" | "eventId"
> & { eventDate: Date };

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
// the row's state date moves only forward. Recipient and entity are rebuilt in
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
          update: { $set: written, $max: { stateEventDate: d.eventDate } },
        },
      },
    ];
  });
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

// Rows already at a newer event keep it. Whether a row is open does not change.
export function pointAtWrite(
  organization: string,
  filter: Filter<Document>,
  event: { id: string; date: Date },
  now: Date,
): RowWrite {
  return {
    filter: { ...filter, ...notNewerThan(event.date), organization },
    update: {
      $set: { eventId: event.id, eventDate: event.date, dateUpdated: now },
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
  infoTypes,
  scope,
  now,
}: {
  organization: string;
  userId: string;
  mine: NotificationRecipient[];
  infoTypes: string[];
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
        type: { $in: infoTypes },
      },
      update: { $addToSet: read, $set: { open: false, dateUpdated: now } },
    },
    rest: {
      filter: { ...unread, recipient: { $in: mine } },
      update: { $addToSet: read, $set: { dateUpdated: now } },
    },
  };
}

export function pageQuery(
  organization: string,
  mine: NotificationRecipient[],
  cursor: NotificationCursor | null,
) {
  return {
    filter: {
      organization,
      recipient: { $in: mine },
      ...(cursor
        ? {
            $or: [
              { dateCreated: { $lt: cursor.dateCreated } },
              { dateCreated: cursor.dateCreated, id: { $lt: cursor.id } },
            ],
          }
        : {}),
    },
    sort: { dateCreated: -1, id: -1 } as const,
  };
}

export function openRowsQuery(
  organization: string,
  mine: NotificationRecipient[],
  types: string[],
) {
  return {
    filter: {
      organization,
      recipient: { $in: mine },
      open: true,
      type: { $in: types },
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

// Rows are written only by the notification pipeline; the API reads them.
export class NotificationModel extends BaseClass {
  protected canRead(doc: NotificationInterface): boolean {
    return this.isMine(doc.recipient);
  }
  protected canCreate(): boolean {
    return false;
  }
  protected canUpdate(): boolean {
    return false;
  }
  protected canDelete(): boolean {
    return false;
  }

  protected async beforeCreate(doc: NotificationInterface) {
    doc.recipient = toRecipient(doc.recipient);
    doc.entity = toEntity(doc.entity);
  }

  public myTeamIds(): string[] {
    if (!this.context.userId) return [];
    return teamsForMember(
      this.context.userId,
      this.context.org,
      this.context.teams ?? [],
    ).map((t) => t.id);
  }

  // Every recipient a row for me can carry: me and my teams.
  public myRecipients(): NotificationRecipient[] {
    if (!this.context.userId) return [];
    return recipientsOf(
      this.context.userId,
      this.context.org,
      this.context.teams ?? [],
    );
  }

  public isMine(recipient: NotificationRecipient): boolean {
    if (recipient.type === "user")
      return recipient.userId === this.context.userId;
    return this.myTeamIds().includes(recipient.teamId);
  }

  public async getPage({
    cursor,
    limit,
  }: {
    cursor: NotificationCursor | null;
    limit: number;
  }): Promise<NotificationInterface[]> {
    const mine = this.myRecipients();
    if (!mine.length) return [];
    const { filter, sort } = pageQuery(this.context.org.id, mine, cursor);
    const docs = await this._dangerousGetCollection()
      .find(filter)
      .sort(sort)
      .limit(limit)
      .toArray();
    return this.toRows(docs).filter((r) => this.canRead(r));
  }

  // My own rows with any of these fold keys, wherever they sit in the list.
  public async myRowsLike(
    rows: FoldFields[],
  ): Promise<
    Pick<
      NotificationInterface,
      "recipient" | "type" | "entity" | "commentId" | "open"
    >[]
  > {
    if (!rows.length || !this.context.userId) return [];
    const docs = await this._dangerousGetCollection()
      .find(myRowsLikeFilter(this.context.org.id, this.context.userId, rows), {
        projection: {
          _id: 0,
          recipient: 1,
          type: 1,
          entity: 1,
          commentId: 1,
          open: 1,
        },
      })
      .toArray();
    const picked = notificationSchema.pick({
      recipient: true,
      type: true,
      entity: true,
      commentId: true,
      open: true,
    });
    return docs.flatMap((d) => {
      const parsed = picked.safeParse(d);
      return parsed.success ? [parsed.data] : [];
    });
  }

  // Comments among `commentIds` that mentioned me.
  public async myMentionedCommentIds(
    commentIds: string[],
  ): Promise<Set<string>> {
    if (!commentIds.length || !this.context.userId) return new Set();
    const docs = await this._dangerousGetCollection()
      .find(
        myMentionsFilter(this.context.org.id, this.context.userId, commentIds),
        { projection: { _id: 0, commentId: 1 } },
      )
      .toArray();
    return new Set(
      docs.flatMap((d) =>
        typeof d.commentId === "string" ? [d.commentId] : [],
      ),
    );
  }

  // Bounded walk for the badge: my open rows of these (ask) types.
  public async getOpenRows(
    types: string[],
    limit: number,
  ): Promise<NotificationInterface[]> {
    const mine = this.myRecipients();
    if (!mine.length || !types.length) return [];
    const { filter, sort } = openRowsQuery(this.context.org.id, mine, types);
    const docs = await this._dangerousGetCollection()
      .find(filter)
      .sort(sort)
      .limit(limit)
      .toArray();
    return this.toRows(docs).filter((r) => this.isMine(r.recipient));
  }

  private readWrites(scope: Filter<Document>, infoTypes: string[]) {
    const mine = this.myRecipients();
    if (!mine.length) return null;
    return readWrites({
      organization: this.context.org.id,
      userId: this.context.userId,
      mine,
      infoTypes,
      scope,
      now: new Date(),
    });
  }

  public async markRead(id: string, infoTypes: string[]): Promise<boolean> {
    const writes = this.readWrites({ id }, infoTypes);
    if (!writes) return false;
    const collection = this._dangerousGetCollection();
    const own = await collection.updateOne(
      writes.own.filter,
      writes.own.update,
    );
    if (own.modifiedCount) return true;
    const rest = await collection.updateOne(
      writes.rest.filter,
      writes.rest.update,
    );
    return rest.modifiedCount > 0;
  }

  // Marks every row for me and my teams created up to `before` read by me.
  public async markAllRead(before: Date, infoTypes: string[]): Promise<void> {
    const writes = this.readWrites(
      { dateCreated: { $lte: before } },
      infoTypes,
    );
    if (!writes) return;
    const collection = this._dangerousGetCollection();
    await collection.updateMany(writes.own.filter, writes.own.update);
    await collection.updateMany(writes.rest.filter, writes.rest.update);
  }

  // Every pipeline write can change someone's badge.
  private changed(n: number): number {
    if (n > 0) invalidateOrgBadges(this.context.org.id);
    return n;
  }

  // Pipeline-only writers. No user is behind them, so no permission checks.
  // See closeWrites for what `eventDate` changes.
  public async dangerousClose(
    filter: Filter<Document>,
    now: Date,
    eventDate: Date | null = null,
  ) {
    const writes = closeWrites(this.context.org.id, filter, now, eventDate);
    const collection = this._dangerousGetCollection();
    const res = await collection.updateMany(
      writes.close.filter,
      writes.close.update,
    );
    if (writes.date) {
      await collection.updateMany(writes.date.filter, writes.date.update);
    }
    return this.changed(res.modifiedCount);
  }

  public async dangerousHoldOpen(ids: string[], eventDate: Date, now: Date) {
    if (!ids.length) return 0;
    const write = holdOpenWrite(this.context.org.id, ids, eventDate, now);
    const res = await this._dangerousGetCollection().updateMany(
      write.filter,
      write.update,
    );
    return res.modifiedCount;
  }

  // The read-time settle: open rows of these types whose reason has ended.
  public async dangerousSettleByIds(ids: string[], types: string[], now: Date) {
    if (!ids.length) return 0;
    return this.dangerousClose({ id: { $in: ids }, type: { $in: types } }, now);
  }

  public async dangerousPointAt(
    filter: Filter<Document>,
    event: { id: string; date: Date },
    now: Date,
  ) {
    const write = pointAtWrite(this.context.org.id, filter, event, now);
    const res = await this._dangerousGetCollection().updateMany(
      write.filter,
      write.update,
    );
    return this.changed(res.modifiedCount);
  }

  public async dangerousRemove(filter: Filter<Document>) {
    const res = await this._dangerousGetCollection().deleteMany({
      ...filter,
      organization: this.context.org.id,
    });
    return this.changed(res.deletedCount);
  }

  // Reopens settled rows by id (see reopenWrite). A recipient who holds an
  // open row again keeps it: the fold index refuses the reopen, and that row
  // stands.
  public async dangerousReopen(
    ids: string[],
    now: Date,
    eventDate: Date | null = null,
  ) {
    let reopened = 0;
    for (const id of ids) {
      const write = reopenWrite(this.context.org.id, id, now, eventDate);
      try {
        const res = await this._dangerousGetCollection().updateOne(
          write.filter,
          write.update,
        );
        reopened += res.modifiedCount;
      } catch (e) {
        if (!isDuplicateKey(e)) throw e;
      }
    }
    return this.changed(reopened);
  }

  // Every row this event wrote or last pointed at.
  public async dangerousFindEventRows(
    eventId: string,
  ): Promise<NotificationInterface[]> {
    return this.dangerousFind({ eventId });
  }

  // Inserts or folds the drafts (see foldOps). Returns the driver's result so
  // callers can tell inserts from folds.
  public async dangerousFold(drafts: RowDraft[], now: Date): Promise<unknown> {
    if (!drafts.length) return null;
    try {
      return await dbSafeBulkWrite(
        this._dangerousGetCollection(),
        foldOps(this.context.org.id, drafts, now),
        { ordered: false },
      );
    } finally {
      this.changed(1);
    }
  }

  public async dangerousFind(
    filter: Filter<Document>,
  ): Promise<NotificationInterface[]> {
    const docs = await this._dangerousGetCollection()
      .find({ ...filter, organization: this.context.org.id })
      .toArray();
    return this.toRows(docs);
  }

  public async dangerousGetRow(id: string) {
    const [row] = await this.dangerousFind({ id });
    return row ?? null;
  }

  private toRows(docs: Document[]): NotificationInterface[] {
    return docs.flatMap((doc) => {
      const parsed = notificationSchema.safeParse(
        Object.fromEntries(Object.entries(doc).filter(([k]) => k !== "_id")),
      );
      return parsed.success ? [parsed.data] : [];
    });
  }
}
