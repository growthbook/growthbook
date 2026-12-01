import { ExternalIdCallback, QueryResponse } from "shared/types/integrations";
import {
  Queries,
  QueryInterface,
  QueryPointer,
  QueryMetadata,
  QueryType,
  RunQueryMetadata,
} from "shared/types/query";
import { getMaxConcurrentQueriesLimit, parseOptionalInt } from "shared/util";
import {
  countRunningQueries,
  createNewQuery,
  createNewQueryFromCached,
  getQueriesByIds,
  getRecentQuery,
  markPendingQueriesAsFailed,
  setQueryExternalId,
  touchQueuedQueriesHeartbeat,
  updateQuery,
  updateQueryIfPending,
  updateQueryIfRunning,
} from "back-end/src/models/QueryModel";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import { logger } from "back-end/src/util/logger";
import {
  cancelExternalJobsForQueries,
  cancelQueryAndConfirm,
} from "back-end/src/services/queryCancellation";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";

export type QueryMap = Map<string, QueryInterface>;

export type RowsType = Record<
  string,
  string | boolean | number | object | undefined
>[];
// eslint-disable-next-line
export type ProcessedRowsType = Record<string, any>;

// Not stored on the query doc; merged into the run metadata in executeQuery
type InMemoryQueryMetadata = Pick<QueryMetadata, "factTableIds">;

export type StartQueryParams<Rows, ProcessedRows> = {
  name: string;
  displayTitle?: string;
  query: string;
  dependencies: string[];
  run: (
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ) => Promise<QueryResponse<Rows>>;
  /** @deprecated */
  process?: (rows: Rows) => ProcessedRows;
  onSuccess?: (rows: Rows) => void | Promise<void>;
  onFailure?: () => void;
  queryType: QueryType;
  runAtEnd?: boolean;
  metadata?: InMemoryQueryMetadata;
};

/** Timing and retry knobs for executing queries. */
export const QUERY_EXECUTOR_PARAMS = {
  /**
   * How often a live runner beats: onHeartbeat, its queued query docs, and
   * each query doc it is executing. Readers use a stale beat to detect an
   * orphaned run.
   */
  heartbeatIntervalMs: 30 * 1000,
  /**
   * Wait before retrying a query that was queued by the concurrency limit.
   * Doubles on each retry, capped at the maximum.
   */
  concurrencyRetry: {
    initialDelayMs: 250,
    maxDelayMs: 4000,
  },
  /** How often to check a still-running query reused from the cache. */
  reusedQueryPollIntervalMs: 3000,
} as const;

// Error recorded on a query a user cancelled; the controller appends who did
// it, so cancellation is detected by prefix.
export const QUERY_CANCELLED_BY_USER_ERROR = "Query cancelled by user";

export async function getQueryMap(
  context: ReqContext,
  queries: Queries,
  cache?: QueryMap,
): Promise<QueryMap> {
  // Only fetch queries that are not already in the cache
  const idsToFetch = queries
    .filter((p) => !cache || !cache.has(p.name))
    .map((p) => p.query);

  const queryDocs = await getQueriesByIds(context, idsToFetch);

  const map: QueryMap = new Map(cache);
  queryDocs.forEach((query) => {
    const pointer = queries.find((qp) => qp.query === query.id);
    if (pointer) {
      map.set(pointer.name, query);

      // Cache only result-bearing successes so a partial read is re-fetched.
      if (
        query.status === "succeeded" &&
        query.result !== undefined &&
        query.result !== null &&
        cache
      ) {
        cache.set(pointer.name, query);
      }
    }
  });

  return map;
}

type QueryCallbacks = {
  run: (
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ) => Promise<QueryResponse<RowsType>>;
  process?: (rows: RowsType) => ProcessedRowsType;
  onSuccess?: (rows: RowsType) => void | Promise<void>;
  onFailure: () => void;
  metadata?: InMemoryQueryMetadata;
};

