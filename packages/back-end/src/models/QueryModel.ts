import mongoose from "mongoose";
import { omit } from "lodash";
import { QueryInterface, QueryStatistics, QueryType } from "shared/types/query";
import { QueryLanguage } from "shared/types/datasource";
import { ApiQuery, queryStatusValidator } from "shared/validators";
import { PRODUCT_ANALYTICS_RETENTION_QUERY_TYPES } from "shared/constants";
import { QUERY_CACHE_TTL_MINS } from "back-end/src/util/secrets";
import { generateId } from "back-end/src/util/uuid";
import { logger } from "back-end/src/util/logger";
import type { ReqContext } from "back-end/types/request";
import type { ApiReqContext } from "back-end/types/api";

export const queriesSchema = [
  {
    _id: false,
    query: String,
    status: String,
    name: String,
  },
];

const querySchema = new mongoose.Schema({
  id: {
    type: String,
    unique: true,
  },
  displayTitle: String,
  organization: {
    type: String,
    index: true,
  },
  datasource: String,
  language: String,
  query: String,
  status: {
    type: String,
    index: true,
  },
  queryType: String,
  createdAt: Date,
  startedAt: Date,
  finishedAt: Date,
  heartbeat: Date,
  externalId: String,
  externalIdMetadata: {},
  result: {},
  rawResult: [],
  hasChunkedResults: Boolean,
  error: String,
  statistics: {},
  dependencies: [String],
  runAtEnd: Boolean,
  cachedQueryUsed: String,
  cacheKey: String,
  resolvedWindow: {
    startDate: Date,
    endDate: Date,
  },
});

querySchema.index({ organization: 1, datasource: 1, status: 1, createdAt: -1 });
// Not a TTL: the collection is shared with experiment queries, and deleting a
// query must also delete its sqlresultchunks
querySchema.index({ organization: 1, queryType: 1, createdAt: 1 });

type QueryDocument = mongoose.Document & QueryInterface;

const QueryModel = mongoose.model<QueryInterface>("Query", querySchema);

function toInterface(doc: QueryDocument): QueryInterface {
  const ret = doc.toJSON<QueryDocument>();
  return omit(ret, ["__v", "_id"]);
}

export async function getQueriesByIds(
  context: ReqContext,
  ids: string[],
  includeChunkedResults: boolean = true,
) {
  if (!ids.length) return [];
  const docs = await QueryModel.find({
    organization: context.org.id,
    id: { $in: ids },
  });
  const queries = docs.map((doc) => toInterface(doc));

  if (includeChunkedResults) {
    await context.models.sqlResultChunks.addResultsToQueries(queries);
  }

  return queries;
}

export async function getQueryStatusesByIds(
  organization: string,
  ids: string[],
): Promise<
  Pick<
    QueryInterface,
    "id" | "status" | "finishedAt" | "heartbeat" | "createdAt"
  >[]
> {
  if (!ids.length) return [];
  const docs = await QueryModel.find(
    { organization, id: { $in: ids } },
    { id: 1, status: 1, finishedAt: 1, heartbeat: 1, createdAt: 1, _id: 0 },
  );
  return docs.map((d) => ({
    id: d.id,
    status: d.status,
    finishedAt: d.finishedAt,
    heartbeat: d.heartbeat,
    createdAt: d.createdAt,
  }));
}

export async function getQueryById(
  context: ReqContext | ApiReqContext,
  id: string,
) {
  if (id && typeof id !== "string") return null;
  const doc = await QueryModel.findOne({
    organization: context.org.id,
    id: id,
  });
  return doc ? toInterface(doc) : null;
}

export async function getQueriesByDatasource(
  organization: string,
  datasource: string,
  limit: number = 50,
) {
  // Results aren't returned and can be large
  const docs = await QueryModel.find(
    {
      organization,
      datasource,
      // Every status, so the status-first index can merge-sort by createdAt
      status: { $in: queryStatusValidator.options },
    },
    { result: 0, rawResult: 0 },
  )
    .limit(limit)
    .sort({ createdAt: -1 });
  return docs.map((doc) => toInterface(doc));
}

// Queries still in flight; querylogs only gets a row once a query finishes
export async function getRunningQueriesByDatasource(
  organization: string,
  datasource: string,
): Promise<
  Pick<
    QueryInterface,
    "id" | "queryType" | "status" | "createdAt" | "startedAt"
  >[]
> {
  const docs = await QueryModel.find(
    { organization, datasource, status: { $in: ["running", "queued"] } },
    { id: 1, queryType: 1, status: 1, createdAt: 1, startedAt: 1, _id: 0 },
  )
    .sort({ createdAt: -1 })
    .limit(50);
  return docs.map((d) => ({
    id: d.id,
    queryType: d.queryType,
    status: d.status,
    createdAt: d.createdAt,
    startedAt: d.startedAt,
  }));
}

