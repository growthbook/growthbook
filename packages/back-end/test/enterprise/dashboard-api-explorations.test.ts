const mockRunExploration = jest.fn();

jest.mock("back-end/src/enterprise/services/product-analytics", () => ({
  runProductAnalyticsExploration: (...args: unknown[]) =>
    mockRunExploration(...args),
}));

import mongoose from "mongoose";
import type { DashboardInterface } from "shared/enterprise";
import type { OrganizationInterface } from "shared/types/organization";
import {
  oldestExplorationRunStarted,
  runNewApiExplorationBlocks,
  updateDashboardExplorations,
} from "back-end/src/enterprise/services/dashboards";
import { ReqContextClass } from "back-end/src/services/context";
import type { ReqContext } from "back-end/types/request";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

const ctx = {} as ReqContext;

const metricConfig = {
  type: "metric" as const,
  datasource: "ds_abc",
  chartType: "line" as const,
  dateRange: { predefined: "last7Days" as const },
  dimensions: [],
  dataset: {
    type: "metric" as const,
    values: [
      {
        type: "metric" as const,
        name: "Revenue",
        metricId: "fact__rev",
        unit: "user_id",
        denominatorUnit: null,
        rowFilters: [],
      },
    ],
  },
};

function chartBlock(overrides: Record<string, unknown> = {}) {
  return {
    type: "metric-exploration" as const,
    title: "Revenue",
    description: "",
    config: metricConfig,
    ...overrides,
  };
}

const runConfig = (call: number) =>
  mockRunExploration.mock.calls[call][1] as typeof metricConfig;