/**
 * Creates the query docs of one run and advances them: reuses cached
 * results, starts each query once its dependencies succeed, respects the
 * datasource concurrency limit, and keeps the pointers in step with the docs.
 *
 * It knows nothing about the model that owns the pointers or what the
 * results are for. The owner passes the current pointers into each call and
 * hears about progress only through onQueryFinish.
 */
export class QueryExecutor {
  private context: ReqContext | ApiReqContext;
  private integration: SourceIntegrationInterface;
  private useCache: boolean;
  /** Names the owner in logs and cancel audit records. */
  private ownerId: string;
  /** Called whenever a query may have reached a terminal status. */
  private onQueryFinish: () => void;
  /** Callbacks of queries that have not started executing yet. */
  private runCallbacks: Record<string, QueryCallbacks> = {};
  /** Concurrency retries and reused-query polls, keyed by query id. */
  private pendingTimers: Record<string, NodeJS.Timeout> = {};
  private finishedQueryMapCache: QueryMap = new Map();
  /** Set once the owner concludes; nothing new starts after that. */
  private stopped = false;

  public constructor(options: {
    context: ReqContext | ApiReqContext;
    integration: SourceIntegrationInterface;
    useCache: boolean;
    ownerId: string;
    onQueryFinish: () => void;
  }) {
    this.context = options.context;
    this.integration = options.integration;
    this.useCache = options.useCache;
    this.ownerId = options.ownerId;
    this.onQueryFinish = options.onQueryFinish;
  }

  public async startQuery<
    Rows extends RowsType,
    ProcessedRows extends ProcessedRowsType,
  >(params: StartQueryParams<Rows, ProcessedRows>): Promise<QueryPointer> {
    const {
      name,
      displayTitle,
      query,
      dependencies,
      runAtEnd,
      run,
      process,
      onFailure: specifiedOnFailureCallback,
      onSuccess,
      queryType,
      metadata,
    } = params;
    // Re-use recent identical query if it exists
    if (this.useCache) {
      logger.debug("Trying to reuse existing query for " + name);
      try {
        // Use datasource-specific cache TTL if set, otherwise use global default
        const cacheTTLMins = parseOptionalInt(
          this.integration.datasource.settings.queryCacheTTLMins,
        );
        const existing = await getRecentQuery(
          this.integration.context.org.id,
          this.integration.datasource.id,
          query,
          cacheTTLMins,
        );
        if (existing) {
          // Query still running, periodically check the status
          if (existing.status === "running") {
            logger.debug(
              `Reusing previous query ${existing.id} for query ${query}. Currently running, checking every ${QUERY_EXECUTOR_PARAMS.reusedQueryPollIntervalMs} ms for changes`,
            );
            const check = () => {
              getQueriesByIds(this.context, [existing.id], false)
                .then(async (queries) => {
                  const query = queries[0];
                  if (
                    !query ||
                    query.status === "failed" ||
                    query.status === "succeeded"
                  ) {
                    this.clearTimer(existing.id);
                    this.onQueryFinish();
                  } else {
                    // Still running, check again after a delay
                    this.setTimer(
                      existing.id,
                      setTimeout(
                        check,
                        QUERY_EXECUTOR_PARAMS.reusedQueryPollIntervalMs,
                      ),
                    );
                  }
                })
                .catch(() => {
                  this.clearTimer(existing.id);
                  this.onQueryFinish();
                });
            };
            this.setTimer(
              existing.id,
              setTimeout(
                check,
                QUERY_EXECUTOR_PARAMS.reusedQueryPollIntervalMs,
              ),
            );
          }
          // Query already finished
          else {
            logger.debug(
              "Reusing previous query for " + query + ". Already finished",
            );
            this.onQueryFinish();
          }
          logger.debug(
            "Creating query with cached values for " +
              query +
              " from " +
              existing.id,
          );
          const copiedCachedDoc = await createNewQueryFromCached({
            existing: existing,
            dependencies: dependencies,
            runAtEnd: runAtEnd,
          });
          return {
            name,
            query: copiedCachedDoc.id,
            status: copiedCachedDoc.status,
          };
        }
      } catch (e) {
        logger.error(e);
      }
    }

    // Create a new query in mongo
    logger.debug("Creating query for: " + name);
    const concurrencyLimitReached = await this.concurrencyLimitReached();
    const dependenciesComplete = dependencies.length === 0;
    const readyToRun =
      dependenciesComplete && !runAtEnd && !concurrencyLimitReached;
    const doc = await createNewQuery({
      query,
      queryType,
      displayTitle,
      datasource: this.integration.datasource.id,
      organization: this.integration.context.org.id,
      language: this.integration.getSourceProperties().queryLanguage,
      dependencies: dependencies,
      running: readyToRun,
      runAtEnd: runAtEnd,
    });

    logger.debug("Created new query " + doc.id + " for " + name);

    const defaultOnFailure = () => {};
    const onFailure = specifiedOnFailureCallback ?? defaultOnFailure;
    const runCallbacksEntry = {
      run,
      process: process as ((rows: RowsType) => ProcessedRowsType) | undefined,
      onFailure,
      onSuccess: onSuccess as
        | ((rows: RowsType) => void | Promise<void>)
        | undefined,
      metadata,
    };
    if (readyToRun) {
      this.executeQuery(doc, { run, process, onFailure, onSuccess, metadata });
    } else if (dependenciesComplete && !runAtEnd) {
      this.runCallbacks[doc.id] = runCallbacksEntry;
      this.queueQueryExecution(doc);
    } else {
      // save callback methods for execution later
      this.runCallbacks[doc.id] = runCallbacksEntry;
    }

    return {
      name,
      query: doc.id,
      status: doc.status,
    };
  }

