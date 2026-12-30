import type {
  AnyBulkWriteOperation,
  BulkWriteOptions,
  CreateIndexesOptions,
  Document,
  Collection,
  IndexSpecification,
} from "mongodb";
import type { Document as MongooseDocument } from "mongoose";
import mongoose from "mongoose";
import { logger } from "./logger";
import { promiseAllChunks } from "./promise";

/**
 * Assists in migrating any field options that MongoDB has changed between major versions 3 and 4.
 * Replaces the query with an equivalent where keys that can be mapped 1-to-1 are replaced with their new values.
 *
 * Docs referenced:
 *  - v3 fields: https://mongodb.github.io/node-mongodb-native/3.7/reference/connecting/connection-settings/
 *  - v4 fields: https://mongodb.github.io/node-mongodb-native/4.16/interfaces/MongoClientOptions.html
 *
 * @return ResultDeprecatedKeysMigrationV3to4
 *
 * Unsupported deprecated fields that do not have 1-to-1 mappings.
 * Some fields no longer exist, while others are marked as deprecated in v4, which means they *could* be removed in the future.
 *
 * Note: Some v3 options were marked as deprecated but were included in v4 and not marked as deprecated. These have been ignored.
 *
 *  - autoReconnect: is no longer documented
 *  - reconnectTries: is no longer documented
 *  - reconnectInterval: is no longer documented
 *  - ha: is no longer documented
 *  - haInterval: is no longer documented
 *  - secondaryAcceptableLatencyMS: is no longer documented. Possibly related: maxStalenessSeconds
 *  - acceptableLatencyMS: is no longer documented. Possibly related: maxStalenessSeconds
 *  - connectWithNoPrimary: is no longer documented
 *  - w: still exists but is marked as deprecated -> writeConcern (incompatible types)
 *  - domainsEnabled: is no longer documented
 *  - bufferMaxEntries: is no longer documented
 *  - promiseLibrary: still exists but is marked as deprecated.
 *  - loggerLevel: still exists but is marked as deprecated.
 *  - logger: still exists but is marked as deprecated.
 */
export const getConnectionStringWithDeprecatedKeysMigratedForV3to4 = (
  uri: string,
): ResultDeprecatedKeysMigrationV3to4 => {
  const unsupportedV3FieldsInV4 = [
    "autoReconnect",
    "reconnectTries",
    "reconnectInterval",
    "ha",
    "haInterval",
    "secondaryAcceptableLatencyMS",
    "acceptableLatencyMS",
    "connectWithNoPrimary",
    "domainsEnabled",
    "bufferMaxEntries",
  ];
  const v3to4Mappings: Record<string, string> = {
    minSize: "minPoolSize",
    poolSize: "maxPoolSize",
    tlsinsecure: "tlsInsecure",

    /**
     * @deprecated use WriteConcern
     */
    wtimeout: "wtimeoutMS",

    /**
     * @deprecated use WriteConcern
     */
    j: "journal",

    appname: "appName",
  };

  try {
    const remapped: string[] = [];
    const [originalUrl, queryString] = uri.split("?");

    const searchParams = new URLSearchParams(queryString);

    // Replacements
    const entries = Object.entries(v3to4Mappings);
    entries.forEach(([oldKey, newKey]) => {
      const value = searchParams.get(oldKey);
      if (value) {
        remapped.push(oldKey);
        searchParams.set(newKey, value);
        searchParams.delete(oldKey);
      }
    });

    // Validation
    const unsupported: string[] = [];
    unsupportedV3FieldsInV4.forEach((oldKey) => {
      const value = searchParams.get(oldKey);
      if (value) {
        unsupported.push(oldKey);
      }
    });

    const modifiedParams = searchParams.toString();
    let modifiedUrl = originalUrl;
    if (modifiedParams) {
      modifiedUrl += "?" + modifiedParams;
    }

    return {
      url: modifiedUrl,
      success: true,
      remapped,
      unsupported,
    };
  } catch (e) {
    return {
      url: uri,
      success: false,
      remapped: [],
      unsupported: [],
    };
  }
};

/**
 * Result object for a MongoDB URI connection string migration attempt from v3 to v4.
 * Includes the modified URI, the deprecated old keys list, and whether the connection string modification was successful.
 */
type ResultDeprecatedKeysMigrationV3to4 = {
  /**
   * false when the URL fails to parse
   */
  success: boolean;

  /**
   * Modified URL
   */
  url: string;

  /**
   * Old keys that have been remapped
   */
  remapped: string[];

  /**
   * Old keys that do not have a suitable v4 equivalent and/or require manual remapping.
   */
  unsupported: string[];
};

