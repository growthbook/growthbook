import { Queries, QueryInterface, QueryStatus } from "shared/types/query";
import { ExternalIdCallback } from "shared/types/integrations";
import { ReqContext } from "back-end/types/request";
import {
  QueryRunner,
  QueryMap,
  InterfaceWithQueries,
  assertQueryMapComplete,
  rollupQueryStatus,
  getQueryFailureError,
  getQueryFailureCause,
  DEBOUNCED_REFRESH,
  FAST_REFRESH,
  REFRESH_WATCHDOG_INTERVAL_MS,
} from "back-end/src/queryRunners/QueryRunner";
import { MongoReadOptions } from "back-end/src/util/mongo.util";
import { ARMS, passDelay } from "back-end/test/queryRunners/refreshArms";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
} from "back-end/src/services/growthbook";
import {
  countRunningQueries,
  getQueriesByIds,
  getQueryStatusesByIds,
  markPendingQueriesAsFailed,
  setQueryExternalId,
  updateQuery,
  updateQueryIfPending,
  updateQueryIfRunning,
  touchQueuedQueriesHeartbeat,
} from "back-end/src/models/QueryModel";

jest.mock("back-end/src/models/QueryModel");
jest.mock("back-end/src/services/growthbook");

// The automocked heartbeat resolves nowhere by default, and the runner calls
// `.catch` on it inside a timer callback.
beforeEach(() => {
  jest.mocked(touchQueuedQueriesHeartbeat).mockResolvedValue(0);
  jest.mocked(getBackendFeatureValue).mockReset();
  jest
    .mocked(getTrustedOrgAttributes)
    .mockReturnValue({ organizationId: "hashed-org" });
});

