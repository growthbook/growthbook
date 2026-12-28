import {
  DimensionFindingsInterface,
  DimensionFindingsEntry,
  MAX_FINDINGS_ERROR_LENGTH,
  dimensionFindingsValidator,
  dimensionFindingsEntry,
  isSafeDimensionFindingsKey,
} from "shared/enterprise";
import { MakeModelClass } from "back-end/src/models/BaseModel";
import { getCollection } from "back-end/src/util/mongo.util";

export const COLLECTION_NAME = "dimensionfindings";

/**
 * Zod keeps an optional key that was passed as undefined, and Mongo stores that
 * as null, which the schema rejects on the way back out. Drop those keys so a
 * stored entry always matches the validator.
 */
function parseDimensionFindingsEntry(entry: unknown): DimensionFindingsEntry {
  const parsed = dimensionFindingsEntry.parse(entry);
  return Object.fromEntries(
    Object.entries(parsed).filter(([, value]) => value !== undefined),
  ) as DimensionFindingsEntry;
}

/**
 * BaseModel parses against the schema on create and update only. These writes
 * go through `_dangerousGetCollection()`, so the key never meets the schema
 * that constrains it, and it is about to become an update path.
 */
function assertSafeDimensionKey(dimensionId: string): void {
  if (!isSafeDimensionFindingsKey(dimensionId)) {
    throw new Error(`Unsafe dimension key: ${dimensionId}`);
  }
}

const BaseClass = MakeModelClass({
  schema: dimensionFindingsValidator,
  collectionName: COLLECTION_NAME,
  idPrefix: "dfnd_",
  globallyUniquePrimaryKeys: true,
  readonlyFields: ["experiment", "phase", "snapshotId"],
  additionalIndexes: [
    { fields: { organization: 1, snapshotId: 1 }, unique: true },
    { fields: { organization: 1, experiment: 1, phase: 1, dateCreated: -1 } },
  ],
  defaultValues: { completedAt: null },
  // No audit log: these are machine-written and high-volume.
});

export class DimensionFindingsModel extends BaseClass {
  // An update's DAG names its findings document before the document is stored.
  public generateId(): string {
    return this._generateId();
  }

  public async getBySnapshotId(
    snapshotId: string,
  ): Promise<DimensionFindingsInterface | null> {
    return this._findOne({ snapshotId });
  }

  // For the bulk REST endpoint.
  public async getBySnapshotIds(
    snapshotIds: string[],
  ): Promise<DimensionFindingsInterface[]> {
    if (!snapshotIds.length) return [];
    return this._find({ snapshotId: { $in: snapshotIds } });
  }

  public async getLatestByExperimentPhase(
    experiment: string,
    phase: number,
    limit = 1,
  ): Promise<DimensionFindingsInterface[]> {
    if (typeof experiment !== "string" || !experiment) return [];
    if (typeof phase !== "number" || !Number.isInteger(phase)) return [];
    return this._find(
      { experiment, phase },
      { sort: { dateCreated: -1 }, limit, bypassReadPermissionChecks: true },
    );
  }

  public async prepareDimensionFindingsEntry(
    snapshotId: string,
    dimensionId: string,
    entry: Omit<DimensionFindingsEntry, "status">,
  ): Promise<boolean> {
    return this.storeDimensionFindingsEntry(snapshotId, dimensionId, {
      ...entry,
      status: "prepared",
    });
  }

  // Stores the entry as succeeded in one update. With prepare and then
  // promote, the document could be completed between the two calls, and the
  // entry would stay prepared.
  public async publishDimensionFindingsEntry(
    snapshotId: string,
    dimensionId: string,
    entry: Omit<DimensionFindingsEntry, "status">,
  ): Promise<boolean> {
    return this.storeDimensionFindingsEntry(snapshotId, dimensionId, {
      ...entry,
      status: "succeeded",
    });
  }

  private async storeDimensionFindingsEntry(
    snapshotId: string,
    dimensionId: string,
    entry: DimensionFindingsEntry,
  ): Promise<boolean> {
    assertSafeDimensionKey(dimensionId);
    const parsed = parseDimensionFindingsEntry(entry);

    const result = await this._dangerousGetCollection().updateOne(
      {
        organization: this.context.org.id,
        snapshotId,
        completedAt: null,
        [`dimensions.${dimensionId}`]: { $exists: true },
        [`dimensions.${dimensionId}.status`]: { $ne: "succeeded" },
      },
      {
        $set: {
          [`dimensions.${dimensionId}`]: parsed,
          dateUpdated: new Date(),
        },
      },
    );
    return result.matchedCount > 0;
  }

