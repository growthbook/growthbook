import type { AnyBulkWriteOperation, Document } from "mongodb";
import {
  NotificationBadgeState,
  NotificationRecipient,
  notificationBadgeStateSchema,
  recipientKey,
  toRecipient,
} from "shared/validators";
import { isDuplicateKey } from "back-end/src/notifications/rowQueries";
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

// Written only by the notification pipeline and the badge endpoint.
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
        const parsed = notificationBadgeStateSchema.safeParse(
          Object.fromEntries(Object.entries(doc).filter(([k]) => k !== "_id")),
        );
        return parsed.success
          ? [[recipientKey(parsed.data.recipient), parsed.data] as const]
          : [];
      }),
    );
  }

  // Marks these recipients' badges as needing a recount.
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

  // Two first writes for one recipient race on the unique index; the loser
  // retries as an update of the doc the winner made.
  private async upsertAll(ops: AnyBulkWriteOperation<Document>[]) {
    const collection = this._dangerousGetCollection();
    try {
      await collection.bulkWrite(ops, { ordered: false });
    } catch (e) {
      if (!isDuplicateKey(e)) throw e;
      await collection.bulkWrite(ops, { ordered: false });
    }
  }
}
