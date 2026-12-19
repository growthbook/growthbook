import type {
  AnyBulkWriteOperation,
  BulkWriteOptions,
  CreateIndexesOptions,
  Document,
  Collection,
  IndexSpecification,
  UpdateFilter,
} from "mongodb";
import type { Document as MongooseDocument } from "mongoose";
import mongoose from "mongoose";
import { promiseAllChunks } from "./promise";

/**
 * Assists in migrating any field options that MongoDB has changed between major versions 3 and 4.
 * Replaces the query with an equivalent where keys that can be mapped 1-to-1 are replaced with their new values.
 *
 * Docs referenced:
 *  - v3 fields: https://mongodb.github.io/node-mongodb-native/3.7/reference/connecting/connection-settings/
 *  - v4 fields: https://mongodb.github.io/node-mongodb-native/4.16/interfaces/MongoClientOptions.html
 *
 * @return ResultDeprecatedKeysMigration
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
 *
 * Drivers 6 and 7 reject URIs that driver 4 accepted: the ssl* aliases, the legacy logger options,
 * some no-ops, repeated options, and boolean values other than an exact `true`/`false`. Option names match in any case,
 * as the driver reads them. The ssl* options map to their tls* names. Separate sslCert and sslKey files
 * come back as `tlsFiles` for the caller to pass as connect options, since tlsCertificateKeyFile takes
 * one PEM holding both.
 */
export const getConnectionStringWithDeprecatedKeysMigrated = (
  uri: string,
): ResultDeprecatedKeysMigration => {
  const unsupportedKeys = [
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

    // Removed in driver 6
    sslCA: "tlsCAFile",
    sslCRL: "tlsCRLFile",
    sslPass: "tlsCertificateKeyFilePassword",
    sslCert: "tlsCertificateKeyFile",
    tlsCertificateFile: "tlsCertificateKeyFile",
  };
  // Driver 4 accepted these; drivers 6 and 7 reject them. Losing them only drops legacy logging.
  const removedKeys = [
    "keepAlive",
    "useNewUrlParser",
    "useUnifiedTopology",
    "loggerLevel",
    "logger",
    "promiseLibrary",
  ];
  // Options driver 4 parsed as booleans, accepting t/1/y/yes and f/0/n/no/-1 in any case
  const booleanKeys = [
    "ssl",
    "tls",
    "tlsInsecure",
    "tlsAllowInvalidCertificates",
    "tlsAllowInvalidHostnames",
    "sslValidate",
    "retryWrites",
    "retryReads",
    "directConnection",
    "loadBalanced",
    "journal",
    "j",
    "fsync",
    "monitorCommands",
    "noDelay",
    "bsonRegExp",
    "checkKeys",
    "enableUtf8Validation",
    "forceServerObjectId",
    "ignoreUndefined",
    "promoteBuffers",
    "promoteLongs",
    "promoteValues",
    "raw",
    "serializeFunctions",
  ];
  const truths = new Set(["true", "t", "1", "y", "yes"]);
  const falsehoods = new Set(["false", "f", "0", "n", "no", "-1"]);

  try {
    const remapped: string[] = [];
    const dropped: string[] = [];
    const [originalUrl, queryString] = uri.split("?");

    // Driver 4 used the first of a repeated option, or merged compressors; newer drivers reject repeats
    const params: [string, string][] = [];
    for (const [key, value] of new URLSearchParams(queryString)) {
      const lower = key.toLowerCase();
      const first = params.find(([k]) => k.toLowerCase() === lower);
      if (!first || lower === "readpreferencetags") params.push([key, value]);
      else if (lower === "compressors") first[1] += "," + value;
      else dropped.push(`${key} (repeated)`);
    }
    const searchParams = new URLSearchParams(params);
    // The key as written in the URI, matched case-insensitively like the driver does
    const keyOf = (name: string) =>
      [...searchParams.keys()].find(
        (k) => k.toLowerCase() === name.toLowerCase(),
      );
    const get = (name: string) => {
      const key = keyOf(name);
      return key === undefined ? null : searchParams.get(key);
    };
    const remove = (name: string) => {
      const key = keyOf(name);
      if (key !== undefined) searchParams.delete(key);
    };

    booleanKeys.forEach((name) => {
      const key = keyOf(name);
      const value = key === undefined ? null : searchParams.get(key);
      if (key === undefined || value === null) return;
      const lower = value.toLowerCase();
      const normalized = truths.has(lower)
        ? "true"
        : falsehoods.has(lower)
          ? "false"
          : value;
      if (normalized !== value) searchParams.set(key, normalized);
    });

    let tlsFiles: ResultDeprecatedKeysMigration["tlsFiles"];
    const sslKey = get("sslKey");
    const key = sslKey ?? get("tlsCertificateKeyFile");
    const cert = get("sslCert") ?? get("tlsCertificateFile");
    if (key && cert && cert !== key) {
      const passphrase = get("sslPass") ?? get("tlsCertificateKeyFilePassword");
      tlsFiles = { cert, key, ...(passphrase ? { passphrase } : {}) };
      [
        "sslCert",
        "tlsCertificateFile",
        "sslKey",
        "tlsCertificateKeyFile",
        "sslPass",
        "tlsCertificateKeyFilePassword",
      ].forEach((name) => {
        if (keyOf(name) !== undefined) remapped.push(name);
        remove(name);
      });
    } else if (sslKey) {
      remapped.push("sslKey");
      searchParams.set("tlsCertificateKeyFile", sslKey);
      remove("sslKey");
    }

    // Inverted: sslValidate=false means don't validate. tlsInsecure already implies it, and the driver rejects both together.
    const sslValidate = get("sslValidate");
    if (sslValidate) {
      remapped.push("sslValidate");
      if (sslValidate === "false" && keyOf("tlsInsecure") === undefined) {
        searchParams.set("tlsAllowInvalidCertificates", "true");
      }
      remove("sslValidate");
    }

    removedKeys.forEach((name) => {
      if (keyOf(name) !== undefined) {
        dropped.push(name);
        remove(name);
      }
    });

    // Replacements
    const entries = Object.entries(v3to4Mappings);
    entries.forEach(([oldKey, newKey]) => {
      const key = keyOf(oldKey);
      const value = key === undefined ? null : searchParams.get(key);
      // Skip a key already spelled as its replacement, e.g. tlsInsecure for tlsinsecure
      if (key === undefined || key === newKey || !value) return;
      remapped.push(oldKey);
      searchParams.delete(key);
      searchParams.set(newKey, value);
    });

    // Driver 4 read the legacy Kerberos property as CANONICALIZE_HOST_NAME and its booleans leniently; newer drivers do neither
    const mechanismProps = get("authMechanismProperties");
    if (mechanismProps) {
      const canonicalized = mechanismProps
        .split(",")
        .map((prop) => {
          const [name, ...rest] = prop.split(":");
          if (
            name !== "gssapiCanonicalizeHostName" &&
            name !== "CANONICALIZE_HOST_NAME"
          ) {
            return prop;
          }
          const value = rest.join(":");
          const lower = value.toLowerCase();
          const normalized = truths.has(lower)
            ? "true"
            : falsehoods.has(lower)
              ? "false"
              : value;
          if (normalized !== value || name !== "CANONICALIZE_HOST_NAME") {
            remapped.push(name);
          }
          return `CANONICALIZE_HOST_NAME:${normalized}`;
        })
        .join(",");
      if (canonicalized !== mechanismProps) {
        searchParams.set(
          keyOf("authMechanismProperties") ?? "authMechanismProperties",
          canonicalized,
        );
      }
    }

    // The driver refuses MONGODB-AWS keys in the URI but takes them from a credential provider
    let awsCredentials: ResultDeprecatedKeysMigration["awsCredentials"];
    let baseUrl = originalUrl;
    const userinfo = /^([^:]+:\/\/)([^/]*)@/.exec(originalUrl);
    if (get("authMechanism")?.toUpperCase() === "MONGODB-AWS" && userinfo) {
      const colon = userinfo[2].indexOf(":");
      const props = (get("authMechanismProperties") ?? "")
        .split(",")
        .filter(Boolean);
      const token = props.find((p) => p.startsWith("AWS_SESSION_TOKEN:"));
      awsCredentials = {
        accessKeyId: decodeURIComponent(
          colon < 0 ? userinfo[2] : userinfo[2].slice(0, colon),
        ),
        secretAccessKey: decodeURIComponent(
          colon < 0 ? "" : userinfo[2].slice(colon + 1),
        ),
        ...(token && {
          sessionToken: token.slice("AWS_SESSION_TOKEN:".length),
        }),
      };
      remapped.push("AWS credentials");
      baseUrl = userinfo[1] + originalUrl.slice(userinfo[0].length);
      const rest = props.filter((p) => p !== token);
      remove("authMechanismProperties");
      if (rest.length)
        searchParams.set("authMechanismProperties", rest.join(","));
    }

    // Validation
    const unsupported: string[] = [];
    unsupportedKeys.forEach((oldKey) => {
      if (get(oldKey)) {
        unsupported.push(oldKey);
      }
    });

    const modifiedParams = searchParams.toString();
    let modifiedUrl = baseUrl;
    if (modifiedParams) {
      modifiedUrl += "?" + modifiedParams;
    }

    return {
      url: modifiedUrl,
      success: true,
      remapped,
      dropped,
      tlsFiles,
      awsCredentials,
      unsupported,
    };
  } catch (e) {
    return {
      url: uri,
      success: false,
      remapped: [],
      dropped: [],
      unsupported: [],
    };
  }
};

