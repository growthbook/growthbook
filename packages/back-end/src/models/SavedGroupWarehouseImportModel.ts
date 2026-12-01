import {
  SavedGroupWarehouseImportInterface,
  savedGroupWarehouseImportValidator,
} from "shared/validators";
import { CreateProps, UpdateProps } from "shared/types/base-model";
import {
  ensureIndexOnce,
  isDuplicateKeyErrorForIndex,
} from "back-end/src/util/mongo.util";
import { WAREHOUSE_IMPORT_STALE_MS } from "back-end/src/services/savedGroupWarehouseImports.util";
import { MakeModelClass } from "./BaseModel";

// At most one running import per group. Starting one is inserting into this.
const RUNNING_IMPORT_INDEX = "organization_1_savedGroupId_1_running";

const BaseClass = MakeModelClass({
  schema: savedGroupWarehouseImportValidator,
  collectionName: "savedgroupwarehouseimports",
  idPrefix: "sgwimp_",
  globallyUniquePrimaryKeys: true,
  readonlyFields: ["savedGroupId", "createdBy", "source"],
  // RUNNING_IMPORT_INDEX is built in beforeCreate, not here, so no import is
  // inserted without it.
});

/**
 * Imports of warehouse data into remote Saved Groups. Access is checked on the
 * Saved Group by `services/savedGroupWarehouseImports.ts`, the only caller.
 *
 * An import only ever changes while it's running: every write after it's
 * created checks that, so a stale import can't be both failed and finished.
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

  public getRunning(savedGroupId: string) {
    return this._findOne({ savedGroupId, status: "running" });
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
    return this.updateWithCas(id, ["status", "heartbeat"], (existing) =>
      existing.status === "running" &&
      existing.heartbeat.getTime() < Date.now() - WAREHOUSE_IMPORT_STALE_MS
        ? {
            status: "error",
            error:
              "The warehouse import stopped before it finished. Start a new one.",
          }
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
