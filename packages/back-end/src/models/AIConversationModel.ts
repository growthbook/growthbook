import {
  AIConversationInterface,
  AIConversationWithoutMessages,
  aiConversationValidator,
} from "shared/validators";
import { UpdateProps } from "shared/types/base-model";
import type { AIChatMessage } from "shared/ai-chat";
import type { ObjectId } from "mongodb";
import { getCollection } from "back-end/src/util/mongo.util";
import { logger } from "back-end/src/util/logger";
import {
  getOrgAiChatRetentionCutoff,
  getOrgProductAnalyticsRetentionCutoff,
  scrubExpiredConversationMessages,
} from "back-end/src/util/productAnalyticsRetention";
import { MakeModelClass } from "./BaseModel";

const COLLECTION_NAME = "aiconversations";

// What a scrub sweep removes: result rows in tool results (the product
// analytics policy) or assistant reply text (the AI chat policy). Each has its
// own marker, so turning one policy on later still sweeps chats the other
// already swept.
export type ConversationScrubKind = "results" | "replies";
const SWEEP_MARKER = {
  results: "toolResultsExpiredThrough",
  replies: "repliesExpiredThrough",
} as const;

// Conversations that may hold content past the cutoff not yet scrubbed:
// never swept, or written to since the last sweep. Sweeping sets the marker to
// the cutoff, so a run never picks the same conversation twice.
function expiredFilter(
  kind: ConversationScrubKind,
  organizations: string[],
  cutoff: Date,
) {
  const marker = SWEEP_MARKER[kind];
  return {
    organization: { $in: organizations },
    dateCreated: { $lt: cutoff },
    $or: [
      { [marker]: { $exists: false } },
      {
        [marker]: { $lt: cutoff },
        $expr: { $lt: ["$" + marker, "$dateUpdated"] },
      },
    ],
  };
}

// Chats with no activity since the cutoff. Every turn and stream writes
// dateUpdated; opening a chat or rating a reply does not.
function inactiveFilter(organizations: string[], cutoff: Date) {
  return {
    organization: { $in: organizations },
    dateUpdated: { $lt: cutoff },
  };
}

function isInactive(doc: AIConversationInterface, cutoff: Date): boolean {
  return doc.dateUpdated < cutoff;
}

// Where a scrub sweep is within one run. Swept conversations stay in the
// dateCreated range, so each batch resumes after the last one it saw rather
// than reading them all again.
export type ConversationScrubCursor = {
  dateCreated: Date;
  _id: ObjectId;
} | null;

function afterCursor(cursor: ConversationScrubCursor) {
  if (!cursor) return {};
  return {
    $or: [
      { dateCreated: { $gt: cursor.dateCreated } },
      { dateCreated: cursor.dateCreated, _id: { $gt: cursor._id } },
    ],
  };
}

const BaseClass = MakeModelClass({
  schema: aiConversationValidator,
  collectionName: COLLECTION_NAME,
  idPrefix: "conv_",
  globallyUniquePrimaryKeys: true,
  // Rating a reply isn't activity, so it must not keep a chat from expiring
  skipDateUpdatedFields: ["feedback"],
  additionalIndexes: [
    {
      fields: { userId: 1, organization: 1, agentType: 1, dateCreated: -1 },
    },
    // The retention job's range scans, over the orgs that opted in. _id is
    // the scrub sweep's tiebreak, so paging through it needs no in-memory sort.
    { fields: { organization: 1, dateCreated: 1, _id: 1 } },
    { fields: { organization: 1, dateUpdated: 1 } },
  ],
  defaultValues: {
    agentType: "product-analytics",
  },
});

export class AIConversationModel extends BaseClass {
  public static async dangerousGetOldestActivityForOrgs(
    organizations: string[],
  ): Promise<Date | null> {
    const doc = await getCollection(COLLECTION_NAME).findOne(
      { organization: { $in: organizations } },
      { projection: { dateUpdated: 1 }, sort: { dateUpdated: 1 } },
    );
    return doc?.dateUpdated ?? null;
  }

  // For the retention job. The filter is re-applied on delete, so a chat
  // that became active again since the read is kept.
  public static async dangerousDeleteInactiveForOrgs(
    organizations: string[],
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    const collection = getCollection(COLLECTION_NAME);
    const filter = inactiveFilter(organizations, cutoff);
    const docs = await collection
      .find(filter, {
        projection: { _id: 1 },
        sort: { dateUpdated: 1 },
        limit,
      })
      .toArray();
    if (!docs.length) return 0;
    const res = await collection.deleteMany({
      ...filter,
      _id: { $in: docs.map((d) => d._id) },
    });
    return res.deletedCount;
  }