/**
 * Result object for a MongoDB URI connection string migration attempt to the current driver.
 * Includes the modified URI, the deprecated old keys list, and whether the connection string modification was successful.
 */
type ResultDeprecatedKeysMigration = {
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
   * Keys newer drivers reject and that have no replacement, removed from the URL
   */
  dropped: string[];

  /**
   * Separate client cert and key files, to pass as the driver's cert/key connect options
   */
  tlsFiles?: { cert: string; key: string; passphrase?: string };

  /**
   * MONGODB-AWS keys taken out of the URI, for a credential provider
   */
  awsCredentials?: {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
  };

  /**
   * Old keys that do not have a suitable equivalent and/or require manual remapping.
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
    const res = await getMongoDb().command({ hello: 1 });
    maxDocumentSize =
      typeof res.maxBsonObjectSize === "number" ? res.maxBsonObjectSize : null;
    return maxDocumentSize;
  } catch {
    return null;
  }
}

export function getMongoDb() {
  const db = mongoose.connection.db;
  if (!db) throw new Error("MongoDB is not connected");
  return db;
}

export function getCollection<T extends Document>(name: string) {
  return getMongoDb().collection<T>(name);
}

// The driver's $push/$pull types admit no keys on a schemaless Collection<Document>.
export function schemalessUpdate(
  update: Record<string, unknown>,
): UpdateFilter<Document> {
  return update as UpdateFilter<Document>;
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
