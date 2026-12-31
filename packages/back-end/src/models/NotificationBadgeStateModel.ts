import type { AnyBulkWriteOperation, Document } from "mongodb";
import omit from "lodash/omit";
import {
  NotificationBadgeState,
  NotificationRecipient,
  notificationBadgeStateSchema,
  recipientKey,
  toRecipient,
  type ReviewerRef,
} from "shared/validators";
import { isDuplicateKeyError } from "back-end/src/util/mongo.util";
import { logger } from "back-end/src/util/logger";
import { MakeModelClass } from "./BaseModel";

const BaseClass = MakeModelClass({
  schema: notificationBadgeStateSchema,
  collectionName: "notificationbadgestates",
  idPrefix: "nbs_",
  globallyUniquePrimaryKeys: true,
  additionalIndexes: [
    { fields: { organization: 1, recipient: 1 }, unique: true },
  ],
});

const MAX_DISMISSED_WORK = 200;

export type DismissedWork = NonNullable<
  NotificationBadgeState["dismissedWork"]
>[number];

export class NotificationBadgeStateModel extends BaseClass {
  protected canRead(doc: NotificationBadgeState): boolean {
    return this.context.models.notifications.isMine(doc.recipient);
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

  public async getFor(
    recipients: NotificationRecipient[],
  ): Promise<Map<string, NotificationBadgeState>> {
    if (!recipients.length) return new Map();
    const docs = await this._dangerousGetCollection()
      .find({
        organization: this.context.org.id,
        recipient: { $in: recipients.map(toRecipient) },
      })
      .toArray();
    return new Map(
      docs.flatMap((doc) => {
        const parsed = notificationBadgeStateSchema.safeParse(omit(doc, "_id"));
        return parsed.success
          ? [[recipientKey(parsed.data.recipient), parsed.data] as const]
          : [];
      }),
    );
  }

  public async dangerousBump(recipients: NotificationRecipient[]) {
    const unique = new Map(recipients.map((r) => [recipientKey(r), r]));
    if (!unique.size) return;
    const now = new Date();
    const ops = [...unique.values()].map(
      (r): AnyBulkWriteOperation<Document> => ({
        updateOne: {
          filter: this.keyOf(r),
          update: {
            $inc: { version: 1 },
            $set: { dateUpdated: now },
            $setOnInsert: { ...this.inserted(now), badge: null },
          },
          upsert: true,
        },
      }),
    );
    await this.upsertAll(ops);
  }

  // Never fails the change. Teams are upserted: members' badges read a missing doc as unchanged.
  public async dangerousRecountFor(
    userIds: (string | null | undefined)[],
    reviewers: ReviewerRef[] = [],
  ) {
    const recipients = [
      ...[...new Set(userIds)].flatMap((userId) =>
        userId ? [{ type: "user" as const, userId }] : [],
      ),
      ...reviewers,
    ].map(toRecipient);
    if (!recipients.length) return;
    try {
      await this.dangerousBump(recipients.filter((r) => r.type === "team"));
      await this._dangerousGetCollection().updateMany(
        {
          organization: this.context.org.id,
          recipient: { $in: recipients.filter((r) => r.type === "user") },
        },
        { $inc: { version: 1 }, $set: { dateUpdated: new Date() } },
      );
    } catch (e) {
      logger.error(e, "Could not mark notification badges for a recount");
    }
  }

  public async getMyDismissedWork(): Promise<Map<string, DismissedWork>> {
    const me = { type: "user" as const, userId: this.context.userId };
    const state = (await this.getFor([me])).get(recipientKey(me));
    return new Map(state?.dismissedWork?.map((d) => [d.key, d]));
  }

  public async dismissMyWork(
    key: string,
    { byComment = false }: { byComment?: boolean } = {},
  ) {
    const now = new Date();
    const update: Document = {
      $inc: { version: 1 },
      $push: {
        dismissedWork: {
          $each: [{ key, at: now, byComment }],
          $slice: -MAX_DISMISSED_WORK,
        },
      },
      $set: { dateUpdated: now },
      $setOnInsert: { ...this.inserted(now), badge: null },
    };
    await this.upsertAll([
      {
        updateOne: {
          filter: this.keyOf({ type: "user", userId: this.context.userId }),
          update,
          upsert: true,
        },
      },
    ]);
  }

  public async restoreMyWork(key: string) {
    await this._dangerousGetCollection().updateOne(
      this.keyOf({ type: "user", userId: this.context.userId }),
      {
        $inc: { version: 1 },
        $pull: { dismissedWork: { key } } as Document,
        $set: { dateUpdated: new Date() },
      },
    );
  }

  public async dangerousSaveBadge(
    user: NotificationRecipient,
    badge: NonNullable<NotificationBadgeState["badge"]>,
  ) {
    const now = new Date();
    await this.upsertAll([
      {
        updateOne: {
          filter: this.keyOf(user),
          update: {
            $set: { badge, dateUpdated: now },
            $setOnInsert: { ...this.inserted(now), version: 0 },
          },
          upsert: true,
        },
      },
    ]);
  }

  private keyOf(r: NotificationRecipient) {
    return { organization: this.context.org.id, recipient: toRecipient(r) };
  }

  private inserted(now: Date) {
    return { id: this._generateId(), dateCreated: now };
  }

  // Two first writes race on the unique index; the loser retries as an update.
  private async upsertAll(ops: AnyBulkWriteOperation<Document>[]) {
    const collection = this._dangerousGetCollection();
    try {
      await collection.bulkWrite(ops, { ordered: false });
    } catch (e) {
      if (!isDuplicateKeyError(e)) throw e;
      await collection.bulkWrite(ops, { ordered: false });
    }
  }
}