  /**
   * Start every queued query whose dependencies have succeeded, and fail
   * the ones whose dependencies failed.
   */
  public async startReadyQueries(
    pointers: Queries,
    queryMap: QueryMap,
  ): Promise<void> {
    const queuedQueries = Array.from(queryMap.values()).filter(
      (q) => q.status === "queued",
    );
    logger.debug(
      `Starting any queued queries for ${
        this.ownerId
      } runner that are ready: ${queuedQueries.map((q) => q.id)}`,
    );
    for (const query of queuedQueries) {
      // If the query already has a timeout set, we don't need to queue it up again.
      if (this.hasTimer(query.id)) {
        continue;
      }
      // check if all dependencies are finished
      // assumes all dependencies are within the model; if any are not, query will hang
      // in queued state

      const failedDependencies: QueryPointer[] = [];
      const succeededDependencies: QueryPointer[] = [];
      const pendingDependencies: QueryPointer[] = [];

      const dependencyIds: string[] = query.dependencies ?? [];
      dependencyIds.forEach((dependencyId) => {
        const dependencyQuery = pointers.find((q) => q.query === dependencyId);
        if (dependencyQuery === undefined) {
          throw new Error(`Dependency ${dependencyId} not found in model`);
        } else if (dependencyQuery.status === "succeeded") {
          succeededDependencies.push(dependencyQuery);
        } else if (dependencyQuery.status === "failed") {
          failedDependencies.push(dependencyQuery);
        } else {
          pendingDependencies.push(dependencyQuery);
        }
      });

      if (failedDependencies.length) {
        logger.debug(`${query.id}: Dependency failed...`);
        await updateQuery(this.context, query, {
          finishedAt: new Date(),
          status: "failed",
          error: `Dependencies failed: ${failedDependencies.map(
            (q) => q.query,
          )}`,
        });
        this.onQueryFinish();
        continue;
      }
      if (pendingDependencies.length) {
        logger.debug(`${query.id}: Dependencies pending...`);
        continue;
      }

      // if `runAtEnd = true` run if all queries that are not marked
      // `runAtEnd` are finished
      if (query.runAtEnd) {
        const pendingQueries = pointers.filter(
          (q) =>
            !queryMap.get(q.name)?.runAtEnd &&
            (q.status === "queued" || q.status === "running"),
        );
        if (pendingQueries.length) {
          logger.debug(
            `${query.id}: "Run at end query" waiting for other queries to finish...`,
          );
          // Keep scanning. A later non-runAtEnd query may be ready.
          continue;
        }
      }

      if (succeededDependencies.length === dependencyIds.length) {
        logger.debug(`${query.id}: Dependencies completed, running...`);
        const runCallbacks = this.runCallbacks[query.id];
        if (runCallbacks === undefined) {
          logger.debug(`${query.id}: Run callbacks not found..`);
          await updateQuery(this.context, query, {
            finishedAt: new Date(),
            status: "failed",
            error: `Run callbacks not found`,
          });
          this.onQueryFinish();
        } else {
          if (await this.concurrencyLimitReached()) {
            this.queueQueryExecution(query);
          } else {
            await this.executeQuery(query, runCallbacks);
          }
        }
      }
    }
  }

