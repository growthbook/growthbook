import {
  ExperimentSignalsDimension,
  ExperimentSignalsInterface,
  experimentSignalsDimension,
  experimentSignalsValidator,
  isSafeSignalsDimensionKey,
} from "shared/enterprise";
import { MakeModelClass } from "back-end/src/models/BaseModel";

export const COLLECTION_NAME = "experimentsignals";

// Runner errors can carry SQL and warehouse detail, and this document is read
// by the UI and the REST API.
const MAX_ERROR_LENGTH = 500;

/**
 * Zod keeps an optional key that was passed as undefined, and Mongo stores that
 * as null, which the schema rejects on the way back out. Drop those keys so a
 * stored entry always matches the validator.
 */
function parseDimensionEntry(entry: unknown): ExperimentSignalsDimension {
  const parsed = experimentSignalsDimension.parse(entry);
  return Object.fromEntries(
    Object.entries(parsed).filter(([, value]) => value !== undefined),
  ) as ExperimentSignalsDimension;
}

// TypeScript's `string` is erased at runtime and these reach a query or an
// update path directly, so an id that is really an object (`{ $ne: null }` from
// a request body) would be read as an operator.
function isSnapshotId(snapshotId: string): boolean {
  return typeof snapshotId === "string";
}

/**
 * The two atomic writes build their filter and update path from these and
 * bypass Zod and the permission hooks, so both are checked first. Kept in one
 * helper so the two writes cannot drift apart.
 */
function assertSafeWriteTarget(snapshotId: string, dimensionId: string): void {
  if (!isSnapshotId(snapshotId)) {
    throw new Error("Signals snapshot id must be a string");
  }
  if (!isSafeSignalsDimensionKey(dimensionId)) {
    throw new Error(`Unsafe signals dimension key: ${dimensionId}`);
  }
}

const BaseClass = MakeModelClass({
  schema: experimentSignalsValidator,
  collectionName: COLLECTION_NAME,
  idPrefix: "sig_",
  globallyUniquePrimaryKeys: true,
  readonlyFields: ["experiment", "phase", "snapshotId"],
  additionalIndexes: [
    { fields: { organization: 1, snapshotId: 1 }, unique: true },
    { fields: { organization: 1, experiment: 1, phase: 1, dateCreated: -1 } },
  ],
  // No audit log: these are machine-written and high-volume, like dags.
});

export class ExperimentSignalsModel extends BaseClass {
  // create() cannot store a key that the atomic writes would refuse to address.
  protected async customValidation(doc: ExperimentSignalsInterface) {
    const unsafe = Object.keys(doc.dimensions).filter(
      (id) => !isSafeSignalsDimensionKey(id),
    );
    if (unsafe.length) {
      throw new Error(`Unsafe signals dimension keys: ${unsafe.join(", ")}`);
    }
  }

  public async getBySnapshotId(
    snapshotId: string,
  ): Promise<ExperimentSignalsInterface | null> {
    if (!isSnapshotId(snapshotId)) return null;
    return this._findOne({ snapshotId });
  }

  // For the bulk REST endpoint. Ids may come from a request body, so anything
  // that is not a string is dropped before it can reach the query as an operator.
  public async getBySnapshotIds(
    snapshotIds: string[],
  ): Promise<ExperimentSignalsInterface[]> {
    const ids = snapshotIds.filter((id) => typeof id === "string");
    if (!ids.length) return [];
    return this._find({ snapshotId: { $in: ids } });
  }

  /**
   * Replaces one dimension's entry, only where that dimension was planned.
   * Several breakdowns can finish at once, so this never reads the document
   * first and never rewrites the whole `dimensions` record.
   */
  public async setDimensionEntry(
    snapshotId: string,
    dimensionId: string,
    entry: ExperimentSignalsDimension,
  ): Promise<boolean> {
    assertSafeWriteTarget(snapshotId, dimensionId);
    const parsed = parseDimensionEntry(entry);

    const result = await this._dangerousGetCollection().updateOne(
      {
        organization: this.context.org.id,
        snapshotId,
        [`dimensions.${dimensionId}`]: { $exists: true },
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

  /**
   * Marks one dimension failed unless it is already done, so a late failure
   * from an earlier attempt cannot undo a retry that succeeded.
   */
  public async markDimensionFailed(
    snapshotId: string,
    dimensionId: string,
    {
      breakdownSnapshotId,
      error,
    }: { breakdownSnapshotId?: string; error: string },
  ): Promise<boolean> {
    assertSafeWriteTarget(snapshotId, dimensionId);
    const parsed = parseDimensionEntry({
      status: "failed",
      // The entry's snapshotId is the breakdown's, not the update's.
      snapshotId: breakdownSnapshotId,
      error: error.slice(0, MAX_ERROR_LENGTH),
      testsRun: 0,
      testsByMetric: {},
      signals: null,
    });

    const result = await this._dangerousGetCollection().updateOne(
      {
        organization: this.context.org.id,
        snapshotId,
        [`dimensions.${dimensionId}`]: { $exists: true },
        [`dimensions.${dimensionId}.status`]: { $ne: "done" },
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

  public async deleteBySnapshotIds(snapshotIds: string[]): Promise<void> {
    const ids = snapshotIds.filter((id) => typeof id === "string");
    if (!ids.length) return;
    await this._dangerousGetCollection().deleteMany({
      organization: this.context.org.id,
      snapshotId: { $in: ids },
    });
  }

  protected hasPremiumFeature(): boolean {
    return this.context.hasPremiumFeature("experiment-signals");
  }

  protected canRead(doc: ExperimentSignalsInterface) {
    const { experiment } = this.getForeignRefs(doc);
    return this.context.permissions.canReadSingleProjectResource(
      experiment?.project,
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