  public async promoteDimensionFindingsEntry(
    snapshotId: string,
    dimensionId: string,
    breakdownSnapshotId: string,
  ): Promise<boolean> {
    assertSafeDimensionKey(dimensionId);

    const result = await this._dangerousGetCollection().updateOne(
      {
        organization: this.context.org.id,
        snapshotId,
        completedAt: null,
        [`dimensions.${dimensionId}.status`]: "prepared",
        [`dimensions.${dimensionId}.snapshotId`]: breakdownSnapshotId,
      },
      {
        $set: {
          [`dimensions.${dimensionId}.status`]: "succeeded",
          dateUpdated: new Date(),
        },
      },
    );
    return result.matchedCount > 0;
  }

  /**
   * Marks one dimension failed. Never touches a succeeded entry, or rows that
   * another attempt prepared: only that attempt's own failure may discard them.
   * Another attempt's failure can be replaced, so a retry that also fails
   * leaves its own snapshot id and error.
   */
  public async markDimensionFindingsFailed(
    snapshotId: string,
    dimensionId: string,
    {
      breakdownSnapshotId,
      error,
    }: { breakdownSnapshotId?: string; error: string },
  ): Promise<boolean> {
    assertSafeDimensionKey(dimensionId);
    const parsed = parseDimensionFindingsEntry({
      status: "failed",
      // The entry's snapshotId is the breakdown's, not the update's.
      snapshotId: breakdownSnapshotId,
      error: error.slice(0, MAX_FINDINGS_ERROR_LENGTH),
      testsRun: 0,
      testsByMetric: {},
      findings: null,
    });

    const result = await this._dangerousGetCollection().updateOne(
      {
        organization: this.context.org.id,
        snapshotId,
        [`dimensions.${dimensionId}`]: { $exists: true },
        [`dimensions.${dimensionId}.status`]: { $ne: "succeeded" },
        $or: [
          // Null matches a missing key, so an entry no attempt owns stays
          // writable.
          {
            [`dimensions.${dimensionId}.snapshotId`]: {
              $in: breakdownSnapshotId ? [null, breakdownSnapshotId] : [null],
            },
          },
          // An earlier attempt's failure holds no rows to protect, and the
          // latest attempt's error is the one worth keeping.
          { [`dimensions.${dimensionId}.status`]: "failed" },
        ],
      },
      {
        $set: {
          [`dimensions.${dimensionId}`]: parsed,
          dateUpdated: new Date(),
        },
      },
    );
    return result.matchedCount > 0;
  }

  public async updateOnPhaseDelete(
    experiment: string,
    phase: number,
  ): Promise<void> {
    if (typeof experiment !== "string" || !experiment) return;
    if (typeof phase !== "number" || !Number.isInteger(phase)) return;
    const organization = this.context.org.id;
    const collection = this._dangerousGetCollection();

    await collection.deleteMany({ organization, experiment, phase });
    await collection.updateMany(
      { organization, experiment, phase: { $gt: phase } },
      { $inc: { phase: -1 }, $set: { dateUpdated: new Date() } },
    );
  }

  /** Cross-tenant read for the DAG job's sweep. */
  public static async dangerousFindCompletionByIds(
    ids: string[],
  ): Promise<Pick<DimensionFindingsInterface, "id" | "completedAt">[]> {
    if (!ids.length) return [];
    const docs = await getCollection<DimensionFindingsInterface>(
      COLLECTION_NAME,
    )
      .find({ id: { $in: ids } }, { projection: { id: 1, completedAt: 1 } })
      .toArray();
    return docs.map(({ id, completedAt }) => ({ id, completedAt }));
  }

  /** Cross-tenant write for the DAG job's sweep. */
  public static async dangerousMarkComplete(id: string): Promise<void> {
    await getCollection(COLLECTION_NAME).updateOne(
      { id, completedAt: null },
      { $set: { completedAt: new Date(), dateUpdated: new Date() } },
    );
  }

  public async markComplete(id: string): Promise<boolean> {
    const result = await this._dangerousGetCollection().updateOne(
      {
        organization: this.context.org.id,
        id,
        completedAt: null,
      },
      { $set: { completedAt: new Date(), dateUpdated: new Date() } },
    );
    return result.matchedCount > 0;
  }

  public async deleteBySnapshotIds(snapshotIds: string[]): Promise<void> {
    if (!snapshotIds.length) return;
    await this._dangerousGetCollection().deleteMany({
      organization: this.context.org.id,
      snapshotId: { $in: snapshotIds },
    });
  }

  protected hasPremiumFeature(): boolean {
    return this.context.hasPremiumFeature("dimension-findings");
  }

  protected canRead(doc: DimensionFindingsInterface) {
    const { experiment } = this.getForeignRefs(doc, false);
    if (!experiment) return false;
    return this.context.permissions.canReadSingleProjectResource(
      experiment.project,
    );
  }
  // Writes only ever come from server-side update code, never a request body.
  protected canCreate() {
    return true;
  }
  protected canUpdate() {
    return true;
  }
  protected canDelete() {
    return true;
  }
}