  /**
   * Read the query docs behind the pointers and copy each doc's status onto
   * its pointer.
   */
  public async syncPointers(pointers: Queries): Promise<{
    hasChanges: boolean;
    queryMap: QueryMap;
  }> {
    // Reuse matching result-bearing successes; re-fetch the rest so partial reads can recover.
    const queryMap: QueryMap = new Map();
    for (const pointer of pointers) {
      const queryId = pointer.query;
      const cachedQuery = this.finishedQueryMapCache.get(pointer.name);
      if (cachedQuery?.id === queryId) {
        queryMap.set(pointer.name, cachedQuery);
      }
    }

    const idsToFetch = pointers
      .filter((pointer) => !queryMap.has(pointer.name))
      .map((p) => p.query);

    const queries = await getQueriesByIds(this.context, idsToFetch);

    queries.forEach((queryDoc) => {
      const pointer = pointers.find((p) => p.query === queryDoc.id);
      if (!pointer) return;

      queryMap.set(pointer.name, queryDoc);

      // Cache succeeded queries that still carry their stored result. Partial
      // reads are left uncached so the next pass re-reads them.
      if (
        queryDoc.status === "succeeded" &&
        queryDoc.result !== undefined &&
        queryDoc.result !== null
      ) {
        this.finishedQueryMapCache.set(pointer.name, queryDoc);
      }
    });

    let hasChanges = false;
    pointers.forEach((pointer) => {
      const queryDoc = queryMap.get(pointer.name);
      if (!queryDoc || pointer.status === queryDoc.status) {
        return;
      }
      hasChanges = true;
      pointer.status = queryDoc.status;
    });

    return {
      hasChanges,
      queryMap,
    };
  }

  public async getQueryMap(pointers: Queries): Promise<QueryMap> {
    return getQueryMap(this.context, pointers, this.finishedQueryMapCache);
  }

  /**
   * Fail every queued or running query and cancel its warehouse job. Timers
   * are left to the owner, which clears them with its own.
   */
  public async cancelPending(pointers: Queries): Promise<void> {
    // Pointer status lags Mongo (the polling runner pushes updates), so a
    // "queued" pointer can have a "running" Mongo doc with externalId set.
    // Take both and let Mongo decide what's still cancellable.
    const pendingIds = pointers
      .filter((q) => q.status === "running" || q.status === "queued")
      .map((q) => q.query);
    if (!pendingIds.length) return;

    // Mark failed BEFORE issuing warehouse cancels. The original runner is
    // still alive with pending timers; paired with updateQueryIfPending in
    // executeQuery, this stops a queued query from being promoted (and
    // firing a fresh external job) while parallel cancel calls are in
    // flight. Also reflects the cancel in the queries-log UI immediately.
    const affected = await markPendingQueriesAsFailed(
      this.context,
      pendingIds,
      QUERY_CANCELLED_BY_USER_ERROR,
    );
    logger.debug(
      { modelId: this.ownerId, affected, attempted: pendingIds.length },
      "Marked queries as cancelled in Mongo",
    );

    await cancelExternalJobsForQueries(
      this.context,
      this.integration,
      pendingIds,
      { modelId: this.ownerId },
    );
  }

