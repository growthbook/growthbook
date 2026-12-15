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

/*
 * An import's lifecycle, and the function behind each step:
 *
 * 1. Queued: `createIfNoneRunning` inserts it with status "running" and no
 *    runStarted. A Saved Group has at most one running import.
 * 2. Running: the job's `claimQueued` sets runStarted. The query runner then
 *    renews its heartbeat every 30 seconds with `expireOrHeartbeat`.
 * 3. Publishing: the runner's last heartbeat sets publishStarted, and the
 *    one-hour limit stops applying, so a publish isn't cut off halfway.
 * 4. Ended: `endImport` saves success or error. An import that has expired
 *    is failed instead by `expireOrHeartbeat`, called by its own runner or by
 *    `expireIfDead` from anyone else, and `cleanUpExpiredImport` cleans up.
 *
 * Expired: its heartbeat is older than WAREHOUSE_IMPORT_STALE_MS (its process
 * died), or it has run past MAX_WAREHOUSE_IMPORT_RUN_MS without publishing.
 */

// The query runner renews an import's heartbeat every 30 seconds, so this
// allows a few missed renewals before the import counts as dead.
export const WAREHOUSE_IMPORT_STALE_MS = 2 * 60 * 1000; // 2 minutes

// A queued import (no runStarted yet) has no heartbeat while it waits for a
// job slot, so it's only given up on after this long in the queue.
export const QUEUED_WAREHOUSE_IMPORT_STALE_MS = 60 * 60 * 1000; // 1 hour

// A live heartbeat doesn't end an import whose warehouse query never returns,
// so a running import is given up on after this long whatever its heartbeat.
export const MAX_WAREHOUSE_IMPORT_RUN_MS = 60 * 60 * 1000; // 1 hour

/** The error to fail a running import with if it has expired, else null. */
function expiryError(existing: SavedGroupWarehouseImportInterface) {
  const staleAfterMs = existing.runStarted
    ? WAREHOUSE_IMPORT_STALE_MS
    : QUEUED_WAREHOUSE_IMPORT_STALE_MS;
  // A dead run first, so one that died early isn't told it ran too long.
  if (existing.heartbeat.getTime() < Date.now() - staleAfterMs) {
    return "The warehouse import stopped before it finished.";
  }
  if (
    !existing.publishStarted &&
    existing.runStarted &&
    existing.runStarted.getTime() < Date.now() - MAX_WAREHOUSE_IMPORT_RUN_MS
  ) {
    return "The warehouse import ran for over an hour, so it was stopped. Try a shorter date range.";
  }
  return null;
}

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

  /**
   * Fails a running import that has expired. Otherwise renews its heartbeat,
   * with `publishing` also setting publishStarted; only its runner passes a
   * heartbeat, since anyone else renewing it would keep a dead import alive.
   * Returns the import (status "error" if this expired it), or null if it had
   * already ended.
   */
  public expireOrHeartbeat(
    id: string,
    heartbeat: { publishing: boolean } | null,
  ) {
    // runStarted too: a queued import that starts running gets the shorter limit.
    const guard: (keyof SavedGroupWarehouseImportInterface)[] = [
      "status",
      "heartbeat",
      "runStarted",
      "publishStarted",
    ];
    return this.updateWithCas(id, guard, (existing) => {
      if (existing.status !== "running") return null;
      const error = expiryError(existing);
      if (error) return { status: "error", error };
      if (!heartbeat) return null;
      return {
        heartbeat: new Date(),
        ...(heartbeat.publishing && !existing.publishStarted
          ? { publishStarted: new Date() }
          : {}),
      };
    });
  }
}
