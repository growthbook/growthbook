import EventEmitter, { once } from "events";
import {
  Queries,
  QueryPointer,
  QueryStatus,
  QueryRunnerFailureCause,
} from "shared/types/query";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import { getErrorMessage } from "back-end/src/util/errors";
import { logger } from "back-end/src/util/logger";
import {
  QueryExecutor,
  QueryMap,
  QUERY_CANCELLED_BY_USER_ERROR,
  QUERY_EXECUTOR_PARAMS,
  ProcessedRowsType,
  RowsType,
  StartQueryParams,
} from "back-end/src/queryRunners/QueryExecutor";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import {
  ExperimentUpdateExecutionLogger,
  ExperimentUpdateTimingPhase,
  SnapshotRunnerRole,
} from "back-end/src/services/experimentUpdateExecutionLogger";

export type RunnerStatus = "pending" | "running" | "finishing" | "finished";

export type InterfaceWithQueries = {
  runStarted: Date | null;
  queries: Queries;
  organization: string;
  id: string;
};

export type QueryStatusEndpointResponse = {
  status: number;
  queryStatus: QueryStatus;
  elapsed: number;
  finished: number;
  total: number;
};

/** How a run ended. Empty while its queries are still going. */
type RunOutcome<Result> = {
  result?: Result;
  error?: string;
  failureCause?: QueryRunnerFailureCause;
};

const FINISH_EVENT = "finish";

/** Every timing and retry knob of a query runner. */
export const QUERY_RUNNER_PARAMS = {
  /** How a run paces its refresh passes and recovers the ones it loses. */
  refresh: {
    /**
     * Minimum time between pass starts. A finish after a quiet period
     * refreshes at once; finishes inside the interval share one pass.
     */
    minIntervalMs: 100,
    /**
     * How often to re-arm a dropped refresh while the runner is active.
     * Query completions normally drive refresh; this recovers single-shot
     * hand-offs that were lost (stale reads, dropped timers). Long on
     * purpose: recovery, not latency.
     */
    watchdogIntervalMs: 5 * 60 * 1000,
    /**
     * Stop retrying after this many consecutive failed passes. Missing
     * snapshots (cancel deleted the doc) stand down instead of erroring.
     */
    maxConsecutiveFailures: 5,
  },
} as const;
const MAX_NAMES_IN_ERROR = 5;

const GENERIC_QUERY_FAILURE_ERROR =
  "Failed to run a majority of the database queries";

/**
 * Prefer a root-cause warehouse error over "Dependencies failed: ..."
 * cascade messages, then fall back to a generic failure string.
 */
export function getQueryFailureError(queryMap: QueryMap): string {
  const failed = Array.from(queryMap.values()).filter(
    (q) => q.status === "failed" && q.error,
  );
  const rootCause = failed.find(
    (q) => !q.error?.startsWith("Dependencies failed"),
  );
  return (rootCause ?? failed[0])?.error || GENERIC_QUERY_FAILURE_ERROR;
}

export function getQueryFailureCause(
  queryMap: QueryMap,
): QueryRunnerFailureCause {
  // A separate runner can observe cancellation before the snapshot is marked terminal.
  return Array.from(queryMap.values()).some(
    (query) =>
      query.status === "failed" &&
      !!query.error?.startsWith(QUERY_CANCELLED_BY_USER_ERROR),
  )
    ? "cancelled"
    : "query";
}

/**
 * Roll up pointer statuses: failed if at least half failed, running while
 * any are queued/running, partially-succeeded if a minority failed.
 */
export function rollupQueryStatus(queries: Queries): QueryStatus {
  const failedQueries = queries.filter((q) => q.status === "failed");
  const runningQueries = queries.filter((q) => q.status === "running");
  const queuedQueries = queries.filter((q) => q.status === "queued");

  const totalQueries = queries.length;

  if (failedQueries.length >= totalQueries / 2) return "failed";

  if (queuedQueries.length + runningQueries.length > 0) return "running";

  if (failedQueries.length > 0) return "partially-succeeded";

  return "succeeded";
}

/**
 * Refuse analysis when query docs or their stored results are missing from
 * the read. A partial map would otherwise zero-fill metrics into a published
 * "no difference" snapshot. Exported for tests.
 */
