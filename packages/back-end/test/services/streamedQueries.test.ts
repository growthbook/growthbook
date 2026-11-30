import { QueryInterface } from "shared/types/query";
import type SqlIntegration from "back-end/src/integrations/SqlIntegration";
import {
  createNewQuery,
  setQueryExternalId,
  updateQueryIfRunning,
} from "back-end/src/models/QueryModel";
import { cancelQueryAndConfirm } from "back-end/src/services/queryCancellation";
import { startStreamedQuery } from "back-end/src/services/streamedQueries";
import { ReqContext } from "back-end/types/request";

jest.mock("back-end/src/models/QueryModel", () => ({
  createNewQuery: jest.fn(),
  setQueryExternalId: jest.fn(),
  updateQueryIfRunning: jest.fn(),
}));
jest.mock("back-end/src/services/queryCancellation", () => ({
  cancelQueryAndConfirm: jest.fn(),
}));

const mockCreateNewQuery = jest.mocked(createNewQuery);
const mockSetQueryExternalId = jest.mocked(setQueryExternalId);
const mockUpdateQueryIfRunning = jest.mocked(updateQueryIfRunning);
const mockCancelQueryAndConfirm = jest.mocked(cancelQueryAndConfirm);

const context = { org: { id: "org_1" } } as ReqContext;
const STATISTICS = { bytesBilled: 1024 };

// A warehouse that reports job_1, then yields the given pages
function mockIntegration(pageCount: number) {
  const warehouse = { closed: false };
  const integration = {
    datasource: { id: "ds_1" },
    streamQuery: async function* (
      _sql: string,
      setExternalId: (id: string) => Promise<void>,
    ) {
      try {
        await setExternalId("job_1");
        for (let i = 0; i < pageCount; i++) {
          yield [{ unit_id: `a${i}` }, { unit_id: `b${i}` }];
        }
        return STATISTICS;
      } finally {
        warehouse.closed = true;
      }
    },
  } as unknown as SqlIntegration;
  return { integration, warehouse };
}

function lastUpdate() {
  return mockUpdateQueryIfRunning.mock.lastCall?.[2];
}

describe("startStreamedQuery", () => {
  beforeEach(() => {
    mockCreateNewQuery.mockResolvedValue({
      id: "qry_1",
      datasource: "ds_1",
      query: "SELECT unit_id FROM t",
    } as QueryInterface);
    mockSetQueryExternalId.mockResolvedValue("running");
    mockUpdateQueryIfRunning.mockResolvedValue(true);
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it("tracks the query as running and never cacheable", async () => {
    const { integration } = mockIntegration(1);
    await startStreamedQuery(context, integration, {
      sql: "SELECT unit_id FROM t",
      queryType: "productAnalyticsExploration",
    });
    expect(mockCreateNewQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        running: true,
        cacheable: false,
        query: "SELECT unit_id FROM t",
      }),
    );
  });

  it("records the job ID, then success with the statistics", async () => {
    const { integration } = mockIntegration(2);
    const { pages } = await startStreamedQuery(context, integration, {
      sql: "SELECT unit_id FROM t",
      queryType: "productAnalyticsExploration",
    });
    let rows = 0;
    for await (const page of pages) rows += page.length;

    expect(rows).toBe(4);
    expect(mockSetQueryExternalId.mock.lastCall?.[2]).toBe("job_1");
    expect(lastUpdate()).toMatchObject({
      status: "succeeded",
      statistics: STATISTICS,
    });
  });

  it("records a failure and closes the read when the caller stops early", async () => {
    const { integration, warehouse } = mockIntegration(3);
    const { pages } = await startStreamedQuery(context, integration, {
      sql: "SELECT unit_id FROM t",
      queryType: "productAnalyticsExploration",
    });
    for await (const page of pages) {
      expect(page).toHaveLength(2);
      break;
    }

    expect(warehouse.closed).toBe(true);
    expect(lastUpdate()).toMatchObject({
      status: "failed",
      error: expect.stringContaining("after reading 2 rows"),
    });
  });

  it("stops before the next page once the query is cancelled", async () => {
    jest.useFakeTimers();
    const { integration, warehouse } = mockIntegration(3);
    const { pages } = await startStreamedQuery(context, integration, {
      sql: "SELECT unit_id FROM t",
      queryType: "productAnalyticsExploration",
    });
    await pages.next();

    // The cancel moved the document out of running, so the heartbeat misses
    mockUpdateQueryIfRunning.mockResolvedValue(false);
    jest.advanceTimersByTime(30_000);
    await Promise.resolve();

    await expect(pages.next()).rejects.toThrow("The query was cancelled");
    expect(warehouse.closed).toBe(true);
  });

  it("cancels the warehouse job when the query was cancelled before it started", async () => {
    mockSetQueryExternalId.mockResolvedValue("failed");
    const { integration } = mockIntegration(1);
    const { pages } = await startStreamedQuery(context, integration, {
      sql: "SELECT unit_id FROM t",
      queryType: "productAnalyticsExploration",
    });
    await pages.next();

    expect(mockCancelQueryAndConfirm).toHaveBeenCalledWith(
      integration,
      { externalId: "job_1", metadata: undefined },
      { datasourceId: "ds_1", queryId: "qry_1" },
    );
  });
});