  // For the retention job, which has no request context. Raw writes on
  // purpose: no dateUpdated change. Each write is guarded on the dateUpdated
  // it read, so a chat turn saved meanwhile is never overwritten; that
  // conversation is swept again on a later run.
  public static async dangerousScrubExpiredForOrgs(
    kind: ConversationScrubKind,
    organizations: string[],
    cutoff: Date,
    limit: number,
    after: ConversationScrubCursor = null,
  ): Promise<{
    seen: number;
    scrubbed: number;
    results: number;
    replies: number;
    last: ConversationScrubCursor;
  }> {
    const collection = getCollection(COLLECTION_NAME);
    const docs = await collection
      .find(
        {
          $and: [
            expiredFilter(kind, organizations, cutoff),
            afterCursor(after),
          ],
        },
        {
          projection: { _id: 1, messages: 1, dateUpdated: 1, dateCreated: 1 },
          sort: { dateCreated: 1, _id: 1 },
          limit,
        },
      )
      .toArray();
    let scrubbed = 0;
    let results = 0;
    let replies = 0;
    for (const doc of docs) {
      try {
        const changed = scrubExpiredConversationMessages(
          doc.messages as AIChatMessage[] | undefined,
          kind === "results"
            ? { results: cutoff, replies: null }
            : { results: null, replies: cutoff },
        );
        const paths = Object.keys(changed);
        const res = await collection.updateOne(
          { _id: doc._id, dateUpdated: doc.dateUpdated ?? null },
          { $set: { ...changed, [SWEEP_MARKER[kind]]: cutoff } },
        );
        if (res.modifiedCount && paths.length) {
          scrubbed++;
          results += paths.filter((p) => p.endsWith(".result")).length;
          replies += paths.filter((p) => p.endsWith(".contentExpired")).length;
        }
      } catch (e) {
        // One bad document must not stall the sweep for the rest
        logger.warn(
          { err: e, conversation: doc._id.toHexString(), kind },
          "Could not scrub an AI conversation for data retention",
        );
      }
    }
    const lastDoc = docs[docs.length - 1];
    return {
      seen: docs.length,
      scrubbed,
      results,
      replies,
      last: lastDoc
        ? { dateCreated: lastDoc.dateCreated, _id: lastDoc._id }
        : after,
    };
  }

  // Under each policy the org turned on, past retention reads as removed on
  // every path, even before the job runs
  protected migrate(legacyDoc: unknown): AIConversationInterface {
    const doc = legacyDoc as AIConversationInterface;
    scrubExpiredConversationMessages(doc.messages as AIChatMessage[], {
      results: getOrgProductAnalyticsRetentionCutoff(this.context.org),
      replies: getOrgAiChatRetentionCutoff(this.context.org),
    });
    return doc;
  }

  protected canRead(doc: AIConversationInterface): boolean {
    // Under the AI chat policy, an inactive chat reads as deleted even before
    // the job deletes it
    const cutoff = getOrgAiChatRetentionCutoff(this.context.org);
    if (cutoff && isInactive(doc, cutoff)) return false;
    return doc.userId === this.context.userId;
  }

  /**
   * Deletes this user's chat with this id if it is inactive past retention.
   * Such a chat reads as missing, so a message sent to it starts a new chat
   * under the same id, which first needs the old document gone.
   */
  public async deleteIfInactive(id: string): Promise<void> {
    const cutoff = getOrgAiChatRetentionCutoff(this.context.org);
    if (!cutoff) return;
    await this._dangerousGetCollection().deleteOne({
      ...inactiveFilter([this.context.org.id], cutoff),
      id,
      userId: this.context.userId,
    });
  }

  protected canCreate(doc: AIConversationInterface): boolean {
    return doc.userId === this.context.userId;
  }

  protected canUpdate(
    existing: AIConversationInterface,
    _updates: UpdateProps<AIConversationInterface>,
  ): boolean {
    return existing.userId === this.context.userId;
  }

  protected canDelete(existing: AIConversationInterface): boolean {
    return existing.userId === this.context.userId;
  }

  // Avoid loading the embedded messages for this periodic update.
  public async touchStreamedAt(
    id: string,
  ): Promise<{ isStreaming: boolean } | null> {
    const now = new Date();
    const { value } = await this._dangerousGetCollection().findOneAndUpdate(
      { organization: this.context.org.id, id, userId: this.context.userId },
      { $set: { lastStreamedAt: now, dateUpdated: now } },
      { returnDocument: "after", projection: { isStreaming: 1 } },
    );
    if (!value) return null;

    return { isStreaming: !!value.isStreaming };
  }

  /**
   * Returns all non-empty conversations for the current user, sorted
   * newest-first, without loading the messages array.
   * When `agentType` is provided, only conversations for that agent are returned.
   */
  public async listByUser(
    agentType?: string,
  ): Promise<AIConversationWithoutMessages[]> {
    const query: Record<string, unknown> = { userId: this.context.userId };
    if (agentType) {
      query.agentType = agentType;
    }
    const docs = await this._find(query, {
      sort: { dateCreated: -1 },
      projection: { messages: 0 },
    });
    return docs as unknown as AIConversationWithoutMessages[];
  }
}