function deferred<T = void>() {
  let resolve: (value: T) => void = () => {
    throw new Error("deferred was not initialized");
  };
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

class TestQueryRunner extends QueryRunner<
  InterfaceWithQueries,
  object,
  { success: boolean }
> {
  checkPermissions() {
    return true;
  }

  async startQueries() {
    return [];
  }

  async runAnalysis() {
    return { success: true };
  }

  async getLatestModel() {
    return this.model;
  }

  async updateModel(_params: unknown) {
    return this.model;
  }

  public setQueuedQueryTimer(queryId: string, timer: NodeJS.Timeout) {
    // @ts-expect-error Setting private prop for testing
    this.pendingTimers[queryId] = timer;
  }

  public executeQuerySpy = jest.fn();

  async executeQuery(
    query: QueryInterface,
    {
      run,
      process,
      onFailure,
      onSuccess,
    }: {
      run: unknown;
      process?: unknown;
      onFailure: unknown;
      onSuccess?: unknown;
    },
  ) {
    this.executeQuerySpy(query, { run, process, onFailure, onSuccess });
    // Don't actually execute for tests
    return Promise.resolve();
  }
}

const createMockQuery = (
  id: string,
  status: QueryStatus,
  dependencies: string[] = [],
): QueryInterface => ({
  id,
  organization: "test-org",
  datasource: "test-ds",
  language: "sql",
  query: "SELECT 1",
  status,
  dependencies,
  createdAt: new Date(),
  heartbeat: new Date(),
  queryType: "",
  // Succeeded docs need a stored result for assertQueryMapComplete
  result: [],
});

const createMockIntegration = (): SourceIntegrationInterface => {
  return {
    datasource: {
      id: "test-ds",
      type: "postgres",
      settings: {
        maxConcurrentQueries: "5",
      },
    },
    context: {
      org: { id: "test-org" },
    },
  } as unknown as SourceIntegrationInterface;
};

const createMockContext = (): ReqContext => {
  return {
    org: { id: "test-org" },
    permissions: {
      canRunExperimentQueries: () => true,
      throwPermissionError: () => {
        throw new Error("Permission denied");
      },
    },
  } as unknown as ReqContext;
};

const makeFailedQueryMap = (
  ...entries: [string, { id: string; error?: string }][]
): QueryMap => {
  const map: QueryMap = new Map();
  for (const [name, { id, error }] of entries) {
    map.set(name, {
      ...createMockQuery(id, "failed"),
      ...(error ? { error } : {}),
    });
  }
  return map;
};

describe("getQueryFailureCause", () => {
  it("recognizes user cancellation observed by another runner", () => {
    expect(
      getQueryFailureCause(
        makeFailedQueryMap(
          ["root", { id: "q1", error: "Query cancelled by user" }],
          ["dependent", { id: "q2", error: "Dependencies failed: q1" }],
        ),
      ),
    ).toBe("cancelled");
  });
  it("recognizes a cancellation that names who cancelled", () => {
    expect(
      getQueryFailureCause(
        makeFailedQueryMap([
          "root",
          { id: "q1", error: "Query cancelled by user (user@example.com)" },
        ]),
      ),
    ).toBe("cancelled");
  });
  it("does not classify a warehouse error containing cancellation text as a user cancellation", () => {
    expect(
      getQueryFailureCause(
        makeFailedQueryMap([
          "root",
          { id: "q1", error: "Syntax error near 'Query cancelled by user'" },
        ]),
      ),
    ).toBe("query");
  });
});

describe("getQueryFailureError", () => {
  it("prefers a root-cause error over a dependency cascade", () => {
    const error = getQueryFailureError(
      makeFailedQueryMap(
        ["insert", { id: "q1", error: "Syntax error: bad SQL" }],
        ["coverage", { id: "q2", error: "Dependencies failed: q1" }],
      ),
    );
    expect(error).toBe("Syntax error: bad SQL");
  });

  it("falls back to the first failed query when all errors are cascades", () => {
    const error = getQueryFailureError(
      makeFailedQueryMap(
        ["b", { id: "q2", error: "Dependencies failed: q1" }],
        ["a", { id: "q1", error: "Dependencies failed: q0" }],
      ),
    );
    expect(error).toBe("Dependencies failed: q1");
  });

  it("returns the generic message when no failed query has an error", () => {
    const error = getQueryFailureError(makeFailedQueryMap(["a", { id: "q1" }]));
    expect(error).toBe("Failed to run a majority of the database queries");
  });
});

describe("QueryRunner", () => {
  describe("startReadyQueries", () => {
    let mockContext: ReqContext;
    let mockIntegration: SourceIntegrationInterface;

    beforeEach(() => {
      mockContext = createMockContext();
      mockIntegration = createMockIntegration();
    });

    afterEach(() => {
      jest.clearAllMocks();
    });

    it("should process all queued queries even when some have existing timers", async () => {
      const queryA = createMockQuery("qry_A", "queued", []);
      const queryB = createMockQuery("qry_B", "queued", []);
      const queryC = createMockQuery("qry_C", "queued", []);

      const model: InterfaceWithQueries = {
        id: "test-model",
        organization: "test-org",
        queries: [
          { name: "A", query: "qry_A", status: "queued" },
          { name: "B", query: "qry_B", status: "queued" },
          { name: "C", query: "qry_C", status: "queued" },
        ],
        runStarted: new Date(),
      };

      const runner = new TestQueryRunner(mockContext, model, mockIntegration);

      const timerA = setTimeout(() => {}, 10000);
      runner.setQueuedQueryTimer("qry_A", timerA);

      const mockRun = jest.fn().mockResolvedValue({ rows: [], statistics: {} });
      const mockProcess = jest.fn((rows) => rows);
      const mockFailure = jest.fn();

      runner.runCallbacks["qry_A"] = {
        run: mockRun,
        process: mockProcess,
        onFailure: mockFailure,
      };
      runner.runCallbacks["qry_B"] = {
        run: mockRun,
        process: mockProcess,
        onFailure: mockFailure,
      };
      runner.runCallbacks["qry_C"] = {
        run: mockRun,
        process: mockProcess,
        onFailure: mockFailure,
      };

      const queryMap: QueryMap = new Map([
        ["A", queryA],
        ["B", queryB],
        ["C", queryC],
      ]);

      await runner.startReadyQueries(queryMap);

      // Query A should NOT execute (has timer)
      expect(runner.executeQuerySpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ id: "qry_A" }),
        expect.objectContaining({
          run: expect.any(Function),
          process: expect.any(Function),
          onFailure: expect.any(Function),
        }),
      );

      // Query B SHOULD execute (no timer, no dependencies)
      expect(runner.executeQuerySpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: "qry_B" }),
        expect.objectContaining({
          run: expect.any(Function),
          process: expect.any(Function),
          onFailure: expect.any(Function),
        }),
      );

      // Query C SHOULD execute (no timer, no dependencies)
      expect(runner.executeQuerySpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: "qry_C" }),
        expect.objectContaining({
          run: expect.any(Function),
          process: expect.any(Function),
          onFailure: expect.any(Function),
        }),
      );

      // Clean up timer
      clearTimeout(timerA);
    });

    it("processes ready non-runAtEnd queries even when a runAtEnd query is iterated first", async () => {
      const queryEnd = createMockQuery("qry_end", "queued", []);
      queryEnd.runAtEnd = true;
      const queryB = createMockQuery("qry_B", "queued", []);

      const model: InterfaceWithQueries = {
        id: "test-model",
        organization: "test-org",
        queries: [
          { name: "end", query: "qry_end", status: "queued" },
          { name: "B", query: "qry_B", status: "queued" },
        ],
        runStarted: new Date(),
      };

      const runner = new TestQueryRunner(mockContext, model, mockIntegration);

      const cb = {
        run: jest.fn().mockResolvedValue({ rows: [], statistics: {} }),
        process: jest.fn((rows) => rows),
        onFailure: jest.fn(),
      };
      runner.runCallbacks["qry_end"] = cb;
      runner.runCallbacks["qry_B"] = cb;

      const queryMap: QueryMap = new Map([
        ["end", queryEnd],
        ["B", queryB],
      ]);

      await runner.startReadyQueries(queryMap);

      expect(runner.executeQuerySpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ id: "qry_end" }),
        expect.anything(),
      );
      expect(runner.executeQuerySpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: "qry_B" }),
        expect.anything(),
      );
    });

    it("should not execute queries with pending dependencies", async () => {
      const depPending = createMockQuery("qry_dep_pending", "running", []);
      const queryA = createMockQuery("qry_A", "queued", ["qry_dep_pending"]);

      const model: InterfaceWithQueries = {
        id: "test-model",
        organization: "test-org",
        queries: [
          { name: "dep_pending", query: "qry_dep_pending", status: "running" },
          { name: "A", query: "qry_A", status: "queued" },
        ],
        runStarted: new Date(),
      };

      const runner = new TestQueryRunner(mockContext, model, mockIntegration);

      runner.runCallbacks["qry_A"] = {
        run: jest.fn().mockResolvedValue({ rows: [], statistics: {} }),
        process: jest.fn((rows) => rows),
        onFailure: jest.fn(),
      };

      const queryMap: QueryMap = new Map([
        ["dep_pending", depPending],
        ["A", queryA],
      ]);

      await runner.startReadyQueries(queryMap);

      // Query A should NOT execute (dependency is still running)
      expect(runner.executeQuerySpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ id: "qry_A" }),
        expect.objectContaining({
          run: expect.any(Function),
          process: expect.any(Function),
          onFailure: expect.any(Function),
        }),
      );
    });

    it("should mark queries as failed when dependencies fail", async () => {
      const depFailed = createMockQuery("qry_dep_failed", "failed", []);
      const queryA = createMockQuery("qry_A", "queued", ["qry_dep_failed"]);

      const model: InterfaceWithQueries = {
        id: "test-model",
        organization: "test-org",
        queries: [
          { name: "dep_failed", query: "qry_dep_failed", status: "failed" },
          { name: "A", query: "qry_A", status: "queued" },
        ],
        runStarted: new Date(),
      };

      const runner = new TestQueryRunner(mockContext, model, mockIntegration);

      runner.runCallbacks["qry_A"] = {
        run: jest.fn().mockResolvedValue({ rows: [], statistics: {} }),
        process: jest.fn((rows) => rows),
        onFailure: jest.fn(),
      };

      const queryMap: QueryMap = new Map([
        ["dep_failed", depFailed],
        ["A", queryA],
      ]);

      await runner.startReadyQueries(queryMap);

      // Query A should be marked as failed
      expect(updateQuery).toHaveBeenCalledWith(
        mockContext,
        expect.objectContaining({ id: "qry_A" }),
        expect.objectContaining({
          status: "failed",
          error: expect.stringContaining("Dependencies failed"),
        }),
      );

      // Query A should NOT execute
      expect(runner.executeQuerySpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ id: "qry_A" }),
        expect.objectContaining({
          run: expect.any(Function),
          process: expect.any(Function),
          onFailure: expect.any(Function),
          onSuccess: expect.any(Function),
        }),
      );
    });

    it("should execute queries when all dependencies succeed", async () => {
      const depSucceeded = createMockQuery("qry_dep_ok", "succeeded", []);
      const queryA = createMockQuery("qry_A", "queued", ["qry_dep_ok"]);

      const model: InterfaceWithQueries = {
        id: "test-model",
        organization: "test-org",
        queries: [
          { name: "dep_ok", query: "qry_dep_ok", status: "succeeded" },
          { name: "A", query: "qry_A", status: "queued" },
        ],
        runStarted: new Date(),
      };

      const runner = new TestQueryRunner(mockContext, model, mockIntegration);

      runner.runCallbacks["qry_A"] = {
        run: jest.fn().mockResolvedValue({ rows: [], statistics: {} }),
        process: jest.fn((rows) => rows),
        onFailure: jest.fn(),
      };

      const queryMap: QueryMap = new Map([
        ["dep_ok", depSucceeded],
        ["A", queryA],
      ]);

      await runner.startReadyQueries(queryMap);

      // Query A SHOULD execute (dependency succeeded)
      expect(runner.executeQuerySpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: "qry_A" }),
        expect.objectContaining({
          run: expect.any(Function),
          process: expect.any(Function),
          onFailure: expect.any(Function),
        }),
      );
    });

    it("should handle multiple queries with mixed dependency states", async () => {
      const depOk = createMockQuery("qry_dep_ok", "succeeded", []);
      const depPending = createMockQuery("qry_dep_pending", "running", []);
      const depFailed = createMockQuery("qry_dep_failed", "failed", []);

      const queryA = createMockQuery("qry_A", "queued", ["qry_dep_ok"]);
      const queryB = createMockQuery("qry_B", "queued", ["qry_dep_pending"]);
      const queryC = createMockQuery("qry_C", "queued", ["qry_dep_failed"]);
      const queryD = createMockQuery("qry_D", "queued", []); // No dependencies

      const model: InterfaceWithQueries = {
        id: "test-model",
        organization: "test-org",
        queries: [
          { name: "dep_ok", query: "qry_dep_ok", status: "succeeded" },
          { name: "dep_pending", query: "qry_dep_pending", status: "running" },
          { name: "dep_failed", query: "qry_dep_failed", status: "failed" },
          { name: "A", query: "qry_A", status: "queued" },
          { name: "B", query: "qry_B", status: "queued" },
          { name: "C", query: "qry_C", status: "queued" },
          { name: "D", query: "qry_D", status: "queued" },
        ],
        runStarted: new Date(),
      };

      const runner = new TestQueryRunner(mockContext, model, mockIntegration);

      const mockRun = jest.fn().mockResolvedValue({ rows: [], statistics: {} });
      const mockProcess = jest.fn((rows) => rows);
      const mockFailure = jest.fn();

      runner.runCallbacks["qry_A"] = {
        run: mockRun,
        process: mockProcess,
        onFailure: mockFailure,
      };
      runner.runCallbacks["qry_B"] = {
        run: mockRun,
        process: mockProcess,
        onFailure: mockFailure,
      };
      runner.runCallbacks["qry_C"] = {
        run: mockRun,
        process: mockProcess,
        onFailure: mockFailure,
      };
      runner.runCallbacks["qry_D"] = {
        run: mockRun,
        process: mockProcess,
        onFailure: mockFailure,
      };

      const queryMap: QueryMap = new Map([
        ["dep_ok", depOk],
        ["dep_pending", depPending],
        ["dep_failed", depFailed],
        ["A", queryA],
        ["B", queryB],
        ["C", queryC],
        ["D", queryD],
      ]);

      await runner.startReadyQueries(queryMap);

      // Query A should execute (dependency succeeded)
      expect(runner.executeQuerySpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: "qry_A" }),
        expect.objectContaining({
          run: expect.any(Function),
          process: expect.any(Function),
          onFailure: expect.any(Function),
        }),
      );

      // Query B should NOT execute (dependency pending)
      expect(runner.executeQuerySpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ id: "qry_B" }),
        expect.objectContaining({
          run: expect.any(Function),
          process: expect.any(Function),
          onFailure: expect.any(Function),
        }),
      );

      // Query C should be marked failed (dependency failed)
      expect(updateQuery).toHaveBeenCalledWith(
        mockContext,
        expect.objectContaining({ id: "qry_C" }),
        expect.objectContaining({ status: "failed" }),
      );

      // Query D should execute (no dependencies)
      expect(runner.executeQuerySpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: "qry_D" }),
        expect.objectContaining({
          run: expect.any(Function),
          process: expect.any(Function),
          onFailure: expect.any(Function),
        }),
      );
    });
  });

  describe.each(ARMS)("startAnalysis on $arm", ({ flag, policy }) => {
    let mockContext: ReqContext;
    let mockIntegration: SourceIntegrationInterface;

    beforeEach(() => {
      jest.mocked(getBackendFeatureValue).mockReturnValue(flag);
      mockContext = createMockContext();
      mockIntegration = createMockIntegration();
      // getQueryMap() calls getQueriesByIds() to hydrate cached-query results.
      // The auto-mock returns undefined; make it return an empty array so the
      // cached path in startAnalysis() is exercisable without real DB access.
      (getQueriesByIds as jest.Mock).mockResolvedValue([]);
    });

    afterEach(() => {
      jest.clearAllMocks();
    });

    class RaceTestQueryRunner extends QueryRunner<
      InterfaceWithQueries,
      { pointers: Queries },
      { success: boolean }
    > {
      public persistedQueries: Queries = [];
      public updateModelSpy = jest.fn();
      public getLatestModelSpy = jest.fn();

      checkPermissions() {
        return true;
      }

      async startQueries(params: { pointers: Queries }) {
        return params.pointers;
      }

      async runAnalysis() {
        return { success: true };
      }

      // Simulates reading the model from the database: returns whatever has
      // been persisted via updateModel(), not the in-memory copy.
      async getLatestModel() {
        this.getLatestModelSpy(this.persistedQueries.length);
        return {
          ...this.model,
          queries: this.persistedQueries,
        };
      }

      async updateModel(params: {
        status: QueryStatus;
        queries: Queries;
      }): Promise<InterfaceWithQueries> {
        this.updateModelSpy(params);
        this.persistedQueries = params.queries;
        return { ...this.model, queries: params.queries };
      }
    }

    it("runs no refresh until the query DAG is persisted, then reads it", async () => {
      jest.useFakeTimers();
      try {
        const model: InterfaceWithQueries = {
          id: "test-model",
          organization: "test-org",
          queries: [],
          runStarted: new Date(),
        };
        const runner = new RaceTestQueryRunner(
          mockContext,
          model,
          mockIntegration,
        );

        await runner.onQueryFinish();
        await jest.advanceTimersByTimeAsync(REFRESH_WATCHDOG_INTERVAL_MS);
        expect(runner.getLatestModelSpy).not.toHaveBeenCalled();

        const pointers: Queries = [
          { name: "drop_old", query: "qry_drop", status: "running" },
          { name: "create", query: "qry_create", status: "queued" },
        ];

        await runner.startAnalysis({ pointers });

        expect(runner.updateModelSpy).toHaveBeenCalledWith(
          expect.objectContaining({ status: "running", queries: pointers }),
        );
        await jest.advanceTimersByTimeAsync(passDelay(policy));
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
        expect(runner.getLatestModelSpy).toHaveBeenCalledWith(pointers.length);
      } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    });

    it("runs no refresh when queries are already finished (cached)", async () => {
      jest.useFakeTimers();
      try {
        const model: InterfaceWithQueries = {
          id: "test-model",
          organization: "test-org",
          queries: [],
          runStarted: new Date(),
        };
        const runner = new RaceTestQueryRunner(
          mockContext,
          model,
          mockIntegration,
        );

        const pointers: Queries = [
          { name: "a", query: "qry_a", status: "succeeded" },
          { name: "b", query: "qry_b", status: "succeeded" },
        ];
        (getQueriesByIds as jest.Mock).mockResolvedValue([
          createMockQuery("qry_a", "succeeded"),
          createMockQuery("qry_b", "succeeded"),
        ]);

        await runner.startAnalysis({ pointers });

        // Analysis ran on the cached results, so nothing is left to refresh.
        expect(runner.status).toBe("finished");
        await jest.advanceTimersByTimeAsync(REFRESH_WATCHDOG_INTERVAL_MS);
        expect(runner.getLatestModelSpy).not.toHaveBeenCalled();
      } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    });

    class FailingAnalysisQueryRunner extends RaceTestQueryRunner {
      async runAnalysis(): Promise<{ success: boolean }> {
        throw new Error("stats engine blew up");
      }

      async onQueryFinish() {}
    }

    it("identifies a run with no generated queries", async () => {
      const runner = new RaceTestQueryRunner(
        mockContext,
        {
          id: "test-model",
          organization: "test-org",
          queries: [],
          runStarted: null,
        },
        mockIntegration,
      );
      await runner.startAnalysis({ pointers: [] });
      expect(runner.updateModelSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "failed",
          failureCause: "no-queries",
        }),
      );
    });

    it("marks explicit cancellation separately from failure", async () => {
      const runner = new RaceTestQueryRunner(
        mockContext,
        {
          id: "test-model",
          organization: "test-org",
          queries: [{ name: "a", query: "qry_a", status: "running" }],
          runStarted: null,
        },
        mockIntegration,
      );
      await runner.cancelQueries();
      expect(runner.updateModelSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "failed",
          failureCause: "cancelled",
        }),
      );
    });

    it("persists a failed status when analysis throws on cached results", async () => {
      const model: InterfaceWithQueries = {
        id: "test-model",
        organization: "test-org",
        queries: [],
        runStarted: new Date(),
      };
      const runner = new FailingAnalysisQueryRunner(
        mockContext,
        model,
        mockIntegration,
      );

      const pointers: Queries = [
        { name: "a", query: "qry_a", status: "succeeded" },
        { name: "b", query: "qry_b", status: "succeeded" },
      ];
      (getQueriesByIds as jest.Mock).mockResolvedValue([
        createMockQuery("qry_a", "succeeded"),
        createMockQuery("qry_b", "succeeded"),
      ]);

      await runner.startAnalysis({ pointers });

      expect(runner.updateModelSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "failed",
          error: expect.stringContaining("stats engine blew up"),
          failureCause: "analysis",
        }),
      );
      expect(runner.status).toBe("finished");
      await expect(runner.waitForResults()).rejects.toThrow(
        "stats engine blew up",
      );
    });

    it("persists a failed status when analysis throws after queries finish", async () => {
      const pointers: Queries = [
        { name: "a", query: "qry_a", status: "running" },
      ];
      const model: InterfaceWithQueries = {
        id: "test-model",
        organization: "test-org",
        queries: [],
        runStarted: new Date(),
      };
      const runner = new FailingAnalysisQueryRunner(
        mockContext,
        model,
        mockIntegration,
      );

      await runner.startAnalysis({ pointers });
      expect(runner.status).toBe("running");
      runner.updateModelSpy.mockClear();

      const succeededQuery = createMockQuery("qry_a", "succeeded");
      (getQueriesByIds as jest.Mock).mockResolvedValue([succeededQuery]);

      await runner.refreshQueryStatuses();

      expect(runner.updateModelSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "failed",
          error: expect.stringContaining("stats engine blew up"),
          failureCause: "analysis",
        }),
      );
      expect(runner.status).toBe("finished");
      await expect(runner.waitForResults()).rejects.toThrow(
        "stats engine blew up",
      );
    });

    it("preserves cancellation when analysis of partial results also fails", async () => {
      const runner = new FailingAnalysisQueryRunner(
        mockContext,
        {
          id: "test-model",
          organization: "test-org",
          queries: [],
          runStarted: null,
        },
        mockIntegration,
      );
      await runner.startAnalysis({
        pointers: [
          { name: "a", query: "qry_a", status: "running" },
          { name: "b", query: "qry_b", status: "running" },
          { name: "c", query: "qry_c", status: "running" },
        ],
      });
      jest.mocked(getQueriesByIds).mockResolvedValue([
        createMockQuery("qry_a", "succeeded"),
        createMockQuery("qry_b", "succeeded"),
        {
          ...createMockQuery("qry_c", "failed"),
          error: "Query cancelled by user",
        },
      ]);
      await runner.refreshQueryStatuses();
      expect(runner.updateModelSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          status: "failed",
          failureCause: "cancelled",
        }),
      );
    });

    class CascadeFailureQueryRunner extends RaceTestQueryRunner {
      async onQueryFinish() {}
    }

    it.each([true, false])(
      "cancels the warehouse job when cancellation precedes external ID persistence: %s",
      async (cancelBeforeExternalId) => {
        jest.useFakeTimers();
        const query = createMockQuery("qry_late_id", "running");
        let storedQuery = { ...query };
        const model: InterfaceWithQueries = {
          id: "test-model",
          organization: "test-org",
          queries: [{ name: "a", query: query.id, status: "running" }],
          runStarted: new Date(),
        };
        const runner = new CascadeFailureQueryRunner(
          mockContext,
          model,
          mockIntegration,
        );
        const cancellingRunner = new CascadeFailureQueryRunner(
          mockContext,
          model,
          mockIntegration,
        );
        const cancelQuery = jest.fn().mockResolvedValue(undefined);
        mockIntegration.cancelQuery = cancelQuery;
        jest.mocked(updateQueryIfPending).mockResolvedValue(true);
        jest
          .mocked(setQueryExternalId)
          .mockImplementation(async (context, doc, externalId, metadata) => {
            expect(context).toBe(mockContext);
            expect(doc.id).toBe(query.id);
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
            expect(sql).toBe(query.query);
            expect(setExternalId).toEqual(expect.any(Function));
            return new Promise<{ rows: [] }>(() => {});
          },
        );

        try {
          await runner.executeQuery(query, { run, onFailure: jest.fn() });
          const setExternalId = run.mock.calls[0][1];
          const metadata = { location: "europe-west2" };
          if (cancelBeforeExternalId) {
            await cancellingRunner.cancelQueries();
            expect(cancelQuery).not.toHaveBeenCalled();
            await setExternalId("job_late_id", metadata);
          } else {
            await setExternalId("job_late_id", metadata);
            expect(cancelQuery).not.toHaveBeenCalled();
            await cancellingRunner.cancelQueries();
          }
          expect(cancelQuery).toHaveBeenCalledTimes(1);
          expect(cancelQuery).toHaveBeenCalledWith("job_late_id", metadata);
          expect(storedQuery).toMatchObject({
            status: "failed",
            externalId: "job_late_id",
            externalIdMetadata: metadata,
          });
        } finally {
          jest.clearAllTimers();
          jest.useRealTimers();
          jest.mocked(setQueryExternalId).mockReset();
          jest.mocked(markPendingQueriesAsFailed).mockReset();
          jest.mocked(getQueryStatusesByIds).mockReset();
        }
      },
    );

    it("collects results while the query remains running", async () => {
      jest.useFakeTimers();
      const query = createMockQuery("qry_status_lookup", "running");
      const runner = new CascadeFailureQueryRunner(
        mockContext,
        {
          id: "test-model",
          organization: "test-org",
          queries: [{ name: "a", query: query.id, status: "running" }],
          runStarted: new Date(),
        },
        mockIntegration,
      );
      const onSuccess = jest.fn();
      const onFailure = jest.fn();
      mockIntegration.cancelQuery = jest.fn().mockResolvedValue(undefined);
      jest.mocked(updateQueryIfPending).mockResolvedValue(true);
      jest.mocked(updateQuery).mockResolvedValue(query);
      jest.mocked(setQueryExternalId).mockResolvedValue("running");

      try {
        await runner.executeQuery(query, {
          run: async (sql, setExternalId) => {
            expect(sql).toBe(query.query);
            await setExternalId("job_status_lookup", { location: "EU" });
            return { rows: [] };
          },
          onSuccess,
          onFailure,
        });
        await jest.advanceTimersByTimeAsync(0);

        expect(onSuccess).toHaveBeenCalledWith([]);
        expect(onFailure).not.toHaveBeenCalled();
        expect(mockIntegration.cancelQuery).not.toHaveBeenCalled();
      } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
        jest.mocked(updateQuery).mockReset();
        jest.mocked(setQueryExternalId).mockReset();
      }
    });

    // Reproduces the swallowed-error bug in the aggregated fact table pipeline.
    // A multi-query DAG (insert + a dependent coverage query) fails when the
    // insert hits invalid SQL. The first refresh flips the runner to failed; a
    // later refresh observes the dependent query cascading to failed while the
    // runner is ALREADY failed. The error must be reported on every failed
    // refresh — and must be the real query error — otherwise a model that
    // persists `error ?? null` writes null over the recorded failure.
    it("reports the real failing query error on every failed refresh, even a cascade", async () => {
      const model: InterfaceWithQueries = {
        id: "test-model",
        organization: "test-org",
        queries: [],
        runStarted: new Date(),
      };
      const runner = new CascadeFailureQueryRunner(
        mockContext,
        model,
        mockIntegration,
      );

      await runner.startAnalysis({
        pointers: [
          { name: "insert", query: "qry_insert", status: "running" },
          { name: "coverage", query: "qry_coverage", status: "queued" },
        ],
      });
      expect(runner.status).toBe("running");
      runner.updateModelSpy.mockClear();

      const insertFailed: QueryInterface = {
        ...createMockQuery("qry_insert", "failed"),
        error: "Syntax error: unexpected keyword INSERT",
      };

      (getQueriesByIds as jest.Mock).mockResolvedValue([
        insertFailed,
        createMockQuery("qry_coverage", "queued", ["qry_insert"]),
      ]);
      await runner.refreshQueryStatuses();

      (getQueriesByIds as jest.Mock).mockResolvedValue([
        insertFailed,
        {
          ...createMockQuery("qry_coverage", "failed", ["qry_insert"]),
          error: "Dependencies failed: qry_insert",
        },
      ]);
      await runner.refreshQueryStatuses();

      const failedCalls = runner.updateModelSpy.mock.calls
        .map((c) => c[0])
        .filter((p) => p.status === "failed");
      expect(failedCalls.length).toBeGreaterThanOrEqual(2);
      for (const call of failedCalls) {
        expect(call.error).toContain("unexpected keyword INSERT");
      }
    });
  });

  describe.each(ARMS)("onHeartbeat lifecycle on $arm", ({ flag }) => {
    let mockContext: ReqContext;
    let mockIntegration: SourceIntegrationInterface;

    beforeEach(() => {
      jest.mocked(getBackendFeatureValue).mockReturnValue(flag);
      mockContext = createMockContext();
      mockIntegration = createMockIntegration();
      (getQueriesByIds as jest.Mock).mockResolvedValue([]);
    });

    afterEach(() => {
      jest.clearAllMocks();
    });

    // Drives the runner into the "running" state with a DAG that still has
    // queued/running queries, but never actually executes any query (no
    // executeQuery, no per-query timers). Refresh passes find no query docs,
    // so they change nothing and the heartbeat interval is the only timer
    // with an effect. This isolates the guarantee in question: the lock
    // heartbeat must keep firing for the whole time the runner is "running" —
    // including the gaps between sequentially-dependent queries when no single
    // query is executing.
    class HeartbeatTestQueryRunner extends QueryRunner<
      InterfaceWithQueries,
      { pointers: Queries },
      { success: boolean }
    > {
      public onHeartbeatSpy = jest.fn();

      checkPermissions() {
        return true;
      }

      async startQueries(params: { pointers: Queries }) {
        return params.pointers;
      }

      async runAnalysis() {
        return { success: true };
      }

      async getLatestModel() {
        return this.model;
      }

      async updateModel(params: {
        status: QueryStatus;
        queries: Queries;
      }): Promise<InterfaceWithQueries> {
        return { ...this.model, queries: params.queries };
      }

      protected override onHeartbeat(): void {
        this.onHeartbeatSpy();
      }
    }

    const runningPointers: Queries = [
      { name: "drop_old", query: "qry_drop", status: "running" },
      { name: "create", query: "qry_create", status: "queued" },
    ];

    it("fires onHeartbeat every ~30s while running even when no query is executing", async () => {
      jest.useFakeTimers();
      try {
        const runner = new HeartbeatTestQueryRunner(
          mockContext,
          {
            id: "test-model",
            organization: "test-org",
            queries: [],
            runStarted: new Date(),
          },
          mockIntegration,
        );

        await runner.startAnalysis({ pointers: runningPointers });

        expect(runner.status).toBe("running");
        // Not yet — interval hasn't elapsed.
        expect(runner.onHeartbeatSpy).toHaveBeenCalledTimes(0);

        jest.advanceTimersByTime(30000);
        expect(runner.onHeartbeatSpy).toHaveBeenCalledTimes(1);

        // Spans the inter-query gap: still firing with zero query activity.
        jest.advanceTimersByTime(60000);
        expect(runner.onHeartbeatSpy).toHaveBeenCalledTimes(3);
      } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    });

    it("stops firing onHeartbeat once the runner finishes", async () => {
      jest.useFakeTimers();
      try {
        const runner = new HeartbeatTestQueryRunner(
          mockContext,
          {
            id: "test-model",
            organization: "test-org",
            queries: [],
            runStarted: new Date(),
          },
          mockIntegration,
        );

        await runner.startAnalysis({ pointers: runningPointers });
        jest.advanceTimersByTime(30000);
        expect(runner.onHeartbeatSpy).toHaveBeenCalledTimes(1);

        await runner.cancelQueries();
        expect(runner.status).toBe("finished");

        // Interval must be cleared — no further beats no matter how long we wait.
        jest.advanceTimersByTime(120000);
        expect(runner.onHeartbeatSpy).toHaveBeenCalledTimes(1);
      } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    });

    it("heartbeats its queued query docs on every beat, and stops when finished", async () => {
      jest.useFakeTimers();
      try {
        const runner = new HeartbeatTestQueryRunner(
          mockContext,
          {
            id: "test-model",
            organization: "test-org",
            queries: [],
            runStarted: new Date(),
          },
          mockIntegration,
        );

        await runner.startAnalysis({ pointers: runningPointers });

        jest.advanceTimersByTime(30000);
        expect(touchQueuedQueriesHeartbeat).toHaveBeenCalledTimes(1);
        expect(touchQueuedQueriesHeartbeat).toHaveBeenCalledWith(mockContext, [
          "qry_drop",
          "qry_create",
        ]);

        await runner.cancelQueries();
        jest.advanceTimersByTime(120000);
        expect(touchQueuedQueriesHeartbeat).toHaveBeenCalledTimes(1);
      } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    });

    it("never starts the heartbeat when the runner finishes immediately (cached)", async () => {
      jest.useFakeTimers();
      try {
        const runner = new HeartbeatTestQueryRunner(
          mockContext,
          {
            id: "test-model",
            organization: "test-org",
            queries: [],
            runStarted: new Date(),
          },
          mockIntegration,
        );

        (getQueriesByIds as jest.Mock).mockResolvedValue([
          createMockQuery("qry_a", "succeeded"),
          createMockQuery("qry_b", "succeeded"),
        ]);
        await runner.startAnalysis({
          pointers: [
            { name: "a", query: "qry_a", status: "succeeded" },
            { name: "b", query: "qry_b", status: "succeeded" },
          ],
        });

        expect(runner.status).toBe("finished");
        jest.advanceTimersByTime(120000);
        expect(runner.onHeartbeatSpy).toHaveBeenCalledTimes(0);
      } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    });
  });

  describe("stall recovery", () => {
    let mockContext: ReqContext;
    let mockIntegration: SourceIntegrationInterface;

    beforeEach(() => {
      mockContext = createMockContext();
      mockIntegration = createMockIntegration();
      (getQueriesByIds as jest.Mock).mockResolvedValue([]);
    });

    afterEach(() => {
      jest.clearAllMocks();
    });

    class StallTestQueryRunner extends QueryRunner<
      InterfaceWithQueries,
      { pointers: Queries },
      { success: boolean }
    > {
      public runAnalysisSpy = jest.fn();
      public updateModelSpy = jest.fn();
      public getLatestModelSpy = jest.fn<
        Promise<InterfaceWithQueries>,
        [MongoReadOptions?]
      >(() => Promise.resolve(this.model));

      checkPermissions() {
        return true;
      }

      async startQueries(params: { pointers: Queries }) {
        return params.pointers;
      }

      async runAnalysis(queryMap: QueryMap) {
        this.runAnalysisSpy(queryMap);
        return { success: true };
      }

      async getLatestModel(options?: MongoReadOptions) {
        return this.getLatestModelSpy(options);
      }

      async updateModel(params: {
        status: QueryStatus;
        queries: Queries;
      }): Promise<InterfaceWithQueries> {
        this.updateModelSpy(params);
        return { ...this.model, queries: params.queries };
      }
    }

    const makeModel = (queries: Queries): InterfaceWithQueries => ({
      id: "test-model",
      organization: "test-org",
      queries,
      runStarted: new Date(),
    });

    // Stands in for the query collection: tests flip a status, then report
    // the finish, the way executeQuery writes before calling onQueryFinish.
    type QueryDb = Record<string, QueryStatus>;
    const runningPointers = (db: QueryDb): Queries =>
      Object.keys(db).map((name) => ({
        name,
        query: `qry_${name}`,
        status: "running",
      }));

    const makeRunner = (
      db: QueryDb,
      Runner: typeof StallTestQueryRunner = StallTestQueryRunner,
    ) => {
      const runner = new Runner(mockContext, makeModel([]), mockIntegration);
      runner.getLatestModelSpy.mockImplementation(() =>
        Promise.resolve(makeModel(runningPointers(db))),
      );
      jest
        .mocked(getQueriesByIds)
        .mockImplementation(async () =>
          Object.entries(db).map(([name, status]) =>
            createMockQuery(`qry_${name}`, status),
          ),
        );
      return runner;
    };

    const startRunner = async (db: QueryDb) => {
      const runner = makeRunner(db);
      await runner.startAnalysis({ pointers: runningPointers(db) });
      return runner;
    };

    const useFakeTimersForTest = () => {
      beforeEach(() => {
        jest.useFakeTimers();
      });

      afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
      });
    };

    describe.each(ARMS)("on $arm", ({ flag, policy }) => {
      beforeEach(() => {
        jest.mocked(getBackendFeatureValue).mockReturnValue(flag);
      });

      it("finalizes from persisted results when the persisted pointers are already terminal", async () => {
        // All-terminal pointers with hasChanges=false must still finalize.
        const runner = new StallTestQueryRunner(
          mockContext,
          makeModel([
            { name: "a", query: "qry_a", status: "succeeded" },
            { name: "b", query: "qry_b", status: "succeeded" },
          ]),
          mockIntegration,
        );
        runner.status = "running";
        (getQueriesByIds as jest.Mock).mockResolvedValue([
          createMockQuery("qry_a", "succeeded"),
          createMockQuery("qry_b", "succeeded"),
        ]);

        await runner.refreshQueryStatuses();

        expect(runner.runAnalysisSpy).toHaveBeenCalledTimes(1);
        expect(runner.updateModelSpy).toHaveBeenCalledWith(
          expect.objectContaining({ status: "succeeded" }),
        );
        expect(runner.status).toBe("finished");
      });

      it("finalizeFromPersistedResults flips stale running pointers and resolves true", async () => {
        // A stalled snapshot's persisted pointers still read "running" because the
        // process died before finalizing. Recovery must flip them so the UI
        // (getQueryStatus reads the pointers) stops showing it as in-flight.
        const runner = new StallTestQueryRunner(
          mockContext,
          makeModel([
            { name: "a", query: "qry_a", status: "running" },
            { name: "b", query: "qry_b", status: "running" },
          ]),
          mockIntegration,
        );
        (getQueriesByIds as jest.Mock).mockResolvedValue([
          createMockQuery("qry_a", "succeeded"),
          createMockQuery("qry_b", "succeeded"),
        ]);

        await expect(runner.finalizeFromPersistedResults()).resolves.toBe(true);

        expect(runner.runAnalysisSpy).toHaveBeenCalledTimes(1);
        expect(runner.updateModelSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            status: "succeeded",
            queries: [
              expect.objectContaining({ query: "qry_a", status: "succeeded" }),
              expect.objectContaining({ query: "qry_b", status: "succeeded" }),
            ],
          }),
        );
        expect(runner.status).toBe("finished");
      });

      it("finalizeFromPersistedResults resolves false and persists the analysis failure", async () => {
        const runner = new StallTestQueryRunner(
          mockContext,
          makeModel([
            { name: "a", query: "qry_a", status: "running" },
            { name: "b", query: "qry_b", status: "running" },
          ]),
          mockIntegration,
        );
        runner.runAnalysis = async () => {
          throw new Error("boom");
        };
        (getQueriesByIds as jest.Mock).mockResolvedValue([
          createMockQuery("qry_a", "succeeded"),
          createMockQuery("qry_b", "succeeded"),
        ]);

        await expect(runner.finalizeFromPersistedResults()).resolves.toBe(
          false,
        );

        expect(runner.updateModelSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            status: "failed",
            error: expect.stringContaining("Error running analysis"),
          }),
        );
      });

      it("does not finalize from a fresh (pending) runner instance", async () => {
        // Pending runners (status-polling endpoints) keep the no-change fast path.
        const runner = new StallTestQueryRunner(
          mockContext,
          makeModel([
            { name: "a", query: "qry_a", status: "succeeded" },
            { name: "b", query: "qry_b", status: "succeeded" },
          ]),
          mockIntegration,
        );
        expect(runner.status).toBe("pending");
        (getQueriesByIds as jest.Mock).mockResolvedValue([
          createMockQuery("qry_a", "succeeded"),
          createMockQuery("qry_b", "succeeded"),
        ]);

        await runner.refreshQueryStatuses();

        expect(runner.runAnalysisSpy).not.toHaveBeenCalled();
        expect(runner.updateModelSpy).not.toHaveBeenCalled();
      });

      it("refuses to run the analysis when query docs are missing from the read", async () => {
        // Pointers all succeeded, but the doc read is incomplete.
        const runner = new StallTestQueryRunner(
          mockContext,
          makeModel([
            { name: "a", query: "qry_a", status: "succeeded" },
            { name: "b", query: "qry_b", status: "succeeded" },
          ]),
          mockIntegration,
        );
        runner.status = "running";
        (getQueriesByIds as jest.Mock).mockResolvedValue([
          createMockQuery("qry_a", "succeeded"),
        ]);

        await expect(runner.refreshQueryStatuses()).rejects.toThrow(
          "incomplete query results",
        );
        expect(runner.runAnalysisSpy).not.toHaveBeenCalled();
        expect(runner.updateModelSpy).not.toHaveBeenCalled();
      });

      it("restores cached query statuses after an incomplete refresh reloads stale pointers", async () => {
        jest.useFakeTimers();
        try {
          const persistedQueries: Queries = [
            { name: "a", query: "qry_a", status: "running" },
            { name: "b", query: "qry_b", status: "running" },
            { name: "c", query: "qry_c", status: "succeeded" },
          ];
          const runner = new StallTestQueryRunner(
            mockContext,
            makeModel([]),
            mockIntegration,
          );
          await runner.startAnalysis({
            pointers: persistedQueries.map((pointer) => ({ ...pointer })),
          });
          runner.updateModelSpy.mockClear();
          runner.getLatestModelSpy.mockImplementation(() =>
            Promise.resolve(
              makeModel(persistedQueries.map((pointer) => ({ ...pointer }))),
            ),
          );

          const getQueriesByIdsMock = jest.mocked(getQueriesByIds);
          getQueriesByIdsMock
            .mockResolvedValueOnce([
              createMockQuery("qry_a", "succeeded"),
              createMockQuery("qry_b", "succeeded"),
            ])
            .mockResolvedValueOnce([createMockQuery("qry_c", "succeeded")]);

          await jest.advanceTimersByTimeAsync(passDelay(policy));

          expect(runner.status).toBe("running");
          expect(runner.runAnalysisSpy).not.toHaveBeenCalled();
          expect(runner.updateModelSpy).not.toHaveBeenCalled();

          // The watchdog tick retries the failed pass. Fake timers delay a
          // zero-delay timer armed inside a tick by 1 ms.
          await jest.advanceTimersByTimeAsync(
            REFRESH_WATCHDOG_INTERVAL_MS + passDelay(policy) + 1,
          );

          expect(getQueriesByIdsMock).toHaveBeenNthCalledWith(
            2,
            mockContext,
            ["qry_c"],
            true,
            policy.readOptions,
          );
          expect(runner.runAnalysisSpy).toHaveBeenCalledTimes(1);
          expect(runner.updateModelSpy).toHaveBeenCalledWith(
            expect.objectContaining({
              status: "succeeded",
              queries: expect.arrayContaining([
                expect.objectContaining({ name: "a", status: "succeeded" }),
                expect.objectContaining({ name: "b", status: "succeeded" }),
                expect.objectContaining({ name: "c", status: "succeeded" }),
              ]),
            }),
          );
          expect(runner.status).toBe("finished");
        } finally {
          jest.clearAllTimers();
          jest.useRealTimers();
        }
      });

      it("retries a dropped refresh via the watchdog and finalizes", async () => {
        jest.useFakeTimers();
        try {
          const runner = new StallTestQueryRunner(
            mockContext,
            makeModel([]),
            mockIntegration,
          );
          // startAnalysis so the refresh watchdog is started.
          await runner.startAnalysis({
            pointers: [{ name: "a", query: "qry_a", status: "running" }],
          });
          expect(runner.status).toBe("running");

          // First model re-fetch throws; later ones succeed.
          let failures = 1;
          runner.getLatestModelSpy.mockImplementation(() => {
            if (failures > 0) {
              failures--;
              return Promise.reject(new Error("transient mongo error"));
            }
            return Promise.resolve(runner.model);
          });
          (getQueriesByIds as jest.Mock).mockResolvedValue([
            createMockQuery("qry_a", "succeeded"),
          ]);

          // The first refresh's re-fetch fails (bounded retry)
          await jest.advanceTimersByTimeAsync(passDelay(policy));
          expect(runner.runAnalysisSpy).not.toHaveBeenCalled();
          expect(runner.status).toBe("running");

          // Watchdog re-arms and finalizes
          await jest.advanceTimersByTimeAsync(302000);
          expect(runner.runAnalysisSpy).toHaveBeenCalledTimes(1);
          expect(runner.status).toBe("finished");
        } finally {
          jest.clearAllTimers();
          jest.useRealTimers();
        }
      });

      it("stands down (without an error) when the model is missing", async () => {
        // Cancel deletes the snapshot; stand down so waitForResults resolves
        // (rejecting would disable scheduled auto-updates).
        jest.useFakeTimers();
        try {
          const runner = new StallTestQueryRunner(
            mockContext,
            makeModel([]),
            mockIntegration,
          );
          await runner.startAnalysis({
            pointers: [{ name: "a", query: "qry_a", status: "running" }],
          });
          expect(runner.status).toBe("running");
          runner.updateModelSpy.mockClear();
          runner.getLatestModelSpy.mockImplementation(() =>
            Promise.reject(new Error("Could not load snapshot model: snp_1")),
          );

          // 5 failures (first pass + 4 watchdog) plus one tick proving stand-down.
          for (let i = 0; i < 5; i++) {
            await jest.advanceTimersByTimeAsync(302000);
          }

          expect(runner.status).toBe("finished");
          expect(runner.error).toBe("");
          expect(runner.runAnalysisSpy).not.toHaveBeenCalled();
          expect(runner.updateModelSpy).not.toHaveBeenCalled();
          expect(jest.getTimerCount()).toBe(0);
          await expect(runner.waitForResults()).resolves.toBeUndefined();
        } finally {
          jest.clearAllTimers();
          jest.useRealTimers();
        }
      });

      it("fails loudly after repeated transient model re-fetch failures", async () => {
        // Transient failures must shut down via updateModel so locks release.
        jest.useFakeTimers();
        try {
          const runner = new StallTestQueryRunner(
            mockContext,
            makeModel([]),
            mockIntegration,
          );
          await runner.startAnalysis({
            pointers: [{ name: "a", query: "qry_a", status: "running" }],
          });
          expect(runner.status).toBe("running");
          runner.updateModelSpy.mockClear();
          runner.getLatestModelSpy.mockImplementation(() =>
            Promise.reject(new Error("transient mongo error")),
          );

          for (let i = 0; i < 5; i++) {
            await jest.advanceTimersByTimeAsync(302000);
          }

          expect(runner.status).toBe("finished");
          expect(runner.error).toContain("transient mongo error");
          expect(runner.runAnalysisSpy).not.toHaveBeenCalled();
          expect(runner.updateModelSpy).toHaveBeenCalledWith(
            expect.objectContaining({
              status: "failed",
              error: expect.stringContaining("transient mongo error"),
            }),
          );
          expect(jest.getTimerCount()).toBe(0);
        } finally {
          jest.clearAllTimers();
          jest.useRealTimers();
        }
      });

      it("routes the give-up error through the conditional-write hook", async () => {
        jest.useFakeTimers();
        try {
          class HookedRunner extends StallTestQueryRunner {
            public conditionalWriteSpy = jest.fn();
            protected override async writeErrorIfStillActive(
              error: string,
            ): Promise<void> {
              this.conditionalWriteSpy(error);
            }
          }
          const runner = new HookedRunner(
            mockContext,
            makeModel([]),
            mockIntegration,
          );
          await runner.startAnalysis({
            pointers: [{ name: "a", query: "qry_a", status: "running" }],
          });
          runner.updateModelSpy.mockClear();
          (getQueriesByIds as jest.Mock).mockRejectedValue(
            new Error("mongo down"),
          );

          for (let i = 0; i < 5; i++) {
            await jest.advanceTimersByTimeAsync(302000);
          }

          expect(runner.status).toBe("finished");
          expect(runner.error).toContain("mongo down");
          expect(runner.conditionalWriteSpy).toHaveBeenCalledTimes(1);
          expect(runner.conditionalWriteSpy).toHaveBeenCalledWith(
            expect.stringContaining("mongo down"),
          );
          // Give-up must not use the unconditional updateModel path
          expect(
            runner.updateModelSpy.mock.calls
              .map((c) => c[0])
              .filter((p) => p.status === "failed").length,
          ).toBe(0);
        } finally {
          jest.clearAllTimers();
          jest.useRealTimers();
        }
      });

      it("waits for terminal error persistence before reporting completion", async () => {
        jest.useFakeTimers();
        const write = deferred();
        try {
          class DeferredWriteRunner extends StallTestQueryRunner {
            public writeErrorSpy = jest.fn();

            protected override async writeErrorIfStillActive(
              error: string,
            ): Promise<void> {
              this.writeErrorSpy(error);
              await write.promise;
            }
          }

          const runner = new DeferredWriteRunner(
            mockContext,
            makeModel([]),
            mockIntegration,
          );
          await runner.startAnalysis({
            pointers: [{ name: "a", query: "qry_a", status: "running" }],
          });
          jest
            .mocked(getQueriesByIds)
            .mockRejectedValue(new Error("mongo down"));
          const completion = runner.waitForResults().then(
            () => "resolved",
            () => "rejected",
          );

          for (let i = 0; i < 5; i++) {
            await jest.advanceTimersByTimeAsync(302000);
          }

          expect(runner.writeErrorSpy).toHaveBeenCalledTimes(1);
          expect(runner.status).toBe("finishing");

          write.resolve();

          await expect(completion).resolves.toBe("rejected");
          expect(runner.status).toBe("finished");
        } finally {
          write.resolve();
          await Promise.resolve();
          jest.clearAllTimers();
          jest.useRealTimers();
        }
      });

      it("does not start a queued query after error shutdown begins", async () => {
        jest.useFakeTimers();
        const count = deferred<number>();
        const write = deferred();
        const randomSpy = jest.spyOn(Math, "random").mockReturnValue(0);
        try {
          class DeferredShutdownRunner extends StallTestQueryRunner {
            public writeErrorSpy = jest.fn();

            protected override async writeErrorIfStillActive(
              error: string,
            ): Promise<void> {
              this.writeErrorSpy(error);
              await write.promise;
            }
          }

          const query = createMockQuery("qry_late", "queued");
          const run = jest.fn().mockResolvedValue({ rows: [] });
          const runner = new DeferredShutdownRunner(
            mockContext,
            makeModel([]),
            mockIntegration,
          );
          await runner.startAnalysis({
            pointers: [{ name: "late", query: query.id, status: query.status }],
          });
          runner.runCallbacks[query.id] = { run, onFailure: jest.fn() };
          jest.mocked(countRunningQueries).mockReturnValue(count.promise);
          jest.mocked(updateQueryIfPending).mockResolvedValue(true);
          jest.mocked(updateQueryIfRunning).mockResolvedValue(true);
          jest
            .mocked(getQueriesByIds)
            .mockRejectedValue(new Error("mongo down"));

          runner.queueQueryExecution(query);
          await jest.advanceTimersByTimeAsync(250);
          for (let i = 0; i < 5; i++) {
            await jest.advanceTimersByTimeAsync(302000);
          }

          expect(runner.writeErrorSpy).toHaveBeenCalledTimes(1);
          expect(runner.status).toBe("finishing");

          count.resolve(0);
          await jest.advanceTimersByTimeAsync(0);

          expect(run).not.toHaveBeenCalled();
          expect(updateQueryIfRunning).toHaveBeenCalledWith(
            mockContext,
            query,
            expect.objectContaining({ status: "failed" }),
          );
        } finally {
          count.resolve(0);
          write.resolve();
          randomSpy.mockRestore();
          await Promise.resolve();
          jest.clearAllTimers();
          jest.useRealTimers();
        }
      });

      it("persists the give-up error through updateModel by default", async () => {
        // Base writeErrorIfStillActive writes unconditionally; subclasses may not.
        jest.useFakeTimers();
        try {
          const runner = new StallTestQueryRunner(
            mockContext,
            makeModel([]),
            mockIntegration,
          );
          await runner.startAnalysis({
            pointers: [{ name: "a", query: "qry_a", status: "running" }],
          });
          runner.updateModelSpy.mockClear();
          (getQueriesByIds as jest.Mock).mockRejectedValue(
            new Error("mongo down"),
          );

          for (let i = 0; i < 5; i++) {
            await jest.advanceTimersByTimeAsync(302000);
          }

          expect(runner.status).toBe("finished");
          expect(runner.updateModelSpy).toHaveBeenCalledWith(
            expect.objectContaining({
              status: "failed",
              error: expect.stringContaining("mongo down"),
            }),
          );
        } finally {
          jest.clearAllTimers();
          jest.useRealTimers();
        }
      });

      describe("refresh scheduling", () => {
        useFakeTimersForTest();

        it("reads the persisted DAG with the policy's read options, then finishes on the last finish", async () => {
          const db: QueryDb = { a: "running" };
          const runner = await startRunner(db);

          await jest.advanceTimersByTimeAsync(passDelay(policy));
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
          expect(runner.getLatestModelSpy).toHaveBeenLastCalledWith(
            policy.readOptions,
          );
          expect(getQueriesByIds).toHaveBeenLastCalledWith(
            mockContext,
            ["qry_a"],
            true,
            policy.readOptions,
          );
          expect(runner.status).toBe("running");

          await jest.advanceTimersByTimeAsync(
            10 * (policy.debounceMs + policy.minIntervalMs),
          );
          db.a = "succeeded";
          await runner.onQueryFinish();
          await jest.advanceTimersByTimeAsync(passDelay(policy));

          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
          expect(runner.runAnalysisSpy).toHaveBeenCalledTimes(1);
          expect(runner.status).toBe("finished");
        });

        it("folds a burst of finishes into one pass", async () => {
          const db: QueryDb = { a: "running", b: "running", c: "running" };
          const runner = await startRunner(db);
          await jest.advanceTimersByTimeAsync(passDelay(policy));
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);

          for (const name of ["a", "b", "c"]) {
            await jest.advanceTimersByTimeAsync(10);
            db[name] = "succeeded";
            await runner.onQueryFinish();
          }
          await jest.advanceTimersByTimeAsync(
            policy.debounceMs + policy.minIntervalMs,
          );

          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
          expect(runner.runAnalysisSpy).toHaveBeenCalledTimes(1);
          expect(runner.status).toBe("finished");
        });

        it("follows a finish that lands during a pass with another pass", async () => {
          const db: QueryDb = { a: "running" };
          const runner = await startRunner(db);
          const read = deferred();
          jest.mocked(getQueriesByIds).mockImplementationOnce(async () => {
            const docs = [createMockQuery("qry_a", db.a)];
            await read.promise;
            return docs;
          });

          // The first pass has read "running" and is still in flight.
          await jest.advanceTimersByTimeAsync(passDelay(policy));
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
          db.a = "succeeded";
          await runner.onQueryFinish();
          read.resolve();
          await jest.advanceTimersByTimeAsync(0);
          expect(runner.status).toBe("running");

          await jest.advanceTimersByTimeAsync(
            policy.debounceMs + policy.minIntervalMs,
          );
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
          expect(runner.runAnalysisSpy).toHaveBeenCalledTimes(1);
          expect(runner.status).toBe("finished");
        });

        it("recovers a finish whose wake-up never arrived on the next watchdog tick", async () => {
          const db: QueryDb = { a: "running" };
          const runner = await startRunner(db);
          await jest.advanceTimersByTimeAsync(passDelay(policy));

          db.a = "succeeded";
          await jest.advanceTimersByTimeAsync(
            REFRESH_WATCHDOG_INTERVAL_MS + passDelay(policy) + 1,
          );

          expect(runner.runAnalysisSpy).toHaveBeenCalledTimes(1);
          expect(runner.status).toBe("finished");
        });

        it("ignores a finish that arrives after the run concluded", async () => {
          const runner = await startRunner({ a: "succeeded" });
          await jest.advanceTimersByTimeAsync(passDelay(policy));
          expect(runner.status).toBe("finished");

          await runner.onQueryFinish();
          // A concluded runner arms nothing.
          expect(jest.getTimerCount()).toBe(0);
          await jest.advanceTimersByTimeAsync(REFRESH_WATCHDOG_INTERVAL_MS);

          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
        });

        it("cancelQueries clears a pending refresh", async () => {
          const runner = await startRunner({ a: "running" });
          await jest.advanceTimersByTimeAsync(passDelay(policy));
          await runner.onQueryFinish();
          jest.mocked(markPendingQueriesAsFailed).mockResolvedValue(1);

          await runner.cancelQueries();

          expect(runner.status).toBe("finished");
          expect(jest.getTimerCount()).toBe(0);
          await jest.advanceTimersByTimeAsync(REFRESH_WATCHDOG_INTERVAL_MS);
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
        });

        it("stands down without an error once the query list stays empty", async () => {
          const runner = await startRunner({ a: "running" });
          runner.updateModelSpy.mockClear();
          runner.getLatestModelSpy.mockResolvedValue(makeModel([]));

          await jest.advanceTimersByTimeAsync(
            passDelay(policy) + policy.emptyQueryListConfirmMs,
          );

          expect(runner.status).toBe("finished");
          expect(runner.error).toBe("");
          expect(runner.runAnalysisSpy).not.toHaveBeenCalled();
          expect(runner.updateModelSpy).not.toHaveBeenCalled();
          await expect(runner.waitForResults()).resolves.toBeUndefined();
        });
      });
    });

    describe("refresh flag evaluation", () => {
      useFakeTimersForTest();

      it("is not read when every query is already cached", async () => {
        const runner = new StallTestQueryRunner(
          mockContext,
          makeModel([]),
          mockIntegration,
        );
        (getQueriesByIds as jest.Mock).mockResolvedValue([
          createMockQuery("qry_a", "succeeded"),
          createMockQuery("qry_b", "succeeded"),
        ]);

        await runner.startAnalysis({
          pointers: [
            { name: "a", query: "qry_a", status: "succeeded" },
            { name: "b", query: "qry_b", status: "succeeded" },
          ],
        });

        expect(runner.status).toBe("finished");
        expect(getBackendFeatureValue).not.toHaveBeenCalled();
        expect(getQueriesByIds).toHaveBeenLastCalledWith(
          mockContext,
          ["qry_a", "qry_b"],
          true,
          {},
        );
      });

      it("is not read when a query already failed", async () => {
        const runner = new StallTestQueryRunner(
          mockContext,
          makeModel([]),
          mockIntegration,
        );
        (getQueriesByIds as jest.Mock).mockResolvedValue([
          createMockQuery("qry_a", "failed"),
        ]);

        await runner.startAnalysis({
          pointers: [{ name: "a", query: "qry_a", status: "failed" }],
        });

        expect(runner.status).toBe("finished");
        expect(runner.updateModelSpy).toHaveBeenCalledWith(
          expect.objectContaining({ status: "failed" }),
        );
        expect(getBackendFeatureValue).not.toHaveBeenCalled();
        expect(getQueriesByIds).toHaveBeenLastCalledWith(
          mockContext,
          ["qry_a"],
          true,
          {},
        );
      });

      it("is not read when no queries are generated", async () => {
        const runner = new StallTestQueryRunner(
          mockContext,
          makeModel([]),
          mockIntegration,
        );

        await runner.startAnalysis({ pointers: [] });

        expect(runner.status).toBe("finished");
        expect(getBackendFeatureValue).not.toHaveBeenCalled();
      });

      it("is not read when recovering from persisted results", async () => {
        const runner = new StallTestQueryRunner(
          mockContext,
          makeModel([{ name: "a", query: "qry_a", status: "running" }]),
          mockIntegration,
        );
        (getQueriesByIds as jest.Mock).mockResolvedValue([
          createMockQuery("qry_a", "succeeded"),
        ]);

        await expect(runner.finalizeFromPersistedResults()).resolves.toBe(true);

        expect(getBackendFeatureValue).not.toHaveBeenCalled();
        expect(getQueriesByIds).toHaveBeenLastCalledWith(
          mockContext,
          ["qry_a"],
          true,
          {},
        );
      });

      it("evaluates the flag with the org and run attributes", async () => {
        jest.mocked(getBackendFeatureValue).mockReturnValue(false);
        class SnapshotRunner extends StallTestQueryRunner {
          protected override getRefreshFlagAttributes() {
            return { snapshot_id: this.model.id };
          }
        }
        const db: QueryDb = { a: "running" };
        const runner = makeRunner(db, SnapshotRunner);

        await runner.startAnalysis({ pointers: runningPointers(db) });

        expect(getBackendFeatureValue).toHaveBeenCalledWith(
          "query-runner-fast-refresh",
          false,
          { organizationId: "hashed-org", snapshot_id: runner.model.id },
        );
      });

      describe.each(ARMS)("a flip mid-run on $arm", ({ flag, policy }) => {
        beforeEach(() => {
          jest.mocked(getBackendFeatureValue).mockReturnValue(flag);
        });

        it("does not change that run's timing", async () => {
          const db: QueryDb = { a: "running" };
          const runner = await startRunner(db);
          await jest.advanceTimersByTimeAsync(passDelay(policy));
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);

          jest.mocked(getBackendFeatureValue).mockReturnValue(!flag);
          await jest.advanceTimersByTimeAsync(
            10 * (policy.debounceMs + policy.minIntervalMs),
          );
          db.a = "succeeded";
          await runner.onQueryFinish();

          // A pass due at once has run; one that waits out the debounce has not.
          await jest.advanceTimersByTimeAsync(0);
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(
            passDelay(policy) === 0 ? 2 : 1,
          );
          await jest.advanceTimersByTimeAsync(passDelay(policy));
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
          expect(runner.status).toBe("finished");
        });
      });
    });

    describe("fast refresh only", () => {
      useFakeTimersForTest();

      beforeEach(() => {
        jest.mocked(getBackendFeatureValue).mockReturnValue(true);
      });

      it("runs the first pass at once, reading from the primary", async () => {
        const runner = await startRunner({ a: "running" });
        expect(runner.getLatestModelSpy).not.toHaveBeenCalled();

        await jest.advanceTimersByTimeAsync(0);

        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
        expect(runner.getLatestModelSpy).toHaveBeenLastCalledWith({
          readPreference: "primary",
        });
        expect(getQueriesByIds).toHaveBeenLastCalledWith(
          mockContext,
          ["qry_a"],
          true,
          { readPreference: "primary" },
        );
      });

      it("runs a pass after a quiet period without waiting", async () => {
        const db: QueryDb = { a: "running" };
        const runner = await startRunner(db);
        await jest.advanceTimersByTimeAsync(0);

        await jest.advanceTimersByTimeAsync(10 * FAST_REFRESH.minIntervalMs);
        db.a = "succeeded";
        await runner.onQueryFinish();
        await jest.advanceTimersByTimeAsync(0);

        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
        expect(runner.status).toBe("finished");
      });

      it("runs no pass until beforeFirstRefresh settles, then picks up finishes", async () => {
        const hook = deferred();
        class HookedRunner extends StallTestQueryRunner {
          protected override async beforeFirstRefresh() {
            await hook.promise;
          }
        }
        const db: QueryDb = { a: "running" };
        const runner = makeRunner(db, HookedRunner);

        const started = runner.startAnalysis({ pointers: runningPointers(db) });
        await jest.advanceTimersByTimeAsync(0);
        db.a = "succeeded";
        await runner.onQueryFinish();
        // Spans a watchdog tick, which must not start a pass either.
        await jest.advanceTimersByTimeAsync(REFRESH_WATCHDOG_INTERVAL_MS);
        expect(runner.getLatestModelSpy).not.toHaveBeenCalled();

        hook.resolve();
        await started;
        await jest.advanceTimersByTimeAsync(0);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
        expect(runner.status).toBe("finished");
      });

      it("starts passes a minimum interval apart", async () => {
        const db: QueryDb = { a: "running", b: "running", c: "running" };
        const runner = await startRunner(db);
        await jest.advanceTimersByTimeAsync(0);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);

        const step = FAST_REFRESH.minIntervalMs / 10;
        for (const name of ["a", "b", "c"]) {
          await jest.advanceTimersByTimeAsync(step);
          db[name] = "succeeded";
          await runner.onQueryFinish();
        }

        // Due the minimum interval after the previous pass started.
        await jest.advanceTimersByTimeAsync(
          FAST_REFRESH.minIntervalMs - 3 * step - 1,
        );
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
        expect(runner.runAnalysisSpy).toHaveBeenCalledTimes(1);
        expect(runner.status).toBe("finished");
      });

      it("queues at most one pass behind a slow pass", async () => {
        const runner = await startRunner({ a: "running" });
        const read = deferred();
        jest.mocked(getQueriesByIds).mockImplementationOnce(async () => {
          await read.promise;
          return [createMockQuery("qry_a", "running")];
        });
        await jest.advanceTimersByTimeAsync(0);

        // Each finish lands after the interval, so only the queued pass
        // that has not started yet can absorb it.
        for (let i = 0; i < 5; i++) {
          await runner.onQueryFinish();
          await jest.advanceTimersByTimeAsync(2 * FAST_REFRESH.minIntervalMs);
        }
        read.resolve();
        await jest.advanceTimersByTimeAsync(0);

        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
      });

      it("arms a pass on a watchdog tick while another pass is running", async () => {
        const runner = await startRunner({ a: "running" });
        const read = deferred();
        runner.getLatestModelSpy.mockImplementationOnce(async () => {
          await read.promise;
          return makeModel(runningPointers({ a: "running" }));
        });

        await jest.advanceTimersByTimeAsync(REFRESH_WATCHDOG_INTERVAL_MS + 1);
        read.resolve();
        await jest.advanceTimersByTimeAsync(0);

        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
      });

      it("watchdog leaves a pending refresh alone and recovers a lost wake-up", async () => {
        const db: QueryDb = { a: "running" };
        const runner = await startRunner(db);
        const gap = FAST_REFRESH.minIntervalMs / 10;
        await jest.advanceTimersByTimeAsync(REFRESH_WATCHDOG_INTERVAL_MS - gap);
        await runner.onQueryFinish();
        await jest.advanceTimersByTimeAsync(0);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);

        // Due after the watchdog tick, which therefore adds no pass.
        await runner.onQueryFinish();
        await jest.advanceTimersByTimeAsync(2 * FAST_REFRESH.minIntervalMs);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(3);

        // A finish whose wake-up never arrives is picked up by the next tick.
        db.a = "succeeded";
        await jest.advanceTimersByTimeAsync(REFRESH_WATCHDOG_INTERVAL_MS);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(4);
        expect(runner.runAnalysisSpy).toHaveBeenCalledTimes(1);
        expect(runner.status).toBe("finished");
      });

      describe("empty query list", () => {
        const confirmMs = FAST_REFRESH.emptyQueryListConfirmMs;

        it("stands down only once the list stays empty for the confirm window", async () => {
          const runner = await startRunner({ a: "running" });
          runner.getLatestModelSpy.mockResolvedValue(makeModel([]));

          await jest.advanceTimersByTimeAsync(confirmMs - 1);
          expect(runner.status).toBe("running");
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);

          // No query finishes, yet the list is re-read at the deadline.
          await jest.advanceTimersByTimeAsync(1);
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
          expect(runner.status).toBe("finished");
        });

        it("keeps running when a single read shows an empty list", async () => {
          const runner = await startRunner({ a: "running" });
          runner.getLatestModelSpy.mockResolvedValueOnce(makeModel([]));

          await jest.advanceTimersByTimeAsync(confirmMs);

          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
          expect(runner.status).toBe("running");
          expect(runner.model.queries).toHaveLength(1);
        });

        it("restarts the confirm window after a non-empty read", async () => {
          const runner = await startRunner({ a: "running" });
          runner.getLatestModelSpy.mockResolvedValueOnce(makeModel([]));
          await jest.advanceTimersByTimeAsync(confirmMs);
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);

          // Past the first empty read's deadline, so only a reset window
          // keeps this read from standing the runner down.
          runner.getLatestModelSpy.mockResolvedValue(makeModel([]));
          await runner.onQueryFinish();
          await jest.advanceTimersByTimeAsync(FAST_REFRESH.minIntervalMs);
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(3);
          expect(runner.status).toBe("running");

          await jest.advanceTimersByTimeAsync(confirmMs);
          expect(runner.status).toBe("finished");
        });

        it("runs no pass after cancelQueries inside the confirm window", async () => {
          const runner = await startRunner({ a: "running" });
          runner.getLatestModelSpy.mockResolvedValue(makeModel([]));
          await jest.advanceTimersByTimeAsync(0);
          jest.mocked(markPendingQueriesAsFailed).mockResolvedValue(1);

          await runner.cancelQueries();
          expect(jest.getTimerCount()).toBe(0);
          await jest.advanceTimersByTimeAsync(REFRESH_WATCHDOG_INTERVAL_MS);

          expect(runner.status).toBe("finished");
          expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
        });
      });
    });

    describe("debounced refresh only", () => {
      useFakeTimersForTest();

      const debounceMs = DEBOUNCED_REFRESH.debounceMs;

      beforeEach(() => {
        jest.mocked(getBackendFeatureValue).mockReturnValue(false);
      });

      it("waits out the debounce before every pass", async () => {
        const db: QueryDb = { a: "running" };
        const runner = await startRunner(db);

        await jest.advanceTimersByTimeAsync(debounceMs - 1);
        expect(runner.getLatestModelSpy).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);

        // A finish after a quiet period still waits the full debounce.
        await jest.advanceTimersByTimeAsync(10 * debounceMs);
        db.a = "succeeded";
        await runner.onQueryFinish();
        await jest.advanceTimersByTimeAsync(debounceMs - 1);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
        expect(runner.status).toBe("finished");
      });

      it("folds finishes inside the debounce into the first finish's pass", async () => {
        const db: QueryDb = { a: "running", b: "running", c: "running" };
        const runner = await startRunner(db);
        await jest.advanceTimersByTimeAsync(debounceMs);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);

        for (const name of ["a", "b", "c"]) {
          db[name] = "succeeded";
          await runner.onQueryFinish();
          await jest.advanceTimersByTimeAsync(debounceMs / 4);
        }
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(debounceMs / 4);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
        expect(runner.runAnalysisSpy).toHaveBeenCalledTimes(1);
        expect(runner.status).toBe("finished");
      });

      it("reads the model and query docs with the default read options", async () => {
        const runner = await startRunner({ a: "running" });
        await jest.advanceTimersByTimeAsync(debounceMs);

        expect(runner.getLatestModelSpy).toHaveBeenLastCalledWith({});
        expect(getQueriesByIds).toHaveBeenLastCalledWith(
          mockContext,
          ["qry_a"],
          true,
          {},
        );
      });

      it("stands down on the first empty read", async () => {
        const runner = await startRunner({ a: "running" });
        runner.getLatestModelSpy.mockResolvedValue(makeModel([]));

        await jest.advanceTimersByTimeAsync(debounceMs);

        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
        expect(runner.status).toBe("finished");
        expect(runner.error).toBe("");
      });

      it("does not hold passes back for beforeFirstRefresh", async () => {
        const hook = deferred();
        class HookedRunner extends StallTestQueryRunner {
          protected override async beforeFirstRefresh() {
            await hook.promise;
          }
        }
        const db: QueryDb = { a: "running" };
        const runner = makeRunner(db, HookedRunner);

        const started = runner.startAnalysis({ pointers: runningPointers(db) });
        await jest.advanceTimersByTimeAsync(debounceMs);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);

        db.a = "succeeded";
        await runner.onQueryFinish();
        await jest.advanceTimersByTimeAsync(debounceMs);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
        expect(runner.status).toBe("finished");

        hook.resolve();
        await started;
      });

      it("leaves a running pass alone on a watchdog tick", async () => {
        const runner = await startRunner({ a: "running" });
        const read = deferred();
        runner.getLatestModelSpy.mockImplementationOnce(async () => {
          await read.promise;
          return makeModel(runningPointers({ a: "running" }));
        });

        await jest.advanceTimersByTimeAsync(
          REFRESH_WATCHDOG_INTERVAL_MS + debounceMs,
        );
        read.resolve();
        await jest.advanceTimersByTimeAsync(0);

        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
      });

      it("leaves a pending pass alone on a watchdog tick", async () => {
        const runner = await startRunner({ a: "running" });
        await jest.advanceTimersByTimeAsync(debounceMs);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);

        // The pass armed here is due after the watchdog tick, which adds none.
        await jest.advanceTimersByTimeAsync(
          REFRESH_WATCHDOG_INTERVAL_MS - 2 * debounceMs + debounceMs / 2,
        );
        await runner.onQueryFinish();
        await jest.advanceTimersByTimeAsync(2 * debounceMs);

        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(2);
      });

      it("runs on the debounce when the flag cannot be read", async () => {
        jest.mocked(getBackendFeatureValue).mockImplementation(() => {
          throw new Error("flag evaluation unavailable");
        });
        const db: QueryDb = { a: "running" };
        const runner = makeRunner(db);

        await expect(
          runner.startAnalysis({ pointers: runningPointers(db) }),
        ).resolves.toBeDefined();
        expect(runner.status).toBe("running");

        await jest.advanceTimersByTimeAsync(debounceMs - 1);
        expect(runner.getLatestModelSpy).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(runner.getLatestModelSpy).toHaveBeenCalledTimes(1);
        expect(runner.getLatestModelSpy).toHaveBeenLastCalledWith({});
      });
    });

    it("re-queues a queued query when the concurrency retry throws", async () => {
      jest.useFakeTimers();
      try {
        const query = createMockQuery("qry_stuck", "queued");
        const runner = new TestQueryRunner(
          mockContext,
          makeModel([{ name: "stuck", query: "qry_stuck", status: "queued" }]),
          mockIntegration,
        );
        // First concurrency check throws; later ones pass
        (countRunningQueries as jest.Mock)
          .mockRejectedValueOnce(new Error("mongo down"))
          .mockResolvedValue(0);

        runner.runCallbacks[query.id] = {
          run: jest.fn(),
          onFailure: jest.fn(),
        };

        runner.queueQueryExecution(query);
        await jest.advanceTimersByTimeAsync(600);
        await jest.advanceTimersByTimeAsync(2000);
        expect(runner.executeQuerySpy).toHaveBeenCalled();
      } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    });
  });

  describe("assertQueryMapComplete", () => {
    const pointers: Queries = [
      { name: "a", query: "qry_a", status: "succeeded" },
      { name: "b", query: "qry_b", status: "succeeded" },
    ];

    it("passes when every pointer has a doc with a stored result", () => {
      const queryMap: QueryMap = new Map([
        ["a", createMockQuery("qry_a", "succeeded")],
        ["b", createMockQuery("qry_b", "succeeded")],
      ]);
      expect(() => assertQueryMapComplete(pointers, queryMap)).not.toThrow();
    });

    it("throws when a doc is missing from the map", () => {
      const queryMap: QueryMap = new Map([
        ["a", createMockQuery("qry_a", "succeeded")],
      ]);
      expect(() => assertQueryMapComplete(pointers, queryMap)).toThrow(
        "1 of 2 query docs are missing",
      );
    });

    it("throws when a succeeded doc has no stored result", () => {
      const resultless = createMockQuery("qry_b", "succeeded");
      delete resultless.result;
      const queryMap: QueryMap = new Map([
        ["a", createMockQuery("qry_a", "succeeded")],
        ["b", resultless],
      ]);
      expect(() => assertQueryMapComplete(pointers, queryMap)).toThrow(
        "incomplete query results",
      );
    });

    it("does not require results on failed docs", () => {
      const failed = createMockQuery("qry_b", "failed");
      delete failed.result;
      const queryMap: QueryMap = new Map([
        ["a", createMockQuery("qry_a", "succeeded")],
        ["b", failed],
      ]);
      expect(() => assertQueryMapComplete(pointers, queryMap)).not.toThrow();
    });
  });

  describe("rollupQueryStatus", () => {
    const q = (id: string, status: QueryStatus): Queries[number] => ({
      name: id,
      query: id,
      status,
    });

    it("rolls up statuses the same way the runner does", () => {
      // Empty list rolls up to failed (0 >= 0/2)
      expect(rollupQueryStatus([])).toBe("failed");
      expect(rollupQueryStatus([q("a", "succeeded")])).toBe("succeeded");
      expect(rollupQueryStatus([q("a", "succeeded"), q("b", "running")])).toBe(
        "running",
      );
      expect(rollupQueryStatus([q("a", "succeeded"), q("b", "queued")])).toBe(
        "running",
      );
      expect(
        rollupQueryStatus([
          q("a", "succeeded"),
          q("b", "succeeded"),
          q("c", "failed"),
        ]),
      ).toBe("partially-succeeded");
      expect(rollupQueryStatus([q("a", "failed"), q("b", "succeeded")])).toBe(
        "failed",
      );
    });
  });
});