export type ToInterface<T> = (doc: Document | (MongooseDocument & T)) => T;
export function removeMongooseFields<T>(
  doc: Document | (MongooseDocument & T),
): T {
  if (doc.toJSON) {
    doc = doc.toJSON({ flattenMaps: true });
  }

  // Copy the object and delete mongoose fields rather than using lodash.omit for perf reasons since this is called a lot
  const result = { ...doc } as T & { _id?: string; __v?: unknown };
  delete result._id;
  delete result.__v;
  return result;
}

// Undefined until the database has answered; null when it doesn't say
let maxDocumentSize: number | null | undefined;
// The largest document the connected database accepts, as it reports it.
// Mongo-compatible services differ, and some don't report it at all.
export async function getMaxDocumentSizeBytes(): Promise<number | null> {
  if (maxDocumentSize !== undefined) return maxDocumentSize;
  try {
    const res = await mongoose.connection.db.command({ hello: 1 });
    maxDocumentSize =
      typeof res.maxBsonObjectSize === "number" ? res.maxBsonObjectSize : null;
    return maxDocumentSize;
  } catch {
    return null;
  }
}

// The next driver upgrade refuses servers below this wire version (MongoDB 4.4)
const NEXT_MIN_WIRE_VERSION = 9;

let outdatedMongoVersion: string | null = null;
export const getOutdatedMongoVersion = () => outdatedMongoVersion;

export async function checkMongoVersion(): Promise<void> {
  try {
    const db = mongoose.connection.db;
    // isMaster rather than hello, which servers this old may lack
    const { maxWireVersion } = await db.command({ isMaster: 1 });
    if (maxWireVersion >= NEXT_MIN_WIRE_VERSION) return;
    const buildInfo = await db.command({ buildInfo: 1 }).catch(() => null);
    outdatedMongoVersion = buildInfo?.version || "unknown";
    logger.warn(
      `Your MongoDB version (${outdatedMongoVersion}) won't work with an upcoming GrowthBook release, which requires MongoDB 4.4 or later (AWS DocumentDB 5.0 or later).`,
    );
  } catch (e) {
    logger.warn(e, "Failed to check the MongoDB version");
  }
}

export function getCollection<T extends Document>(name: string) {
  return mongoose.connection.db.collection<T>(name);
}

/**
 * Returns a MongoDB `$or` filter that matches documents where the
 * `projects` array contains `projectId`, OR is empty/missing (which
 * means the resource is available to all projects).
 *
 * Uses `$in` instead of implicit array element matching so the filter
 * also works with `evalCondition` (used for config-file resources).
 */
/**
 * Pre-filter for multi-project resources the user may read. null (every
 * project) adds nothing; no-project docs are org-wide and always pass.
 */
export function readableProjectsClause(projects: string[] | null) {
  return projects
    ? {
        $or: [
          { projects: { $in: projects } },
          { projects: { $size: 0 } },
          { projects: { $exists: false } },
        ],
      }
    : {};
}

export function projectFilterQuery(projectId: string) {
  return {
    $or: [
      { projects: { $in: [projectId] } },
      { projects: { $size: 0 } },
      { projects: { $exists: false } },
    ],
  };
}

const DUPLICATE_KEY_ERROR_CODE = 11000;
const MAX_VERSION_RETRY_ATTEMPTS = 5;

// What callers see in place of a duplicate-key error; the driver's own message
// names internal database details.
export const DUPLICATE_KEY_ERROR_MESSAGE =
  "Could not save because an item with the same key already exists.";

/**
 * Detect MongoDB duplicate-key errors across the various shapes the driver and
 * mongoose can produce: top-level `code`, `writeErrors[].code`, and
 * `BulkWriteError`/`MongoServerError` instances. We deliberately match by code
 * (11000) rather than by error class name so we catch wrapped variants too.
 *
 * The final `"E11000"` substring check is a last-resort fallback for wrappers
 * that drop the `code` field but preserve the original driver message.
 */
export function isDuplicateKeyError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as {
    code?: unknown;
    writeErrors?: { code?: unknown }[];
    name?: unknown;
    message?: unknown;
  };
  if (e.code === DUPLICATE_KEY_ERROR_CODE) return true;
  if (
    Array.isArray(e.writeErrors) &&
    e.writeErrors.some((we) => we?.code === DUPLICATE_KEY_ERROR_CODE)
  ) {
    return true;
  }
  if (typeof e.message === "string" && e.message.includes("E11000")) {
    return true;
  }
  return false;
}