  /**
   * While a query is queued, update its heartbeat to show that this runner
   * is still alive, monitoring the dependencies, and will start the query
   * when ready.
   */
  public heartbeatQueued(pointers: Queries): void {
    const ids = pointers.map((q) => q.query);
    if (!ids.length) return;
    touchQueuedQueriesHeartbeat(this.context, ids).catch((e) =>
      logger.warn(e, `Failed to heartbeat queued queries for ${this.ownerId}`),
    );
  }

  /** Refuse new timers and executions. Pending timers keep running. */
  public stop(): void {
    this.stopped = true;
  }

  public clearTimers(): void {
    for (const id of Object.keys(this.pendingTimers)) {
      clearTimeout(this.pendingTimers[id]);
      delete this.pendingTimers[id];
    }
  }

  private queueQueryExecution(
    query: QueryInterface,
    timeout: number = QUERY_EXECUTOR_PARAMS.concurrencyRetry.initialDelayMs,
  ) {
    // Queue query randomly within the window [timeout, timeout*2) to reduce race conditions
    const jitter = Math.floor(Math.random() * timeout);
    logger.debug(
      `${query.id}: Query concurrency limit reached, waiting ${
        timeout + jitter
      } before retrying`,
    );
    this.setTimer(
      query.id,
      setTimeout(() => {
        this.executeQueryWhenReady(query, timeout).catch((e) => {
          // Clear the timer and re-queue; a thrown concurrency check used to
          // leave a stale pendingTimers entry that permanently skipped the query.
          this.clearTimer(query.id);
          if (this.stopped) return;
          logger.warn(
            e,
            `${query.id}: Error while retrying queued query; re-queueing`,
          );
          this.queueQueryExecution(
            query,
            Math.min(
              timeout * 2,
              QUERY_EXECUTOR_PARAMS.concurrencyRetry.maxDelayMs,
            ),
          );
        });
      }, timeout + jitter),
    );
  }

  private async executeQueryWhenReady(
    doc: QueryInterface,
    currentTimeout: number = QUERY_EXECUTOR_PARAMS.concurrencyRetry
      .initialDelayMs,
  ): Promise<void> {
    // If too many queries are running against the datastore, use capped exponential backoff to wait until they've finished
    const concurrencyLimitReached = await this.concurrencyLimitReached();
    if (concurrencyLimitReached) {
      const nextTimeout = Math.min(
        currentTimeout * 2,
        QUERY_EXECUTOR_PARAMS.concurrencyRetry.maxDelayMs,
      );
      this.queueQueryExecution(doc, nextTimeout);
      return;
    }

    this.clearTimer(doc.id);
    const runCallbacks = this.runCallbacks[doc.id];
    if (runCallbacks === undefined) {
      logger.debug(`${doc.id}: Run callbacks not found..`);
      await updateQuery(this.context, doc, {
        finishedAt: new Date(),
        status: "failed",
        error: `Run callbacks not found`,
      });
      return this.onQueryFinish();
    }
    return this.executeQuery(doc, runCallbacks);
  }