export function assertQueryMapComplete(
  queries: Queries,
  queryMap: QueryMap,
): void {
  const missing = queries.filter((pointer) => {
    const doc = queryMap.get(pointer.name);
    if (doc === undefined) return true;
    return (
      doc.status === "succeeded" &&
      (doc.result === undefined || doc.result === null)
    );
  });
  if (missing.length > 0) {
    const names = missing
      .slice(0, MAX_NAMES_IN_ERROR)
      .map((q) => q.name)
      .join(", ");
    throw new Error(
      `Refusing to run analysis with incomplete query results: ${missing.length} of ${queries.length} query docs are missing or have no stored result (${names}${missing.length > MAX_NAMES_IN_ERROR ? ", ..." : ""})`,
    );
  }
}

const activeRunners = new Set<
  QueryRunner<InterfaceWithQueries, unknown, unknown>
>();
const runnerEvents = new EventEmitter();

export function getActiveQueryRunnerCount(): number {
  return activeRunners.size;
}

export async function waitForActiveQueryRunners(): Promise<void> {
  while (activeRunners.size) {
    await once(runnerEvents, "idle");
  }
}

export abstract class QueryRunner<
  Model extends InterfaceWithQueries,
  Params,
  Result,
> {
  public model: Model;
  public integration: SourceIntegrationInterface;
  public context: ReqContext | ApiReqContext;
  /** Set from arming a refresh pass until that pass starts. */
  private refreshTimer: null | NodeJS.Timeout = null;
  private emitter: EventEmitter;
  public status: RunnerStatus = "pending";
  public result: Result | null = null;
  public error = "";
  /** False until startAnalysis lets refresh passes run. */
  private refreshEnabled = false;
  private executor: QueryExecutor;
  private heartbeatTimer: null | NodeJS.Timeout = null;
  private refreshWatchdogTimer: null | NodeJS.Timeout = null;
  private lastRefreshStartedAt = Number.NEGATIVE_INFINITY;
  private consecutiveRefreshFailures = 0;
  /** Serializes refresh passes so two cannot analyze or mutate model at once. */
  private refreshChain: Promise<void> = Promise.resolve();
  // Snapshot runners report this as who concluded the snapshot.
  protected concludedBy: SnapshotRunnerRole = "runner";
  protected experimentUpdateExecutionLogger: ExperimentUpdateExecutionLogger | null =
    null;

  public constructor(
    context: ReqContext | ApiReqContext,
    model: Model,
    integration: SourceIntegrationInterface,
    useCache = true,
  ) {
    this.model = model;
    this.integration = integration;
    this.context = context;
    this.emitter = new EventEmitter();
    this.executor = new QueryExecutor({
      context,
      integration,
      useCache,
      logContext: { modelId: model.id },
      onQueryFinish: () => this.onQueryFinish(),
    });

    if (!this.checkPermissions()) {
      this.context.permissions.throwPermissionError();
    }
  }

  abstract checkPermissions(): boolean;

  abstract startQueries(params: Params): Promise<Queries>;

  abstract runAnalysis(queryMap: QueryMap): Promise<Result>;

  abstract getLatestModel(): Promise<Model>;

  abstract updateModel(params: {
    status: QueryStatus;
    queries: Queries;
    runStarted?: Date;
    result?: Result;
    error?: string;
    failureCause?: QueryRunnerFailureCause;
  }): Promise<Model>;

  /** Drop the pending refresh pass and shut the executor down. */
  private abortPendingWork(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.executor.shutdown();
  }

  private isFinished(): boolean {
    return this.status === "finished";
  }

  private isStopping(): boolean {
    return this.status === "finishing" || this.isFinished();
  }

  /**
   * Called periodically while the runner is active. Override to refresh an
   * external lock; default is a no-op.
   */
  protected onHeartbeat(): void {}

  private startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      this.onHeartbeat();
      this.executor.heartbeatQueued(this.model.queries);
    }, QUERY_EXECUTOR_PARAMS.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private startRefreshWatchdog(): void {
    if (this.refreshWatchdogTimer) return;
    this.refreshWatchdogTimer = setInterval(() => {
      this.runRefreshWatchdogCheck();
    }, QUERY_RUNNER_PARAMS.refresh.watchdogIntervalMs);
  }

  private stopRefreshWatchdog(): void {
    if (this.refreshWatchdogTimer) {
      clearInterval(this.refreshWatchdogTimer);
      this.refreshWatchdogTimer = null;
    }
  }

  /** Re-arm the refresh when nothing else will. */
  private runRefreshWatchdogCheck(): void {
    logger.debug(`Refresh watchdog tick for ${this.model.id}`);
    this.scheduleRefreshPass();
  }

  /** A query may have reached a terminal status; arm a refresh pass. */
  protected onQueryFinish(): void {
    logger.debug(`Query finished for ${this.model.id} runner`);
    this.scheduleRefreshPass();
  }

  /**
   * Arm one refresh pass, no earlier than the minimum interval after the last
   * pass started. An armed pass covers any later request until it starts.
   */
  private scheduleRefreshPass(): void {
    if (this.isStopping()) {
      logger.debug(`Skipping refresh of ${this.model.id}: runner concluded`);
      return;
    }
    // Dependency-free queries can finish while startAnalysis is still
    // persisting the DAG; wait so refresh cannot read an empty query list.
    if (!this.refreshEnabled) {
      logger.debug(`Deferring refresh of ${this.model.id} until enabled`);
      return;
    }
    if (this.refreshTimer) {
      logger.debug(`Refresh of ${this.model.id} already pending`);
      return;
    }
    const delay = Math.max(
      0,
      this.lastRefreshStartedAt +
        QUERY_RUNNER_PARAMS.refresh.minIntervalMs -
        performance.now(),
    );
    logger.debug(`Refreshing ${this.model.id} in ${delay} ms`);
    this.refreshTimer = setTimeout(() => this.queueRefreshPass(), delay);
  }

  /**
   * Persist a terminal error. Snapshot runners override to write only while
   * status is still running, so a cancel/reaper conclusion is not clobbered.
   */
  protected async writeErrorIfStillActive(error: string): Promise<void> {
    this.model = await this.updateModel({
      status: "failed",
      queries: this.model.queries,
      error,
    });
  }

  /** Abort pending work, persist the error, and finish the runner. */
  private async shutDownWithError(error: string): Promise<void> {
    this.setStatus("finishing");
    this.stopRefreshWatchdog();
    this.abortPendingWork();
    const fullError = "Error finalizing query results: " + error;
    try {
      await this.writeErrorIfStillActive(fullError);
    } catch (writeErr) {
      logger.error(
        writeErr,
        "Failed to persist error status for runner of " + this.model.id,
      );
    }
    this.setStatus("finished", fullError);
  }

  /** Enqueue one refresh pass on the serialized chain. */
  private queueRefreshPass(): void {
    this.refreshChain = this.refreshChain
      .then(() => this.runRefreshPass())
      .catch(async (e) => {
        // Keep the chain alive; count toward the failure budget.
        if (this.isFinished()) return;
        this.consecutiveRefreshFailures++;
        logger.error(
          e,
          "Unexpected error in refresh pass chain for " + this.model.id,
        );
        if (
          this.consecutiveRefreshFailures >=
          QUERY_RUNNER_PARAMS.refresh.maxConsecutiveFailures
        ) {
          await this.shutDownWithError(getErrorMessage(e));
        }
      });
  }

  /**
   * Finish without writing an error when the DB record already concluded
   * elsewhere. Resolves waitForResults successfully so a user cancel does
   * not disable scheduled auto-updates.
   */
  private standDown(reason: string): void {
    logger.warn(`Runner of ${this.model.id} standing down: ${reason}`);
    this.abortPendingWork();
    this.setStatus("finished", "");
  }

  /**
   * Whether the persisted model is already terminal. Default false; snapshot
   * runners override using their status field.
   */
  protected isModelTerminal(_model: Model): boolean {
    return false;
  }

  /**
   * True when getLatestModel failed because the snapshot doc is gone (cancel),
   * matching the message thrown by the three experiment snapshot runners.
   */
  protected isMissingModelError(error: unknown): boolean {
    return (
      error instanceof Error &&
      error.message.startsWith("Could not load snapshot model:")
    );
  }

  /**
   * One refresh pass: re-fetch the model, reconcile pointers, start ready
   * queries, finalize when done. Retried by the watchdog until the failure
   * budget is exhausted.
   */
  private async runRefreshPass(): Promise<void> {
    // Cleared before the first read, so a finish from here on arms a new pass.
    this.refreshTimer = null;
    if (this.isFinished()) return;
    this.lastRefreshStartedAt = performance.now();
    let latest: Model;
    try {
      logger.debug("Getting latest model for " + this.model.id);
      latest = await this.getLatestModel();
    } catch (e) {
      if (this.isFinished()) return;
      this.consecutiveRefreshFailures++;
      if (
        this.consecutiveRefreshFailures >=
        QUERY_RUNNER_PARAMS.refresh.maxConsecutiveFailures
      ) {
        if (this.isMissingModelError(e)) {
          this.standDown(
            `model is missing after ${this.consecutiveRefreshFailures} attempts (${
              e instanceof Error ? e.message : String(e)
            })`,
          );
          return;
        }
        // Call updateModel so locks (e.g. aggregated fact tables) release.
        await this.shutDownWithError(getErrorMessage(e));
        return;
      }
      logger.warn(
        e,
        `Could not re-fetch model for runner of ${this.model.id} (attempt ${this.consecutiveRefreshFailures} of ${QUERY_RUNNER_PARAMS.refresh.maxConsecutiveFailures}); the refresh watchdog will retry`,
      );
      return;
    }
    if (this.isFinished()) return;
    if (this.isModelTerminal(latest)) {
      this.model = latest;
      this.standDown("model is already terminal in the database");
      return;
    }
    this.model = latest;
    // startAnalysis never runs with an empty DAG, so empty queries here
    // means cancelQueries() on another instance wrote queries: [].
    if (this.status === "running" && latest.queries.length === 0) {
      this.standDown("query list was emptied by a cancel");
      return;
    }
    try {
      const queryMap = await this.refreshQueryStatuses();
      if (this.isFinished()) return;
      await this.executor.startReadyQueries(this.model.queries, queryMap);
      this.consecutiveRefreshFailures = 0;
    } catch (e) {
      if (this.isFinished()) return;
      this.consecutiveRefreshFailures++;
      if (
        this.consecutiveRefreshFailures <
        QUERY_RUNNER_PARAMS.refresh.maxConsecutiveFailures
      ) {
        logger.warn(
          e,
          `Error refreshing query statuses for runner of ${this.model.id} (attempt ${this.consecutiveRefreshFailures} of ${QUERY_RUNNER_PARAMS.refresh.maxConsecutiveFailures}); the refresh watchdog will retry`,
        );
        return;
      }
      logger.error(
        e,
        "Error refreshing query statuses for runner of " + this.model.id,
      );
      await this.shutDownWithError(getErrorMessage(e));
    }
  }

  setExperimentUpdateExecutionLogger(
    logger: ExperimentUpdateExecutionLogger | null,
  ): void {
    this.experimentUpdateExecutionLogger = logger;
  }

  withExperimentUpdateTiming<T>(
    phase: ExperimentUpdateTimingPhase,
    fn: () => Promise<T> | T,
  ): Promise<T> | T {
    if (!this.experimentUpdateExecutionLogger) {
      return fn();
    }
    return this.experimentUpdateExecutionLogger.withTiming(phase, fn);
  }

  public async startAnalysis(params: Params): Promise<Model> {
    activeRunners.add(this);
    try {
      return await this.startAndPersistQueries(params);
    } finally {
      if (this.status === "pending") this.stopTracking();
    }
  }

  private async startAndPersistQueries(params: Params): Promise<Model> {
    logger.debug(this.model.id + " runner: Starting queries");
    const queries = await this.withExperimentUpdateTiming("generateSql", () =>
      this.startQueries(params),
    );
    this.experimentUpdateExecutionLogger?.startPhase("runQueries");
    this.model.queries = queries;

    if (queries.length === 0) {
      this.experimentUpdateExecutionLogger?.endPhase("runQueries");
      const noQueriesError = "No queries were generated for this analysis";
      logger.debug(this.model.id + " runner: " + noQueriesError);
      const newModel = await this.updateModel({
        status: "failed",
        queries: [],
        runStarted: new Date(),
        error: noQueriesError,
        failureCause: "no-queries",
      });
      this.model = newModel;
      this.setStatus("finished", noQueriesError);
      return newModel;
    }

    // If already finished (queries were cached)
    let error = "";
    let failureCause: QueryRunnerFailureCause | undefined;
    let result: Result | undefined = undefined;

    const queryStatus = this.getOverallQueryStatus();
    if (queryStatus === "succeeded") {
      logger.debug(this.model.id + " runner: Query already succeeded (cached)");
      const queryMap = await this.executor.getQueryMap(queries);
      try {
        // No refresh loop yet; incomplete cached results fail the run now.
        assertQueryMapComplete(queries, queryMap);
        this.experimentUpdateExecutionLogger?.endPhase("runQueries");
        result = await this.withExperimentUpdateTiming("analyze", () =>
          this.runAnalysis(queryMap),
        );
        logger.debug(this.model.id + " runner: Ran analysis successfully");
      } catch (e) {
        logger.error(e, this.model.id + " runner: Error running analysis");
        error = "Error running analysis: " + e.message;
        failureCause = "analysis";
      }
    } else if (queryStatus === "failed") {
      this.experimentUpdateExecutionLogger?.endPhase("runQueries");
      logger.debug(this.model.id + " runner: Query failed immediately");
      error = "Error running one or more database queries";
      failureCause = getQueryFailureCause(
        await this.executor.getQueryMap(queries),
      );
    }

    const newModel = await this.updateModel({
      status: error ? "failed" : queryStatus,
      queries,
      runStarted: new Date(),
      result: result,
      error: error,
      failureCause,
    });
    this.model = newModel;

    if (error || result) {
      this.setStatus("finished", error, result);
    } else {
      this.setStatus("running");
      try {
        await this.beforeFirstRefresh();
      } finally {
        this.refreshEnabled = true;
        // Pick up any query completions that happened before this point.
        this.scheduleRefreshPass();
      }
    }

    return newModel;
  }

  /**
   * Runs once the query DAG is persisted; refresh passes wait for it to
   * settle. Default is a no-op.
   */
  protected async beforeFirstRefresh(): Promise<void> {}

  /**
   * Recovers a snapshot so it goes to a terminal state.
   * Returns true if the snapshot was finalized successfully.
   */
  public async finalizeFromPersistedResults(): Promise<boolean> {
    this.concludedBy = "recovery";
    // Direct assignment: setStatus("running") arms heartbeat and watchdog
    // timers, which a one-shot job must not.
    this.status = "running";
    activeRunners.add(this);
    try {
      await this.refreshQueryStatuses();
      return this.finishedWithoutError();
    } finally {
      this.stopTracking();
    }
  }

  private stopTracking(): void {
    if (activeRunners.delete(this) && !activeRunners.size) {
      runnerEvents.emit("idle");
    }
  }

  private finishedWithoutError(): boolean {
    return this.status === "finished" && !this.error;
  }

  private setStatus(
    status: RunnerStatus,
    error: string = "",
    result: Result | null = null,
  ) {
    // Status already up-to-date
    if (status === this.status) return;

    this.status = status;
    this.error = error;
    this.result = result;
    if (this.isStopping()) this.executor.stop();

    if (this.status === "running") {
      this.startHeartbeat();
      this.startRefreshWatchdog();
    }

    if (this.status === "finished") {
      this.stopHeartbeat();
      this.stopRefreshWatchdog();
      this.stopTracking();
      this.emitter.emit(FINISH_EVENT);
    }
  }

  public async waitForResults(): Promise<void> {
    // Already finished
    if (this.status === "finished") {
      if (this.error) {
        throw new Error(this.error);
      } else {
        return;
      }
    }

    // Otherwise, add a listener and wait
    await new Promise<void>((resolve, reject) => {
      this.emitter.once(FINISH_EVENT, () => {
        if (this.error) {
          reject(this.error);
        } else {
          resolve();
        }
      });
    });
  }

  /**
   * Bring the pointers up to date with their query docs, persist any change,
   * and conclude the run once the queries have settled.
   */
  public async refreshQueryStatuses(): Promise<QueryMap> {
    const statusBefore = this.getOverallQueryStatus();
    logger.debug("Refreshing query statuses for " + this.model.id);
    if (!this.hasQueriesToRefresh()) return new Map();

    const model = this.model;
    const { pointers, hasChanges, queryMap } = await this.executor.syncPointers(
      model.queries,
    );
    if (model !== this.model) return queryMap;
    this.model.queries = pointers;
    const queryStatus = this.getOverallQueryStatus();

    // A mid-run runner whose queries have settled must conclude even when no
    // pointer changed in this pass. Pending runners keep the fast path.
    const mustConclude = this.status === "running" && queryStatus !== "running";

    logger.debug(
      this.model.id +
        " has changes? " +
        hasChanges +
        ", New Status: " +
        queryStatus,
    );

    if (!hasChanges && !mustConclude) return queryMap;

    let outcome: RunOutcome<Result> = {};
    if (queryStatus === "failed") {
      if (statusBefore === "running") {
        this.experimentUpdateExecutionLogger?.endPhase("runQueries");
        logger.debug(
          "Query failed for " +
            this.model.id +
            " runner, transitioning to error state",
        );
      }
      outcome = {
        error: getQueryFailureError(queryMap),
        failureCause: getQueryFailureCause(queryMap),
      };
    } else if (
      queryStatus !== "running" &&
      (statusBefore === "running" || mustConclude)
    ) {
      outcome = await this.analyze(queryMap, queryStatus);
    }

    this.model = await this.updateModel({
      status: outcome.error ? "failed" : queryStatus,
      queries: this.model.queries,
      result: outcome.result,
      // Empty string clears stale error text; mongoose strips undefined from $set.
      error: outcome.error ?? "",
      failureCause: outcome.failureCause,
    });

    if (outcome.error || outcome.result) {
      this.setStatus("finished", outcome.error, outcome.result);
    }
    return queryMap;
  }

  /**
   * Whether a refresh has anything to read. With no queued or running
   * pointer there is usually nothing to do. Mid-run it means another writer
   * persisted terminal statuses without concluding the run, so the refresh
   * goes ahead and finalizes from the persisted results.
   */
  private hasQueriesToRefresh(): boolean {
    if (
      this.model.queries.some(
        (q) => q.status === "running" || q.status === "queued",
      )
    ) {
      return true;
    }
    if (this.status !== "running") {
      logger.debug(
        "No running or queued queries for " + this.model.id + ", return",
      );
      return false;
    }
    if (this.model.queries.length === 0) {
      // Unreachable if runRefreshPass stood down first; guard anyway.
      logger.debug(
        `No queries for ${this.model.id} but runner status is "${this.status}". ` +
          `The persisted query DAG is empty; nothing to refresh.`,
      );
      return false;
    }
    logger.warn(
      `All queries for ${this.model.id} are terminal but runner status is "${this.status}"; finalizing from persisted results`,
    );
    return true;
  }

  /**
   * Run the analysis over settled queries. An incomplete read throws so the
   * watchdog retries the pass; a failing analysis is the run's outcome.
   */
  private async analyze(
    queryMap: QueryMap,
    queryStatus: QueryStatus,
  ): Promise<RunOutcome<Result>> {
    assertQueryMapComplete(this.model.queries, queryMap);
    logger.info(
      `Running analysis for ${this.model.id} (${this.model.queries.length} queries, status ${queryStatus})`,
    );
    try {
      this.experimentUpdateExecutionLogger?.endPhase("runQueries");
      const result = await this.withExperimentUpdateTiming("analyze", () =>
        this.runAnalysis(queryMap),
      );
      logger.debug(`Queries ${queryStatus}, ran analysis successfully`);
      return { result };
    } catch (e) {
      logger.error(e, `Queries ${queryStatus}, failed running analysis`);
      return {
        error: "Error running analysis: " + e.message,
        failureCause:
          getQueryFailureCause(queryMap) === "cancelled"
            ? "cancelled"
            : "analysis",
      };
    }
  }

  /** Pass a reason when something other than a user stops the queries. */
  public async cancelQueries(reason?: string): Promise<void> {
    if (
      !this.model.queries.some(
        (q) => q.status === "running" || q.status === "queued",
      )
    ) {
      return;
    }

    await this.executor.cancelPending(this.model.queries, reason);
    this.abortPendingWork();
    const newModel = await this.updateModel({
      queries: [],
      status: "failed",
      error: reason ?? "",
      failureCause: "cancelled",
    });
    this.model = newModel;

    this.setStatus("finished", reason ?? "Queries cancelled by user");
  }

  /** Create one query of the run. Called by subclasses from startQueries. */
  protected startQuery<
    Rows extends RowsType,
    ProcessedRows extends ProcessedRowsType,
  >(params: StartQueryParams<Rows, ProcessedRows>): Promise<QueryPointer> {
    return this.executor.startQuery(params);
  }

  protected getOverallQueryStatus(): QueryStatus {
    return rollupQueryStatus(this.model.queries);
  }
}