describe("runNewApiExplorationBlocks", () => {
  beforeEach(() => {
    mockRunExploration.mockReset();
    mockRunExploration.mockResolvedValue({ id: "expl_1" });
  });

  it("runs a chart block that arrived without an analysis id", async () => {
    const [block] = await runNewApiExplorationBlocks(ctx, [chartBlock()], {});

    expect(mockRunExploration).toHaveBeenCalledTimes(1);
    // Never cached: a fuzzy hit would store a date range the tile reads as stale.
    expect(mockRunExploration.mock.calls[0][2]).toEqual({ cache: "never" });
    expect(block).toMatchObject({ explorerAnalysisId: "expl_1" });
  });

  it("leaves a block that already names an analysis alone", async () => {
    const blocks = [chartBlock({ explorerAnalysisId: "expl_existing" })];

    const [block] = await runNewApiExplorationBlocks(ctx, blocks, {});

    expect(mockRunExploration).not.toHaveBeenCalled();
    expect(block).toMatchObject({ explorerAnalysisId: "expl_existing" });
  });

  it("leaves blocks with no chart of their own alone", async () => {
    const markdown = {
      type: "markdown" as const,
      title: "About",
      description: "",
      content: "hi",
    };

    const [block] = await runNewApiExplorationBlocks(ctx, [markdown], {});

    expect(mockRunExploration).not.toHaveBeenCalled();
    expect(block).toEqual(markdown);
  });

  it("enrolls a new block in the dashboard's date range, and queries that range", async () => {
    // A query that ignored the enrollment leaves the tile on "click Update".
    const [block] = await runNewApiExplorationBlocks(ctx, [chartBlock()], {
      globalControls: { dateRange: { predefined: "last90Days" } },
    });

    expect(block).toMatchObject({
      globalControlSettings: { dateRange: true },
    });
    expect(runConfig(0).dateRange).toMatchObject({ predefined: "last90Days" });
  });

  it("honors an explicit opt-out from the caller", async () => {
    const [block] = await runNewApiExplorationBlocks(
      ctx,
      [chartBlock({ globalControlSettings: { dateRange: false } })],
      { globalControls: { dateRange: { predefined: "last90Days" } } },
    );

    expect(block).toMatchObject({
      globalControlSettings: { dateRange: false },
    });
    expect(runConfig(0).dateRange).toMatchObject({ predefined: "last7Days" });
  });

  it("runs a second query for a dashboard-wide comparison", async () => {
    mockRunExploration
      .mockResolvedValueOnce({ id: "expl_primary" })
      .mockResolvedValueOnce({ id: "expl_previous" });

    const [block] = await runNewApiExplorationBlocks(ctx, [chartBlock()], {
      comparison: { enabled: true, mode: "previousPeriod" },
    });

    expect(mockRunExploration).toHaveBeenCalledTimes(2);
    expect(block).toMatchObject({
      explorerAnalysisId: "expl_primary",
      comparisonExplorerAnalysisId: "expl_previous",
    });
  });

  it("propagates a failure instead of writing a tile that cannot render", async () => {
    mockRunExploration.mockRejectedValueOnce(
      new Error("Metric not found on this datasource"),
    );

    await expect(
      runNewApiExplorationBlocks(ctx, [chartBlock()], {}),
    ).rejects.toThrow("Metric not found on this datasource");
  });

  it("propagates a reported failure, which resolves rather than rejecting", async () => {
    mockRunExploration.mockResolvedValueOnce({
      id: "expl_failed",
      status: "error",
      error: "Syntax error near FROM",
    });

    await expect(
      runNewApiExplorationBlocks(ctx, [chartBlock()], {}),
    ).rejects.toThrow("Syntax error near FROM");
  });

  it("never carries a comparison id in from the caller's block", async () => {
    // A reconfigured chart arrives with its saved comparison id still on it.
    mockRunExploration
      .mockResolvedValueOnce({ id: "expl_primary", status: "success" })
      .mockResolvedValueOnce({
        id: "expl_bad",
        status: "error",
        error: "boom",
      });

    const [failed] = await runNewApiExplorationBlocks(
      ctx,
      [chartBlock({ comparisonExplorerAnalysisId: "expl_cmp_old" })],
      { comparison: { enabled: true, mode: "previousPeriod" } },
    );
    expect(failed).not.toHaveProperty("comparisonExplorerAnalysisId");

    // Same when comparison is off now: nothing runs, nothing survives.
    mockRunExploration.mockResolvedValueOnce({
      id: "expl_primary",
      status: "success",
    });
    const [off] = await runNewApiExplorationBlocks(
      ctx,
      [chartBlock({ comparisonExplorerAnalysisId: "expl_cmp_old" })],
      {},
    );
    expect(off).not.toHaveProperty("comparisonExplorerAnalysisId");
  });

  it("drops a failed comparison id rather than saving a broken series", async () => {
    mockRunExploration
      .mockResolvedValueOnce({ id: "expl_primary", status: "success" })
      .mockResolvedValueOnce({
        id: "expl_bad",
        status: "error",
        error: "boom",
      });

    const [block] = await runNewApiExplorationBlocks(ctx, [chartBlock()], {
      comparison: { enabled: true, mode: "previousPeriod" },
    });

    expect(block).toMatchObject({ explorerAnalysisId: "expl_primary" });
    expect(block).not.toHaveProperty("comparisonExplorerAnalysisId");
  });
});

describe("updateDashboardExplorations (refreshing a saved block)", () => {
  beforeEach(() => {
    mockRunExploration.mockReset();
  });

  const savedBlock = (overrides: Record<string, unknown> = {}) => ({
    id: "dshblk_a",
    type: "metric-exploration" as const,
    title: "Revenue",
    description: "",
    config: metricConfig,
    explorerAnalysisId: "expl_old",
    comparison: { enabled: true, mode: "previousPeriod" as const },
    comparisonExplorerAnalysisId: "expl_cmp_old",
    ...overrides,
  });

  const refresh = (block: object) =>
    updateDashboardExplorations(ctx, [
      block,
    ] as unknown as DashboardInterface["blocks"]);

  it("clears the stale comparison id when the comparison run reports an error", async () => {
    mockRunExploration
      .mockResolvedValueOnce({ id: "expl_new", status: "success" })
      .mockResolvedValueOnce({
        id: "expl_cmp_bad",
        status: "error",
        error: "boom",
      });

    const block = savedBlock();
    expect(await refresh(block)).toBe(true);

    // The primary still rolls forward, but keeping the old comparison would
    // pair the new window against the baseline of the previous one.
    expect(block.explorerAnalysisId).toBe("expl_new");
    expect(block).not.toHaveProperty("comparisonExplorerAnalysisId");
  });

  it("clears it when the comparison run throws, too", async () => {
    mockRunExploration
      .mockResolvedValueOnce({ id: "expl_new", status: "success" })
      .mockRejectedValueOnce(new Error("warehouse timeout"));

    const block = savedBlock();
    await refresh(block);

    expect(block.explorerAnalysisId).toBe("expl_new");
    expect(block).not.toHaveProperty("comparisonExplorerAnalysisId");
  });

  it("leaves the block on its previous result when the primary reports an error", async () => {
    mockRunExploration.mockResolvedValueOnce({
      id: "expl_bad",
      status: "error",
      error: "boom",
    });

    const block = savedBlock({
      comparison: undefined,
      comparisonExplorerAnalysisId: undefined,
    });
    expect(await refresh(block)).toBe(false);

    expect(block.explorerAnalysisId).toBe("expl_old");
  });
});

