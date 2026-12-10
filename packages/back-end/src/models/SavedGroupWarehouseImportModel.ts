import {
  SavedGroupWarehouseImportInterface,
  savedGroupWarehouseImportValidator,
} from "shared/validators";
import { CreateProps, UpdateProps } from "shared/types/base-model";
import {
  ensureIndexOnce,
  isDuplicateKeyErrorForIndex,
} from "back-end/src/util/mongo.util";
import { MakeModelClass } from "./BaseModel";

// The query runner renews an import's heartbeat every 30 seconds, so this
// allows a few missed renewals before the import counts as dead.
export const WAREHOUSE_IMPORT_STALE_MS = 2 * 60 * 1000; // 2 minutes

// A queued import (no runStarted yet) has no heartbeat while it waits for a
// job slot, so it's only given up on after this long in the queue.
export const QUEUED_WAREHOUSE_IMPORT_STALE_MS = 60 * 60 * 1000; // 1 hour

// At most one running import per group. Starting one is inserting into this.
const RUNNING_IMPORT_INDEX = "organization_1_savedGroupId_1_running";

const BaseClass = MakeModelClass({
  schema: savedGroupWarehouseImportValidator,
  collectionName: "savedgroupwarehouseimports",
  idPrefix: "sgwimp_",
  globallyUniquePrimaryKeys: true,
  readonlyFields: [
    "savedGroupId",
    "createdBy",
    "source",
    "stagingKey",
    "fileName",
  ],
  // RUNNING_IMPORT_INDEX is built in beforeCreate, not here, so no import is
  // inserted without it.
});

/**
 * Entity to track imports of warehouse data into remote Saved Groups. Access is checked on the
 * Saved Group by `services/savedGroupWarehouseImports.ts`.
 *
 */
export class SavedGroupWarehouseImportModel extends BaseClass {
  protected canRead(): boolean {
    return true;
  }
  protected canCreate(): boolean {
    return true;
  }
  protected canUpdate(): boolean {
    return true;
  }
  protected canDelete(): boolean {
    return false;
  }

  protected async beforeCreate() {
    // The lock only holds if the index exists when the import is inserted.
    await ensureIndexOnce(
      this._dangerousGetCollection(),
      { organization: 1, savedGroupId: 1 },
      {
        name: RUNNING_IMPORT_INDEX,
        unique: true,
        partialFilterExpression: { status: "running" },
      },
    );
  }

  /** Starts an import, or returns null while the group has one running. */
  public async createIfNoneRunning(
    data: CreateProps<SavedGroupWarehouseImportInterface>,
  ): Promise<SavedGroupWarehouseImportInterface | null> {
    try {
      return await this.create(data);
    } catch (e) {
      if (isDuplicateKeyErrorForIndex(e, RUNNING_IMPORT_INDEX)) return null;
      throw e;
    }
  }

  /** The organization's running imports, queued ones included. */
  public getAllRunning() {
    return this._find({ status: "running" });
  }

  /**
   * The imports to show beside a group's versions, newest first: the running
   * one, and failures since `since` that nobody has dismissed.
   */
  public getShownForGroup(savedGroupId: string, since: Date, limit: number) {
    return this._find(
      {
        savedGroupId,
        $or: [
          { status: "running" },
          {
            status: "error",
            dateDismissed: { $exists: false },
            dateCreated: { $gte: since },
          },
        ],
      },
      { sort: { dateCreated: -1 }, limit },
    );
  }

  /** Hides a failed import from its group's list. Null unless it failed. */
  public dismissFailed(id: string) {
    return this.updateWithCas(id, ["status"], (existing) =>
      existing.status === "error" ? { dateDismissed: new Date() } : null,
    );
  }

  /** Applies the updates if the import is still running, else returns null. */
  public updateIfRunning(
    id: string,
    updates: UpdateProps<SavedGroupWarehouseImportInterface>,
  ) {
    return this.updateWithCas(id, ["status"], (existing) =>
      existing.status === "running" ? updates : null,
    );
  }

  /**
   * Fails a running import whose heartbeat has gone stale, and returns it, or
   * null if it's alive or already over.
   */
  public expireIfStale(id: string) {
    // runStarted too: a queued import that starts running gets the shorter limit.
    return this.updateWithCas(
      id,
      ["status", "heartbeat", "runStarted"],
      (existing) => {
        if (existing.status !== "running") return null;
        const staleAfterMs = existing.runStarted
          ? WAREHOUSE_IMPORT_STALE_MS
          : QUEUED_WAREHOUSE_IMPORT_STALE_MS;
        if (existing.heartbeat.getTime() >= Date.now() - staleAfterMs) {
          return null;
        }
        return {
          status: "error",
          error: "The warehouse import stopped before it finished.",
        };
      },
    );
  }

  /**
   * Starts running a queued import: sets runStarted and a fresh heartbeat, so
   * from now on it expires after WAREHOUSE_IMPORT_STALE_MS. Returns it, or null
   * if it isn't queued, because another job started it or it has ended.
   */
  public claimQueued(id: string) {
    return this.updateWithCas(id, ["status", "runStarted"], (existing) =>
      existing.status === "running" && !existing.runStarted
        ? { runStarted: new Date(), heartbeat: new Date() }
        : null,
    );
  }

  /** Renews a running import's heartbeat. False once it's no longer running. */
  public async touchHeartbeat(id: string): Promise<boolean> {
    const { matchedCount } = await this._dangerousGetCollection().updateOne(
      { organization: this.context.org.id, id, status: "running" },
      { $set: { heartbeat: new Date() } },
    );
    return matchedCount > 0;
  }
}
