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
 * An import's lifecycle:
 *
 * 1. Queued: `createIfNoneRunning` inserts it with status "running" and no
 *    runStarted. A Saved Group has at most one running import.
 * 2. Running: the job's `claimQueued` sets runStarted, and the query runner
 *    starts the warehouse query.
 * 3. Publishing: the runner calls `disableTimeLimit`, then turns the members
 *    file into a new version of the Saved Group.
 * 4. Ended: `endImport` saves success or error, or one of two rules fails it
 *    first:
 *
 * - The time limit, checked by the import's own runner every 30 seconds
 *   (`failIfOverTimeLimit`): an import running longer than
 *   WAREHOUSE_IMPORT_TIME_LIMIT_MS is failed, unless its time limit was
 *   disabled. Disabling it is one atomic update, so the time limit can't fail
 *   an import partway through publishing.
 * - A dead process, checked by anyone else (`failIfDead`): the runner renews
 *   the heartbeat every 30 seconds (`renewHeartbeat`), so an import whose
 *   heartbeat is older than WAREHOUSE_IMPORT_STALE_MS has lost its process.
 *
 * An import failed by either rule is "expired". The Agenda job that runs it
 * and the warehouse query have lifetimes of their own; neither ends the import.
 */

// The runner renews an import's heartbeat every 30 seconds, so this allows a
// few missed renewals before its process counts as dead.
export const WAREHOUSE_IMPORT_STALE_MS = 2 * 60 * 1000; // 2 minutes

// A queued import (no runStarted yet) has no heartbeat while it waits for a
// job slot, so it's only given up on after this long in the queue.
export const QUEUED_WAREHOUSE_IMPORT_STALE_MS = 60 * 60 * 1000; // 1 hour

// A live heartbeat doesn't end an import whose warehouse query never returns,
// so its runner fails it after this long.
export const WAREHOUSE_IMPORT_TIME_LIMIT_MS = 60 * 60 * 1000; // 1 hour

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
   * from now on it is dead after WAREHOUSE_IMPORT_STALE_MS. Returns it, or null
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
  public async renewHeartbeat(id: string): Promise<boolean> {
    const { matchedCount } = await this._dangerousGetCollection().updateOne(
      { organization: this.context.org.id, id, status: "running" },
      { $set: { heartbeat: new Date() } },
    );
    return matchedCount > 0;
  }

  /**
   * Fails a running import that has run past WAREHOUSE_IMPORT_TIME_LIMIT_MS,
   * unless its time limit was disabled. Returns it if this failed it.
   */
  public failIfOverTimeLimit(id: string) {
    return this.updateWithCas(
      id,
      ["status", "runStarted", "timeLimitDisabled"],
      (existing) =>
        existing.status === "running" &&
        existing.runStarted &&
        !existing.timeLimitDisabled &&
        existing.runStarted.getTime() <
          Date.now() - WAREHOUSE_IMPORT_TIME_LIMIT_MS
          ? {
              status: "error",
              error:
                "The warehouse import ran for over an hour, so it was stopped. Try a shorter date range.",
            }
          : null,
    );
  }

  /**
   * Stops the time limit applying to a running import. False if the import
   * was already failed, by the time limit or anything else.
   */
  public async disableTimeLimit(id: string): Promise<boolean> {
    const disabled = await this.updateWithCas(id, ["status"], (existing) =>
      existing.status === "running" ? { timeLimitDisabled: true } : null,
    );
    return disabled !== null;
  }

  /**
   * Fails a running import whose heartbeat is stale, because its process
   * died. Returns it if this failed it.
   */
  public failIfDead(id: string) {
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
}
