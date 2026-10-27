import type {
  AnyBulkWriteOperation,
  Filter,
  Document,
  SetFields,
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
import { MakeModelClass } from "./BaseModel";

export const NOTIFICATION_FOLD_INDEX = "ntf_open_fold";
const TTL_SECONDS = 90 * 24 * 60 * 60;

const BaseClass = MakeModelClass({
  schema: notificationSchema,
  collectionName: "notifications",
  idPrefix: "ntf_",
  globallyUniquePrimaryKeys: true,
  additionalIndexes: [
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
  ],
  // The recipientKey/groupKey/kind indexes of the first row shape.
  indexesToRemove: [
    "ntf_open_recipient_key_group",
    "organization_1_recipientKey_1_kind_1_resolvedAt_1_dateCreated_1",
    "organization_1_recipientKey_1_dateCreated_-1_id_-1",
    "organization_1_target.id_1_kind_1_resolvedAt_1",
  ],
});

export type NotificationCursor = { dateCreated: Date; id: string };

// What a definition writes for one recipient. The model stores it.
export type RowDraft = Pick<
  NotificationInterface,
  "recipient" | "type" | "entity" | "commentId" | "eventId"
> & { eventDate: Date };

// Matches rows whose event is not newer than `date`, and rows from before
// eventDate was stored.
export const notNewerThan = (date: Date) => ({
  eventDate: { $not: { $gt: date } },
});

// Two ops per draft on its open fold row. The first inserts the row when there
// is none open; the second folds a different, not newer event into the open
// row, so a replayed older event never moves a row back. A fold makes the row
// float (dateCreated) and empties readBy so it is unread again for everyone.
// Recipient and entity are rebuilt in their fixed field order, since the
// filter's equality fields become the inserted document. Op 2i inserts draft i.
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
            $setOnInsert: { id: newId(), resolvedAt: null, ...written },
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
          update: { $set: written },
        },
      },
    ];
  });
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
    return [
      toRecipient({ type: "user", userId: this.context.userId }),
      ...this.myTeamIds().map((teamId) =>
        toRecipient({ type: "team", teamId }),
      ),
    ];
  }

  private me(): NotificationRecipient {
    return toRecipient({ type: "user", userId: this.context.userId });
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
    const docs = await this._dangerousGetCollection()
      .find({
        organization: this.context.org.id,
        recipient: { $in: mine },
        ...(cursor
          ? {
              $or: [
                { dateCreated: { $lt: cursor.dateCreated } },
                { dateCreated: cursor.dateCreated, id: { $lt: cursor.id } },
              ],
            }
          : {}),
      })
      .sort({ dateCreated: -1, id: -1 })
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
      .find(
        {
          organization: this.context.org.id,
          recipient: this.me(),
          ...foldFilter(rows),
        },
        {
          projection: {
            _id: 0,
            recipient: 1,
            type: 1,
            entity: 1,
            commentId: 1,
            open: 1,
          },
        },
      )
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
        {
          organization: this.context.org.id,
          commentId: { $in: commentIds },
          recipient: this.me(),
          type: "mentions.created",
        },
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
    const docs = await this._dangerousGetCollection()
      .find({
        organization: this.context.org.id,
        recipient: { $in: mine },
        open: true,
        type: { $in: types },
      })
      .sort({ dateCreated: -1 })
      .limit(limit)
      .toArray();
    return this.toRows(docs).filter((r) => this.isMine(r.recipient));
  }

  // Read state lives on the row: readBy holds who has read it. Reading my own
  // row of an info type also closes it; an ask stays open until answered, and
  // a team row stays open for the members who have not read it yet. Plain
  // updates rather than a pipeline update, for DocumentDB/CosmosDB.
  public async markRead(id: string, infoTypes: string[]): Promise<boolean> {
    const mine = this.myRecipients();
    if (!mine.length) return false;
    const filter = {
      organization: this.context.org.id,
      id,
      readBy: { $ne: this.context.userId },
    };
    const now = new Date();
    const read: SetFields<NotificationInterface> = {
      readBy: this.context.userId,
    };
    const own = await this._dangerousGetCollection().updateOne(
      { ...filter, recipient: this.me(), type: { $in: infoTypes } },
      { $addToSet: read, $set: { open: false, dateUpdated: now } },
    );
    if (own.modifiedCount) return true;
    const rest = await this._dangerousGetCollection().updateOne(
      { ...filter, recipient: { $in: mine } },
      { $addToSet: read, $set: { dateUpdated: now } },
    );
    return rest.modifiedCount > 0;
  }

  // Marks every row for me and my teams created up to `before` read by me.
  public async markAllRead(before: Date, infoTypes: string[]): Promise<void> {
    const mine = this.myRecipients();
    if (!mine.length) return;
    const filter = {
      organization: this.context.org.id,
      readBy: { $ne: this.context.userId },
      dateCreated: { $lte: before },
    };
    const now = new Date();
    const read: SetFields<NotificationInterface> = {
      readBy: this.context.userId,
    };
    await this._dangerousGetCollection().updateMany(
      { ...filter, recipient: this.me(), type: { $in: infoTypes } },
      { $addToSet: read, $set: { open: false, dateUpdated: now } },
    );
    await this._dangerousGetCollection().updateMany(
      { ...filter, recipient: { $in: mine } },
      { $addToSet: read, $set: { dateUpdated: now } },
    );
  }

  // Every pipeline write can change someone's badge.
  private changed(n: number): number {
    if (n > 0) invalidateOrgBadges(this.context.org.id);
    return n;
  }

  // Pipeline-only writers. No user is behind them, so no permission checks.
  public async dangerousClose(filter: Filter<Document>, now: Date) {
    const res = await this._dangerousGetCollection().updateMany(
      { ...filter, organization: this.context.org.id, open: true },
      { $set: { open: false, resolvedAt: now, dateUpdated: now } },
    );
    return this.changed(res.modifiedCount);
  }

  // The read-time settle: open rows of these types whose reason has ended.
  public async dangerousSettleByIds(ids: string[], types: string[], now: Date) {
    if (!ids.length) return 0;
    return this.dangerousClose({ id: { $in: ids }, type: { $in: types } }, now);
  }

  // Points rows at a newer event, e.g. the edit of the comment they show.
  // Rows already at a newer event keep it.
  public async dangerousPointAt(
    filter: Filter<Document>,
    event: { id: string; date: Date },
    now: Date,
  ) {
    const res = await this._dangerousGetCollection().updateMany(
      {
        ...filter,
        ...notNewerThan(event.date),
        organization: this.context.org.id,
      },
      { $set: { eventId: event.id, eventDate: event.date, dateUpdated: now } },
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

  // Reopens settled rows by id. A recipient who holds an open row again keeps
  // it: the fold index refuses the reopen, and that row stands.
  public async dangerousReopen(ids: string[], now: Date) {
    let reopened = 0;
    for (const id of ids) {
      try {
        const res = await this._dangerousGetCollection().updateOne(
          { organization: this.context.org.id, id, open: false },
          { $set: { open: true, resolvedAt: null, dateUpdated: now } },
        );
        reopened += res.modifiedCount;
      } catch (e) {
        if ((e as { code?: unknown }).code !== 11000) throw e;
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
