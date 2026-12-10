import {
  QueryExecutor,
  waitForRunningQueries,
} from "back-end/src/queryRunners/QueryExecutor";
import {
  countRunningQueries,
  createNewQuery,
  updateQueryIfPending,
} from "back-end/src/models/QueryModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  createMockContext,
  createMockIntegration,
  createMockQuery,
} from "./queryMocks";

jest.mock("back-end/src/models/QueryModel");
jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: jest.fn(),
}));

describe("waitForRunningQueries", () => {
  it("resolves only after every executing query settles", async () => {
    jest.mocked(countRunningQueries).mockResolvedValue(0);
    jest.mocked(getDataSourceById).mockResolvedValue(null);
    jest.mocked(updateQueryIfPending).mockResolvedValue(true);

    const executor = new QueryExecutor({
      context: createMockContext(),
      integration: createMockIntegration(),
      useCache: false,
      logContext: { modelId: "test-model" },
      onQueryFinish: jest.fn(),
    });

    const finishers: Array<() => void> = [];
    const startQuery = async (id: string) => {
      jest
        .mocked(createNewQuery)
        .mockResolvedValueOnce(createMockQuery(id, "running"));
      await executor.startQuery({
        name: id,
        query: "SELECT 1",
        dependencies: [],
        queryType: "pastExperiment",
        run: () =>
          new Promise((resolve) => finishers.push(() => resolve({ rows: [] }))),
      });
      await new Promise(setImmediate);
    };

    await expect(waitForRunningQueries()).resolves.toBeUndefined();

    await startQuery("qry_a");
    let drained = false;
    const waiting = waitForRunningQueries().then(() => (drained = true));

    // A query started while draining is waited for too
    await startQuery("qry_b");
    finishers[0]();
    await new Promise(setImmediate);
    expect(drained).toBe(false);

    finishers[1]();
    await waiting;
    expect(drained).toBe(true);
  });
});
