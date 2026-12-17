import type { Filter, Document } from "mongodb";
import { teamsForMember } from "shared/permissions";
import {
  NotificationEntity,
  NotificationInterface,
  NotificationRecipient,
  NotificationType,
  notificationSchema,
  recipientKey,
  recipientSchema,
  toEntity,
  toRecipient,
} from "shared/validators";
import { dbSafeBulkWrite } from "back-end/src/util/mongo.util";
import {
  entityFilter,
  type FoldFields,
} from "back-end/src/notifications/entities";
import { inboxFilter } from "back-end/src/notifications/inbox";
import type { Answer } from "back-end/src/notifications/definitions/reviews.shared";
import {
  NOTIFICATION_INDEXES,
  closeWrites,
  foldOps,
  holdOpenWrite,
  isDuplicateKey,
  myMentionsFilter,
  myRowsLikeFilter,
  relevantRowsQuery,
  pageQuery,
  pointAtWrite,
  readWrites,
  recipientsOf,
  reopenWrite,
  settledInsertOps,
  type NotificationCursor,
  type PageFilters,
  type ResolvedState,
  type RowDraft,
} from "back-end/src/notifications/rowQueries";
import { MakeModelClass } from "./BaseModel";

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

  private async myInboxFilter() {
    return inboxFilter(
      await this.context.models.userNotificationSettings.getMine(),
    );
  }

  public async getPage({
    cursor,
    limit,
    state = null,
    inboxOnly = false,
    recipients = null,
    ...filters
  }: {
    cursor: NotificationCursor | null;
    limit: number;
    state?: ResolvedState | null;
    inboxOnly?: boolean;
    // recipientKeys to narrow mine to.
    recipients?: string[] | null;
  } & Omit<PageFilters, "state" | "inbox">): Promise<NotificationInterface[]> {
    const mine = this.myRecipients().filter(
      (r) => !recipients || recipients.includes(recipientKey(r)),
    );
    if (!mine.length) return [];
    const { filter, sort } = pageQuery(this.context.org.id, mine, cursor, {
      ...filters,
      inbox: inboxOnly ? await this.myInboxFilter() : null,
      state: state && { is: state, userId: this.context.userId },
    });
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

  // Bounded walk for the badge: what the bell shows by default.
  public async getRelevantRows(
    limit: number,
    exceptTypes: string[] = [],
  ): Promise<NotificationInterface[]> {
    const mine = this.myRecipients();
    if (!mine.length) return [];
    const { filter, sort } = relevantRowsQuery(
      this.context.org.id,
      mine,
      this.context.userId,
      await this.myInboxFilter(),
      exceptTypes,
    );
    const docs = await this._dangerousGetCollection()
      .find(filter)
      .sort(sort)
      .limit(limit)
      .toArray();
    return this.toRows(docs).filter((r) => this.isMine(r.recipient));
  }

  private readWrites(scope: Filter<Document>) {
    const mine = this.myRecipients();
    if (!mine.length) return null;
    return readWrites({
      organization: this.context.org.id,
      userId: this.context.userId,
      mine,
      scope,
      now: new Date(),
    });
  }

  public async markRead(id: string): Promise<boolean> {
    const writes = this.readWrites({ id });
    if (!writes) return false;
    const collection = this._dangerousGetCollection();
    const own = await collection.updateOne(
      writes.own.filter,
      writes.own.update,
    );
    const changed =
      own.modifiedCount > 0 ||
      (await collection.updateOne(writes.rest.filter, writes.rest.update))
        .modifiedCount > 0;
    if (changed) await this.bumpMine();
    return changed;
  }

  // Resolves my rows about one entity (a revision), or only one type of them.
  // Whether any changed.
  public async markReadAbout(
    entity: NotificationEntity,
    type?: NotificationType,
  ): Promise<boolean> {
    const writes = this.readWrites({
      ...entityFilter(toEntity(entity)),
      ...(type ? { type } : {}),
    });
    if (!writes) return false;
    const collection = this._dangerousGetCollection();
    const own = await collection.updateMany(
      writes.own.filter,
      writes.own.update,
    );
    const rest = await collection.updateMany(
      writes.rest.filter,
      writes.rest.update,
    );
    const changed = own.modifiedCount + rest.modifiedCount > 0;
    if (changed) await this.bumpMine();
    return changed;
  }

  // Marks every row for me and my teams created up to `before` read by me.
  public async markAllRead(
    before: Date,
    { inboxOnly = false }: { inboxOnly?: boolean } = {},
  ): Promise<void> {
    const writes = this.readWrites({
      dateCreated: { $lte: before },
      ...(inboxOnly ? { $and: [await this.myInboxFilter()] } : {}),
    });
    if (!writes) return;
    const collection = this._dangerousGetCollection();
    await collection.updateMany(writes.own.filter, writes.own.update);
    await collection.updateMany(writes.rest.filter, writes.rest.update);
    await this.bumpMine();
  }

  // My reads change only my badge, even on a team's row.
  private bumpMine() {
    if (!this.context.userId) return;
    return this.context.models.notificationBadgeStates.dangerousBump([
      { type: "user", userId: this.context.userId },
    ]);
  }

  // A pipeline write changes the badge of each recipient whose rows it
  // touches; read them before the write, which may delete them.
  private async recipientsWhere(
    filter: Filter<Document>,
  ): Promise<NotificationRecipient[]> {
    const found = await this._dangerousGetCollection().distinct("recipient", {
      ...filter,
      organization: this.context.org.id,
    });
    return found.flatMap((r) => {
      const parsed = recipientSchema.safeParse(r);
      return parsed.success ? [parsed.data] : [];
    });
  }

  private async changed(
    n: number,
    recipients: NotificationRecipient[],
  ): Promise<number> {
    if (n > 0) {
      await this.context.models.notificationBadgeStates.dangerousBump(
        recipients,
      );
    }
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
    const recipients = await this.recipientsWhere(writes.close.filter);
    const collection = this._dangerousGetCollection();
    const res = await collection.updateMany(
      writes.close.filter,
      writes.close.update,
    );
    if (writes.date) {
      await collection.updateMany(writes.date.filter, writes.date.update);
    }
    return this.changed(res.modifiedCount, recipients);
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
  public async dangerousSettleByIds(ids: string[], now: Date) {
    if (!ids.length) return 0;
    return this.dangerousClose({ id: { $in: ids } }, now);
  }

  public async dangerousPointAt(
    filter: Filter<Document>,
    event: { id: string; date: Date },
    now: Date,
  ) {
    const write = pointAtWrite(this.context.org.id, filter, event, now);
    const recipients = await this.recipientsWhere(write.filter);
    const res = await this._dangerousGetCollection().updateMany(
      write.filter,
      write.update,
    );
    return this.changed(res.modifiedCount, recipients);
  }

  public async dangerousRemove(filter: Filter<Document>) {
    const recipients = await this.recipientsWhere(filter);
    const res = await this._dangerousGetCollection().deleteMany({
      ...filter,
      organization: this.context.org.id,
    });
    return this.changed(res.deletedCount, recipients);
  }

  // Reopens settled rows by id (see reopenWrite). A recipient who holds an
  // open row again keeps it: the fold index refuses the reopen, and that row
  // stands.
  public async dangerousReopen(
    ids: string[],
    now: Date,
    eventDate: Date | null = null,
  ) {
    if (!ids.length) return 0;
    const recipients = await this.recipientsWhere({ id: { $in: ids } });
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
    return this.changed(reopened, recipients);
  }

  // Every row this event wrote or last folded into. An edit is not one.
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
      await this.changed(
        1,
        drafts.map((d) => d.recipient),
      );
    }
  }

  // See settledInsertOps. A closed row changes no badge.
  public async dangerousInsertSettled(
    drafts: (RowDraft & { answer: Answer })[],
    now: Date,
  ): Promise<void> {
    if (!drafts.length) return;
    await dbSafeBulkWrite(
      this._dangerousGetCollection(),
      settledInsertOps(this.context.org.id, drafts, now),
      { ordered: false },
    );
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