/**
 * A duplicate-key error attributable to a specific named index — a concurrent
 * writer won the race for a partial unique index (e.g. the publish lock-others
 * index). Combines the code check with an index-name match in the message.
 */
export function isDuplicateKeyErrorForIndex(
  err: unknown,
  indexName: string,
): boolean {
  return (
    isDuplicateKeyError(err) &&
    String((err as { message?: string }).message ?? "").includes(indexName)
  );
}

const ensuredIndexes = new Map<string, Promise<void>>();

/**
 * Builds an index once per process and fails closed. A write whose correctness
 * depends on the index (a unique index closing a read-then-write race) awaits
 * this first, and the write is skipped if the build fails. BaseModel builds its
 * indexes in the background and swallows failures, so it cannot give that
 * guarantee. Concurrent callers share one build; a failed build is retried by
 * the next caller.
 *
 * A failed build is rethrown wrapped, never as the driver error. A unique
 * build over existing duplicates fails with E11000, and callers that read
 * E11000 on their write as "another writer won" would mistake a broken index
 * for contention.
 */
export function ensureIndexOnce(
  collection: Collection,
  spec: IndexSpecification,
  options: CreateIndexesOptions = {},
): Promise<void> {
  const key = `${collection.namespace}|${JSON.stringify(spec)}|${JSON.stringify(options)}`;
  const pending = ensuredIndexes.get(key);
  if (pending) return pending;
  const build = collection
    .createIndex(spec, options)
    .then(() => undefined)
    .catch((error: unknown) => {
      ensuredIndexes.delete(key);
      throw Object.assign(
        new Error(
          `Could not build index ${JSON.stringify(spec)} on ${collection.namespace}`,
        ),
        { cause: error },
      );
    });
  ensuredIndexes.set(key, build);
  return build;
}

/**
 * Retry an insert operation on duplicate-key error. Intended for use with
 * sequential-version unique indexes (e.g. `(organization, target, version)`)
 * where two concurrent creates can compute the same `nextVersion` from the
 * same read snapshot. On collision the caller's `op` is invoked again; the
 * caller is responsible for recomputing the version against the now-larger
 * set of existing rows before retrying the insert.
 *
 * The provided `op` is invoked at most MAX_VERSION_RETRY_ATTEMPTS times. The
 * Retry-safe work inside `op` may run multiple times under contention.
 * Non-idempotent work must remain outside the retry scope.
 */
export async function createWithVersionRetry<R>(
  op: () => Promise<R>,
): Promise<R> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < MAX_VERSION_RETRY_ATTEMPTS; attempt++) {
    try {
      return await op();
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      lastErr = err;
    }
  }
  throw lastErr;
}

/**
 * Attempts to perform a bulkWrite operation if supported by the database driver.
 * If not, falls back to chunked individual operations.
 * Supports updateOne and insertOne operations. Extend as needed for other op types.
 */
export async function dbSafeBulkWrite(
  collection: Collection<Document>,
  ops: AnyBulkWriteOperation<Document>[],
  options?: BulkWriteOptions,
  chunkSize: number = 3,
): Promise<unknown> {
  if (typeof collection.bulkWrite === "function") {
    try {
      if (options) {
        return await collection.bulkWrite(ops, options);
      } else {
        return await collection.bulkWrite(ops);
      }
    } catch (e) {
      if (
        e instanceof Error &&
        e.message &&
        (e.message.includes("not implemented") ||
          e.message.includes("not supported") ||
          e.message.includes("not authorized"))
      ) {
        // Fallback to chunked operations
      } else {
        throw e;
      }
    }
  }
  // Fallback: chunked updates using promiseAllChunks
  return promiseAllChunks(
    ops.map((op) => async () => {
      if ("updateOne" in op) {
        const { filter, update, ...updateOptions } = op.updateOne;
        return collection.updateOne(filter, update, {
          ...options,
          ...updateOptions,
        });
      } else if ("insertOne" in op) {
        if (options) {
          return collection.insertOne(op.insertOne.document, options);
        } else {
          return collection.insertOne(op.insertOne.document);
        }
      } else {
        throw new Error(
          "Unsupported bulkWrite operation type in dbSafeBulkWrite",
        );
      }
    }),
    chunkSize,
  );
}