export async function countRunningQueries(
  organization: string,
  datasource: string,
) {
  return await QueryModel.find({
    organization,
    datasource,
    status: "running",
  }).count();
}

export async function setQueryExternalId(
  context: ReqContext,
  query: QueryInterface,
  externalId: string,
  metadata?: QueryInterface["externalIdMetadata"],
): Promise<QueryInterface["status"] | null> {
  if (query.organization !== context.org.id) {
    throw new Error("Cannot update query from different organization");
  }

  const doc = await QueryModel.findOneAndUpdate(
    { organization: context.org.id, id: query.id },
    {
      $set: {
        externalId,
        ...(metadata ? { externalIdMetadata: metadata } : {}),
      },
    },
    { new: true, projection: { status: 1 } },
  );
  return doc?.status ?? null;
}

export async function updateQuery(
  context: ReqContext,
  query: QueryInterface,
  changes: Partial<QueryInterface>,
): Promise<QueryInterface> {
  if (query.organization !== context.org.id) {
    throw new Error("Cannot update query from different organization");
  }

  // If we're setting results, store them in a separate collection
  // Some legacy queries have processed results that differ from raw results, so skip those
  if (
    changes.result &&
    changes.result === changes.rawResult &&
    changes.rawResult.length > 0
  ) {
    await context.models.sqlResultChunks.createFromResults(
      query.id,
      changes.rawResult,
    );
    changes = omit(changes, ["result", "rawResult"]);
    changes.hasChunkedResults = true;
  }

  await QueryModel.updateOne(
    { organization: query.organization, id: query.id },
    { $set: changes },
  );
  return {
    ...query,
    ...changes,
  };
}

/**
 * Like updateQuery, but only applies if the document still has status "running".
 * Returns whether an update matched. Use when another path may have already
 * moved the query to a terminal state (e.g. user cancel with a custom error).
 */
export async function updateQueryIfRunning(
  context: ReqContext | ApiReqContext,
  query: QueryInterface,
  changes: Partial<QueryInterface>,
): Promise<boolean> {
  if (query.organization !== context.org.id) {
    throw new Error("Cannot update query from different organization");
  }

  let processedChanges: Partial<QueryInterface> = { ...changes };
  if (
    changes.result &&
    changes.result === changes.rawResult &&
    changes.rawResult &&
    changes.rawResult.length > 0
  ) {
    await context.models.sqlResultChunks.createFromResults(
      query.id,
      changes.rawResult,
    );
    processedChanges = omit(processedChanges, ["result", "rawResult"]);
    processedChanges.hasChunkedResults = true;
  }

  const result = await QueryModel.updateOne(
    {
      organization: context.org.id,
      id: query.id,
      status: "running",
    },
    { $set: processedChanges },
  );
  return result.matchedCount > 0;
}

/**
 * Conditional update gated on the doc being still in a pending state
 * (queued or running). Returns whether the update matched. Used by
 * executeQuery to fence the run() call so a concurrent cancel that moved
 * the doc to a terminal state can't be resurrected.
 */
export async function updateQueryIfPending(
  context: ReqContext | ApiReqContext,
  query: QueryInterface,
  changes: Partial<QueryInterface>,
): Promise<boolean> {
  if (query.organization !== context.org.id) {
    throw new Error("Cannot update query from different organization");
  }
  const result = await QueryModel.updateOne(
    {
      organization: context.org.id,
      id: query.id,
      status: { $in: ["queued", "running"] },
    },
    { $set: changes },
  );
  return result.matchedCount > 0;
}

/**
 * Bulk-mark Query docs as failed, only if currently running or queued.
 * Won't downgrade succeeded docs. Returns the number affected.
 */
export async function markPendingQueriesAsFailed(
  context: ReqContext | ApiReqContext,
  ids: string[],
  error: string,
): Promise<number> {
  if (!ids.length) return 0;
  const result = await QueryModel.updateMany(
    {
      organization: context.org.id,
      id: { $in: ids },
      status: { $in: ["running", "queued"] },
    },
    {
      $set: {
        status: "failed",
        finishedAt: new Date(),
        error,
      },
    },
  );
  return result.modifiedCount;
}

/**
 * Prove the owning runner is still alive for queries it hasn't started yet.
 * Returns the number affected.
 */
export async function touchQueuedQueriesHeartbeat(
  context: ReqContext | ApiReqContext,
  ids: string[],
): Promise<number> {
  if (!ids.length) return 0;

  const result = await QueryModel.updateMany(
    {
      organization: context.org.id,
      id: { $in: ids },
      status: "queued",
    },
    { $set: { heartbeat: new Date() } },
  );
  return result.modifiedCount;
}