  private async executeQuery<
    Rows extends RowsType,
    ProcessedRows extends ProcessedRowsType,
  >(
    doc: QueryInterface,
    {
      run,
      process,
      onFailure,
      onSuccess,
      metadata,
    }: {
      run: (
        query: string,
        setExternalId: ExternalIdCallback,
        queryMetadata: RunQueryMetadata,
      ) => Promise<QueryResponse<Rows>>;
      process?: (rows: Rows) => ProcessedRows;
      onFailure: () => void;
      onSuccess?: (rows: Rows) => void | Promise<void>;
      metadata?: InMemoryQueryMetadata;
    },
  ): Promise<void> {
    // Update heartbeat for the query periodically
    // This lets us detect orphaned queries where the thread died
    const timer = setInterval(() => {
      updateQuery(this.context, doc, { heartbeat: new Date() }).catch((e) => {
        logger.error(e);
      });
    }, QUERY_EXECUTOR_PARAMS.heartbeatIntervalMs);

    // Run the query in the background
    logger.debug(`Start executing query in background: ${doc.id}`);
    // Conditional fence: bail if a concurrent cancel marked the doc failed
    // between scheduling and here — otherwise we'd fire a fresh external
    // job for a cancelled query.
    const stillPending = await updateQueryIfPending(this.context, doc, {
      status: "running",
      heartbeat: new Date(),
      startedAt: new Date(),
    });
    if (!stillPending) {
      clearInterval(timer);
      logger.debug(
        { queryId: doc.id, modelId: this.ownerId },
        "Skipping execution — query no longer pending (likely cancelled)",
      );
      this.onQueryFinish();
      return;
    }
    if (this.stopped) {
      clearInterval(timer);
      await updateQueryIfRunning(this.context, doc, {
        finishedAt: new Date(),
        status: "failed",
        error: "Query runner concluded before execution",
      }).catch((e) =>
        logger.warn(
          e,
          `${doc.id}: Failed to stop query claimed during shutdown`,
        ),
      );
      return;
    }

    const setExternalId = async (
      id: string,
      metadata?: Record<string, string>,
    ) => {
      const status = await setQueryExternalId(this.context, doc, id, metadata);
      if (!this.integration.cancelQuery) return;

      // In case the query was cancelled before externalId was set, detect that and cancel
      // the external job here
      if (status === null || status === "failed") {
        await cancelQueryAndConfirm(
          this.integration,
          { externalId: id, metadata },
          {
            datasourceId: this.integration.datasource.id,
            modelId: this.ownerId,
            queryId: doc.id,
          },
        );
      }
    };

    run(doc.query, setExternalId, {
      ...metadata,
      queryType: doc.queryType || "unknown",
      queryId: doc.id,
    })
      .then(async ({ rows, statistics }) => {
        clearInterval(timer);
        logger.debug("Query succeeded: " + doc.id);
        await updateQuery(this.context, doc, {
          finishedAt: new Date(),
          status: "succeeded",
          rawResult: rows,
          result: process ? process(rows) : rows,
          statistics: statistics,
        });
        if (onSuccess) {
          await onSuccess(rows);
        }
        this.onQueryFinish();
      })
      .catch(async (e) => {
        clearInterval(timer);
        logger.debug("Query failed: " + e.message);
        try {
          const updated = await updateQueryIfRunning(this.context, doc, {
            finishedAt: new Date(),
            status: "failed",
            error: e.message,
          });
          if (!updated) {
            logger.debug(
              `Query ${doc.id} failure not written: already terminal (e.g. user cancel)`,
            );
          }
          onFailure();
          this.onQueryFinish();
        } catch (err) {
          logger.error(err);
        }
      });
  }

  // Limit number of currently running queries
  private async concurrencyLimitReached(): Promise<boolean> {
    const numericConcurrencyLimit = getMaxConcurrentQueriesLimit(
      this.integration.datasource.type,
      this.integration.datasource.settings.maxConcurrentQueries,
    );
    // 0 means no limit.
    if (numericConcurrencyLimit === 0) return false;

    const numRunningQueries = await countRunningQueries(
      this.integration.context.org.id,
      this.integration.datasource.id,
    );
    return numRunningQueries >= numericConcurrencyLimit;
  }

  private setTimer(id: string, timer: NodeJS.Timeout): void {
    if (this.stopped) {
      clearTimeout(timer);
      return;
    }
    this.pendingTimers[id] = timer;
  }

  private clearTimer(id: string): void {
    if (this.pendingTimers[id]) {
      clearTimeout(this.pendingTimers[id]);
      delete this.pendingTimers[id];
    }
  }

  private hasTimer(id: string): boolean {
    return this.pendingTimers[id] !== undefined;
  }
}
