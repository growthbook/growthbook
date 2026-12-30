import { Queries, QueryInterface, QueryStatus } from "shared/types/query";
import { ExternalIdCallback } from "shared/types/integrations";
import { ReqContext } from "back-end/types/request";
import {
  QueryExecutor,
  QueryMap,
  QUERY_EXECUTOR_PARAMS,
} from "back-end/src/queryRunners/QueryExecutor";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import {
  countRunningQueries,
  createNewQuery,
  getQueriesByIds,
  getQueryStatusesByIds,
  markPendingQueriesAsFailed,
  setQueryExternalId,
  updateQuery,
  updateQueryIfPending,
  updateQueryIfRunning,
} from "back-end/src/models/QueryModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  createMockContext,
  createMockIntegration,
  createMockQuery,
  MAX_CONCURRENT_QUERIES,
} from "./queryMocks";

jest.mock("back-end/src/models/QueryModel");
jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: jest.fn(),
}));

const { initialDelayMs, maxDelayMs } = QUERY_EXECUTOR_PARAMS.concurrencyRetry;

describe("QueryExecutor", () => {
  let context: ReqContext;
  let integration: SourceIntegrationInterface;
  let onQueryFinish: jest.Mock;
  let executor: QueryExecutor;

  const makeExecutor = () =>
    new QueryExecutor({
      context,
      integration,
      useCache: false,
      logContext: { modelId: "test-model" },
      onQueryFinish,
    });

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers();
    // No jitter on concurrency retries.
    jest.spyOn(Math, "random").mockReturnValue(0);
    context = createMockContext();
    integration = createMockIntegration();
    onQueryFinish = jest.fn();
    executor = makeExecutor();
    jest.mocked(countRunningQueries).mockResolvedValue(0);
    jest.mocked(getDataSourceById).mockResolvedValue(null);
    jest.mocked(updateQueryIfPending).mockResolvedValue(true);
    jest.mocked(updateQueryIfRunning).mockResolvedValue(true);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const datasourceIsFull = () =>
    jest
      .mocked(countRunningQueries)
      .mockResolvedValueOnce(MAX_CONCURRENT_QUERIES);

  /**
   * Create a query through startQuery. It runs at once unless it has
   * dependencies, is marked runAtEnd, or the datasource is full.
   */
  const start = async (
    name: string,
    options: { dependencies?: string[]; runAtEnd?: boolean } = {},
  ) => {
    const run = jest.fn().mockResolvedValue({ rows: [] });
    jest.mocked(createNewQuery).mockImplementationOnce(async (params) => ({
      ...createMockQuery(
        `qry_${name}`,
        params.running ? "running" : "queued",
        params.dependencies,
      ),
      runAtEnd: params.runAtEnd,
    }));
    const pointer = await executor.startQuery({
      name,
      query: "SELECT 1",
      dependencies: options.dependencies ?? [],
      runAtEnd: options.runAtEnd,
      queryType: "pastExperiment",
      run,
    });
    return { pointer, run };
  };

  const settled = (name: string, status: QueryStatus) => ({
    pointer: { name, query: `qry_${name}`, status },
    doc: createMockQuery(`qry_${name}`, status),
  });

  const docOf = (
    pointer: Queries[number],
    dependencies: string[] = [],
    extra: Partial<QueryInterface> = {},
  ): QueryInterface => ({
    ...createMockQuery(pointer.query, pointer.status, dependencies),
    ...extra,
  });

  const queryMapOf = (
    entries: { pointer: Queries[number]; doc: QueryInterface }[],
  ): QueryMap => new Map(entries.map((e) => [e.pointer.name, e.doc]));

  it("records the metrics a query covers, for its error to reach them", async () => {
    await executor
      .startQuery({
        name: "group_0",
        query: "SELECT 1",
        dependencies: ["qry_dep"],
        metricIds: ["met_a", "met_b"],
        queryType: "experimentMultiMetric",
        run: jest.fn(),
      })
      .catch(() => undefined);

    expect(createNewQuery).toHaveBeenCalledWith(
      expect.objectContaining({ metricIds: ["met_a", "met_b"] }),
    );
  });

  describe("startReadyQueries", () => {
    it("starts a query whose dependencies all succeeded", async () => {
      const dep = settled("dep", "succeeded");
      const a = await start("A", { dependencies: [dep.pointer.query] });

      await executor.startReadyQueries(
        [dep.pointer, a.pointer],
        queryMapOf([
          dep,
          { pointer: a.pointer, doc: docOf(a.pointer, [dep.pointer.query]) },
        ]),
      );

      expect(a.run).toHaveBeenCalledTimes(1);
    });

    it("leaves a query queued while a dependency is still running", async () => {
      const dep = settled("dep", "running");
      const a = await start("A", { dependencies: [dep.pointer.query] });

      await executor.startReadyQueries(
        [dep.pointer, a.pointer],
        queryMapOf([
          dep,
          { pointer: a.pointer, doc: docOf(a.pointer, [dep.pointer.query]) },
        ]),
      );

      expect(a.run).not.toHaveBeenCalled();
      expect(updateQuery).not.toHaveBeenCalled();
    });

    it("fails a query whose dependency failed, without running it", async () => {
      const dep = settled("dep", "failed");
      const a = await start("A", { dependencies: [dep.pointer.query] });

      await executor.startReadyQueries(
        [dep.pointer, a.pointer],
        queryMapOf([
          dep,
          { pointer: a.pointer, doc: docOf(a.pointer, [dep.pointer.query]) },
        ]),
      );

      expect(updateQuery).toHaveBeenCalledWith(
        context,
        expect.objectContaining({ id: "qry_A" }),
        expect.objectContaining({
          status: "failed",
          error: expect.stringContaining("Dependencies failed"),
        }),
      );
      expect(a.run).not.toHaveBeenCalled();
      expect(onQueryFinish).toHaveBeenCalled();
    });

    it("handles each query by its own dependencies in one pass", async () => {
      const ok = settled("ok", "succeeded");
      const pending = settled("pending", "running");
      const failed = settled("failed", "failed");
      const a = await start("A", { dependencies: [ok.pointer.query] });
      const b = await start("B", { dependencies: [pending.pointer.query] });
      const c = await start("C", { dependencies: [failed.pointer.query] });

      await executor.startReadyQueries(
        [ok.pointer, pending.pointer, failed.pointer].concat(
          a.pointer,
          b.pointer,
          c.pointer,
        ),
        queryMapOf([
          ok,
          pending,
          failed,
          { pointer: a.pointer, doc: docOf(a.pointer, [ok.pointer.query]) },
          {
            pointer: b.pointer,
            doc: docOf(b.pointer, [pending.pointer.query]),
          },
          {
            pointer: c.pointer,
            doc: docOf(c.pointer, [failed.pointer.query]),
          },
        ]),
      );

      expect(a.run).toHaveBeenCalledTimes(1);
      expect(b.run).not.toHaveBeenCalled();
      expect(c.run).not.toHaveBeenCalled();
      expect(updateQuery).toHaveBeenCalledWith(
        context,
        expect.objectContaining({ id: "qry_C" }),
        expect.objectContaining({ status: "failed" }),
      );
    });

    it("skips a query waiting on a concurrency retry and still starts the ones after it", async () => {
      const dep = settled("dep", "succeeded");
      datasourceIsFull();
      const waiting = await start("waiting");
      const b = await start("B", { dependencies: [dep.pointer.query] });
      const c = await start("C", { dependencies: [dep.pointer.query] });

      await executor.startReadyQueries(
        [dep.pointer, waiting.pointer, b.pointer, c.pointer],
        queryMapOf([
          { pointer: waiting.pointer, doc: docOf(waiting.pointer) },
          dep,
          { pointer: b.pointer, doc: docOf(b.pointer, [dep.pointer.query]) },
          { pointer: c.pointer, doc: docOf(c.pointer, [dep.pointer.query]) },
        ]),
      );

      expect(waiting.run).not.toHaveBeenCalled();
      expect(b.run).toHaveBeenCalledTimes(1);
      expect(c.run).toHaveBeenCalledTimes(1);
    });

    it("holds a runAtEnd query back and still starts a ready query listed after it", async () => {
      const dep = settled("dep", "succeeded");
      const end = await start("end", { runAtEnd: true });
      const b = await start("B", { dependencies: [dep.pointer.query] });

      await executor.startReadyQueries(
        [dep.pointer, end.pointer, b.pointer],
        queryMapOf([
          {
            pointer: end.pointer,
            doc: docOf(end.pointer, [], { runAtEnd: true }),
          },
          dep,
          { pointer: b.pointer, doc: docOf(b.pointer, [dep.pointer.query]) },
        ]),
      );

      expect(end.run).not.toHaveBeenCalled();
      expect(b.run).toHaveBeenCalledTimes(1);
    });
  });

  describe("concurrency retry", () => {
    it("starts the query once the datasource has room", async () => {
      datasourceIsFull();
      const a = await start("A");
      expect(a.pointer.status).toBe("queued");
      expect(a.run).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(initialDelayMs);

      expect(a.run).toHaveBeenCalledTimes(1);
    });

    it("starts the query once the data source's concurrency limit is raised", async () => {
      jest
        .mocked(countRunningQueries)
        .mockResolvedValue(MAX_CONCURRENT_QUERIES);
      const a = await start("A");

      await jest.advanceTimersByTimeAsync(initialDelayMs);
      expect(a.run).not.toHaveBeenCalled();

      jest.mocked(getDataSourceById).mockResolvedValue({
        ...integration.datasource,
        settings: { maxConcurrentQueries: String(MAX_CONCURRENT_QUERIES * 2) },
      });
      await jest.advanceTimersByTimeAsync(2 * maxDelayMs);

      expect(a.run).toHaveBeenCalledTimes(1);
      expect(getDataSourceById).toHaveBeenCalledWith(context, "test-ds");
    });

    it("re-queues the query when the concurrency check throws", async () => {
      datasourceIsFull();
      const a = await start("A");
      jest
        .mocked(countRunningQueries)
        .mockRejectedValueOnce(new Error("mongo down"));

      await jest.advanceTimersByTimeAsync(initialDelayMs);
      expect(a.run).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(
        Math.min(initialDelayMs * 2, maxDelayMs),
      );
      expect(a.run).toHaveBeenCalledTimes(1);
    });

    it("drops the retry on shutdown", async () => {
      datasourceIsFull();
      const a = await start("A");

      executor.shutdown();
      await jest.advanceTimersByTimeAsync(maxDelayMs);

      expect(a.run).not.toHaveBeenCalled();
      expect(updateQueryIfPending).not.toHaveBeenCalled();
    });

    it("fails a query its retry claims after stop, instead of running it", async () => {
      datasourceIsFull();
      const a = await start("A");

      executor.stop();
      await jest.advanceTimersByTimeAsync(initialDelayMs);

      expect(a.run).not.toHaveBeenCalled();
      expect(updateQueryIfRunning).toHaveBeenCalledWith(
        context,
        expect.objectContaining({ id: "qry_A" }),
        expect.objectContaining({ status: "failed" }),
      );
    });
  });

  describe("syncPointers", () => {
    it("returns pointers with the doc statuses and leaves the input untouched", async () => {
      const pointers: Queries = [
        { name: "a", query: "qry_a", status: "running" },
        { name: "b", query: "qry_b", status: "running" },
      ];
      jest
        .mocked(getQueriesByIds)
        .mockResolvedValue([
          createMockQuery("qry_a", "succeeded"),
          createMockQuery("qry_b", "running"),
        ]);

      const synced = await executor.syncPointers(pointers);

      expect(synced.hasChanges).toBe(true);
      expect(synced.pointers.map((p) => p.status)).toEqual([
        "succeeded",
        "running",
      ]);
      expect(pointers.map((p) => p.status)).toEqual(["running", "running"]);
      expect(synced.queryMap.get("a")?.id).toBe("qry_a");
    });

    it("reports no change when every status already matches", async () => {
      const pointers: Queries = [
        { name: "a", query: "qry_a", status: "running" },
      ];
      jest
        .mocked(getQueriesByIds)
        .mockResolvedValue([createMockQuery("qry_a", "running")]);

      const synced = await executor.syncPointers(pointers);

      expect(synced.hasChanges).toBe(false);
      expect(synced.pointers).toEqual(pointers);
    });

    it("reads a succeeded query once, then serves it from the cache", async () => {
      const pointers: Queries = [
        { name: "a", query: "qry_a", status: "running" },
      ];
      jest
        .mocked(getQueriesByIds)
        .mockResolvedValue([createMockQuery("qry_a", "succeeded")]);

      await executor.syncPointers(pointers);
      await executor.syncPointers(pointers);

      expect(jest.mocked(getQueriesByIds).mock.calls.map((c) => c[1])).toEqual([
        ["qry_a"],
        [],
      ]);
    });

    it("re-reads when the name now points at a different query", async () => {
      jest
        .mocked(getQueriesByIds)
        .mockImplementation(async (ctx, ids) =>
          ids.map((id) => createMockQuery(id, "succeeded")),
        );

      await executor.syncPointers([
        { name: "a", query: "qry_old", status: "running" },
      ]);
      const synced = await executor.syncPointers([
        { name: "a", query: "qry_new", status: "running" },
      ]);

      expect(synced.queryMap.get("a")?.id).toBe("qry_new");
    });
  });

  describe("external job ids", () => {
    it.each([true, false])(
      "cancels the warehouse job when cancellation precedes external ID persistence: %s",
      async (cancelBeforeExternalId) => {
        let storedQuery = createMockQuery("qry_late_id", "running");
        const canceller = makeExecutor();
        const cancelQuery = jest.fn().mockResolvedValue(undefined);
        integration.cancelQuery = cancelQuery;
        jest
          .mocked(setQueryExternalId)
          .mockImplementation(async (ctx, doc, externalId, metadata) => {
            expect(doc.id).toBe(storedQuery.id);
            storedQuery = {
              ...storedQuery,
              externalId,
              externalIdMetadata: metadata,
            };
            return storedQuery.status;
          });
        jest
          .mocked(getQueriesByIds)
          .mockImplementation(async () => [storedQuery]);
        jest
          .mocked(getQueryStatusesByIds)
          .mockRejectedValue(
            new Error("Status lookup temporarily unavailable"),
          );
        jest.mocked(markPendingQueriesAsFailed).mockImplementation(async () => {
          storedQuery = { ...storedQuery, status: "failed" };
          return 1;
        });
        const run = jest.fn(
          (sql: string, setExternalId: ExternalIdCallback) => {
            expect(setExternalId).toEqual(expect.any(Function));
            return new Promise<{ rows: [] }>(() => {});
          },
        );
        jest.mocked(createNewQuery).mockResolvedValue(storedQuery);

        const pointer = await executor.startQuery({
          name: "a",
          query: storedQuery.query,
          dependencies: [],
          queryType: "pastExperiment",
          run,
        });
        await jest.advanceTimersByTimeAsync(0);
        const setExternalId = run.mock.calls[0][1];
        const metadata = { location: "europe-west2" };

        if (cancelBeforeExternalId) {
          await canceller.cancelPending([pointer]);
          expect(cancelQuery).not.toHaveBeenCalled();
          await setExternalId("job_late_id", metadata);
        } else {
          await setExternalId("job_late_id", metadata);
          expect(cancelQuery).not.toHaveBeenCalled();
          await canceller.cancelPending([pointer]);
        }

        expect(cancelQuery).toHaveBeenCalledTimes(1);
        expect(cancelQuery).toHaveBeenCalledWith("job_late_id", metadata);
        expect(storedQuery).toMatchObject({
          status: "failed",
          externalId: "job_late_id",
          externalIdMetadata: metadata,
        });
      },
    );

    it("collects results while the query remains running", async () => {
      const query = createMockQuery("qry_status_lookup", "running");
      const onSuccess = jest.fn();
      const onFailure = jest.fn();
      integration.cancelQuery = jest.fn().mockResolvedValue(undefined);
      jest.mocked(updateQuery).mockResolvedValue(query);
      jest.mocked(setQueryExternalId).mockResolvedValue("running");
      jest.mocked(createNewQuery).mockResolvedValue(query);

      await executor.startQuery({
        name: "a",
        query: query.query,
        dependencies: [],
        queryType: "pastExperiment",
        run: async (sql, setExternalId) => {
          await setExternalId("job_status_lookup", { location: "EU" });
          return { rows: [] };
        },
        onSuccess,
        onFailure,
      });
      await jest.advanceTimersByTimeAsync(0);

      expect(onSuccess).toHaveBeenCalledWith([]);
      expect(onFailure).not.toHaveBeenCalled();
      expect(integration.cancelQuery).not.toHaveBeenCalled();
      expect(onQueryFinish).toHaveBeenCalled();
    });
  });
});