export async function getRecentQuery(
  organization: string,
  datasource: string,
  query: string,
  cacheTTLMins?: number,
) {
  // Only re-use queries that were run recently
  const ttl = cacheTTLMins ?? QUERY_CACHE_TTL_MINS;
  const earliestDate = new Date();
  earliestDate.setMinutes(earliestDate.getMinutes() - ttl);

  const latest = await QueryModel.find({
    organization,
    datasource,
    query,
    createdAt: {
      $gt: earliestDate,
    },
    status: { $in: ["succeeded", "running"] },
    // Exclude documents that were created from cache - they shouldn't reset the TTL
    cachedQueryUsed: { $exists: false },
  })
    .sort({ createdAt: -1 })
    .limit(1);

  return latest[0] ? toInterface(latest[0]) : null;
}

export async function getLatestQueryByCacheKey(
  context: ReqContext,
  datasource: string,
  queryType: QueryType,
  cacheKey: string,
  cacheTTLMins?: number,
) {
  const ttl = cacheTTLMins ?? QUERY_CACHE_TTL_MINS;
  const earliestDate = new Date();
  earliestDate.setMinutes(earliestDate.getMinutes() - ttl);

  const latest = await QueryModel.find({
    organization: context.org.id,
    datasource,
    queryType,
    cacheKey,
    createdAt: {
      $gt: earliestDate,
    },
    status: "succeeded",
    // Exclude documents that were created from cache - they shouldn't reset the TTL
    cachedQueryUsed: { $exists: false },
  })
    .sort({ createdAt: -1 })
    .limit(1);

  if (!latest[0]) return null;
  const query = toInterface(latest[0]);
  if (query.hasChunkedResults) {
    await context.models.sqlResultChunks.addResultsToQueries([query]);
  }
  return query;
}

export async function getStaleQueries(): Promise<
  { id: string; organization: string }[]
> {
  // Queries get a heartbeat updated every 30 seconds while actively running
  // If there's a fatal error (e.g. Node gets killed), a query could be stuck in a "running" state
  // This looks for any recent query that missed 2 heartbeats and marks them as failed
  const lastHeartbeat = new Date();
  lastHeartbeat.setSeconds(lastHeartbeat.getSeconds() - 70);

  const query = {
    status: "running",
    heartbeat: {
      $lt: lastHeartbeat,
    },
  };

  const docs = await QueryModel.find(query, {
    _id: 1,
  }).limit(20);
  if (!docs.length) return [];

  const ids = docs.map((d) => d._id);
  await QueryModel.updateMany(
    {
      ...query,
      _id: { $in: ids },
    },
    {
      $set: {
        status: "failed",
        error: "Query execution was interrupted. Please try again.",
      },
    },
  );

  const failed = await QueryModel.find(
    { _id: { $in: ids }, status: "failed" },
    { id: 1, organization: 1 },
  );

  return failed.map((doc) => ({ id: doc.id, organization: doc.organization }));
}

export async function createNewQuery({
  organization,
  datasource,
  language,
  query,
  displayTitle,
  dependencies = [],
  running = false,
  queryType = "unknown",
  runAtEnd = false,
}: {
  organization: string;
  datasource: string;
  language: QueryLanguage;
  query: string;
  displayTitle?: string;
  dependencies: string[];
  running: boolean;
  queryType: QueryType;
  runAtEnd?: boolean;
}): Promise<QueryInterface> {
  const data: QueryInterface = {
    createdAt: new Date(),
    datasource,
    heartbeat: new Date(),
    id: generateId("qry_"),
    language,
    organization,
    query,
    displayTitle,
    startedAt: running ? new Date() : undefined,
    status: running ? "running" : "queued",
    dependencies: dependencies,
    runAtEnd: runAtEnd,
    queryType,
  };
  const doc = await QueryModel.create(data);
  return toInterface(doc);
}

export async function createNewQueryFromCached({
  existing,
  dependencies,
  runAtEnd,
}: {
  existing: QueryInterface;
  dependencies: string[];
  runAtEnd?: boolean;
}): Promise<QueryInterface> {
  const data: QueryInterface = {
    createdAt: new Date(),
    datasource: existing.datasource,
    heartbeat: new Date(),
    id: generateId("qry_"),
    displayTitle: existing.displayTitle,
    language: existing.language,
    organization: existing.organization,
    query: existing.query,
    queryType: existing.queryType,
    startedAt: existing.startedAt,
    finishedAt: existing.finishedAt,
    status: existing.status,
    result: existing.result,
    rawResult: existing.rawResult,
    error: existing.error,
    statistics: existing.statistics,
    dependencies: dependencies,
    runAtEnd: runAtEnd,
    cachedQueryUsed: existing.cachedQueryUsed || existing.id,
    hasChunkedResults: existing.hasChunkedResults,
  };
  const doc = await QueryModel.create(data);
  return toInterface(doc);
}