describe("oldestExplorationRunStarted (when a new dashboard's results were computed)", () => {
  const org = {
    id: "org_dashboard_results_date",
    name: "Dashboard results date",
    ownerEmail: "test@test.com",
    url: "",
    dateCreated: new Date(),
    members: [],
    settings: {},
  } as unknown as OrganizationInterface;
  let context: ReqContextClass;

  beforeAll(async () => {
    await connectTestMongo();
    // An exploration is readable only through its data source.
    await mongoose.connection.collection("datasources").insertOne({
      id: metricConfig.datasource,
      organization: org.id,
      name: "Warehouse",
      type: "postgres",
      params: "",
      projects: [],
      settings: {},
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
  }, 60000);

  afterAll(async () => {
    await disconnectTestMongo();
  });

  beforeEach(() => {
    context = new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_test" },
      role: "admin",
    });
  });

  afterEach(async () => {
    await mongoose.connection.collection("analyticsexploration").deleteMany({});
  });

  const saveExploration = (
    id: string,
    runStarted: Date,
    status: "running" | "success" | "error" = "success",
  ) =>
    mongoose.connection.collection("analyticsexploration").insertOne({
      id,
      organization: org.id,
      dateCreated: runStarted,
      dateUpdated: runStarted,
      datasource: metricConfig.datasource,
      configHash: "hash",
      valueHashes: [],
      config: metricConfig,
      result: { rows: [] },
      dateStart: "2026-11-01",
      dateEnd: "2026-11-07",
      runStarted,
      status,
      error: null,
      queries: [],
    });

  const ranBlock = (explorerAnalysisId: string) =>
    chartBlock({ id: `dshblk_${explorerAnalysisId}`, explorerAnalysisId });

  const resultsDate = (blocks: object[]) =>
    oldestExplorationRunStarted(
      context,
      blocks as unknown as DashboardInterface["blocks"],
    );

  it("returns when the block's exploration ran", async () => {
    await saveExploration("ae_ran", new Date("2026-12-01T10:00:00.000Z"));

    expect(await resultsDate([ranBlock("ae_ran")])).toEqual(
      new Date("2026-12-01T10:00:00.000Z"),
    );
  });

  it("returns undefined for a block that has never run", async () => {
    expect(await resultsDate([ranBlock("")])).toBeUndefined();
  });

  it("returns the older of two blocks' results", async () => {
    await saveExploration("ae_newer", new Date("2026-12-02T10:00:00.000Z"));
    await saveExploration("ae_older", new Date("2026-11-30T08:00:00.000Z"));

    expect(
      await resultsDate([ranBlock("ae_newer"), ranBlock("ae_older")]),
    ).toEqual(new Date("2026-11-30T08:00:00.000Z"));
  });

  it("ignores an exploration that did not succeed", async () => {
    await saveExploration("ae_ok", new Date("2026-12-02T10:00:00.000Z"));
    await saveExploration(
      "ae_failed",
      new Date("2026-11-30T08:00:00.000Z"),
      "error",
    );

    expect(
      await resultsDate([ranBlock("ae_ok"), ranBlock("ae_failed")]),
    ).toEqual(new Date("2026-12-02T10:00:00.000Z"));
  });
});