export async function createCompletedQuery(
  context: ReqContext,
  {
    datasource,
    language,
    query,
    displayTitle,
    queryType,
    rawResult,
    statistics,
    cacheKey,
    resolvedWindow,
  }: {
    datasource: string;
    language: QueryLanguage;
    query: string;
    displayTitle?: string;
    queryType: QueryType;
    rawResult: Record<string, unknown>[];
    statistics?: QueryStatistics;
    cacheKey?: string;
    resolvedWindow?: { startDate: Date; endDate: Date };
  },
): Promise<QueryInterface> {
  const now = new Date();
  const id = generateId("qry_");
  const hasChunkedResults = rawResult.length > 0;
  if (hasChunkedResults) {
    try {
      await context.models.sqlResultChunks.createFromResults(id, rawResult);
    } catch (e) {
      try {
        await context.models.sqlResultChunks.deleteAllByQueryId(id);
      } catch (cleanupError) {
        logger.warn(
          cleanupError,
          "Failed to clean up incomplete SQL result chunks",
        );
      }
      throw e;
    }
  }
  const data: QueryInterface = {
    id,
    organization: context.org.id,
    datasource,
    language,
    query,
    displayTitle,
    queryType,
    status: "succeeded",
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    heartbeat: now,
    rawResult: hasChunkedResults ? [] : rawResult,
    hasChunkedResults,
    statistics,
    cacheKey,
    resolvedWindow,
    dependencies: [],
  };
  try {
    const doc = await QueryModel.create(data);
    return toInterface(doc);
  } catch (e) {
    if (hasChunkedResults) {
      try {
        await context.models.sqlResultChunks.deleteAllByQueryId(id);
      } catch (cleanupError) {
        logger.warn(cleanupError, "Failed to clean up SQL result chunks");
      }
    }
    throw e;
  }
}

export async function dangerousFindExpiredProductAnalyticsQueriesForOrgs(
  organizations: string[],
  cutoff: Date,
  limit: number,
): Promise<{ id: string; organization: string }[]> {
  const docs = await QueryModel.find(
    {
      organization: { $in: organizations },
      queryType: { $in: PRODUCT_ANALYTICS_RETENTION_QUERY_TYPES },
      createdAt: { $lt: cutoff },
    },
    { id: 1, organization: 1, _id: 0 },
  )
    .limit(limit)
    .lean<{ id: string; organization: string }[]>();
  return docs.map((d) => ({ id: d.id, organization: d.organization }));
}

export async function dangerousCountExpiredProductAnalyticsQueriesForOrgs(
  organizations: string[],
  cutoff: Date,
): Promise<number> {
  return QueryModel.countDocuments({
    organization: { $in: organizations },
    queryType: { $in: PRODUCT_ANALYTICS_RETENTION_QUERY_TYPES },
    createdAt: { $lt: cutoff },
  });
}

export async function dangerousGetOldestProductAnalyticsQueryDateForOrgs(
  organizations: string[],
): Promise<Date | null> {
  const doc = await QueryModel.findOne(
    {
      organization: { $in: organizations },
      queryType: { $in: PRODUCT_ANALYTICS_RETENTION_QUERY_TYPES },
    },
    { createdAt: 1, _id: 0 },
  )
    .sort({ createdAt: 1 })
    .lean<{ createdAt: Date }>();
  return doc?.createdAt ?? null;
}

export async function dangerousDeleteQueriesByIds(
  organization: string,
  ids: string[],
): Promise<number> {
  if (!ids.length) return 0;
  const res = await QueryModel.deleteMany({ organization, id: { $in: ids } });
  return res.deletedCount ?? 0;
}

export function toQueryApiInterface(query: QueryInterface): ApiQuery {
  return {
    id: query.id,
    organization: query.organization,
    datasource: query.datasource,
    language: query.language,
    query: query.query,
    queryType: query.queryType || "",
    createdAt: query.createdAt?.toISOString() || "",
    startedAt: query.startedAt?.toISOString() || "",
    finishedAt: query.finishedAt?.toISOString() ?? null,
    status: query.status,
    error: query.error || null,
    externalId: query.externalId ? query.externalId : "",
    dependencies: query.dependencies ? query.dependencies : [],
    runAtEnd: query.runAtEnd ? query.runAtEnd : false,
  };
}
