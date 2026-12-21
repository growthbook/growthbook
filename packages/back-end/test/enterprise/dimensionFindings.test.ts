import { getDimensionFindingRows } from "shared/enterprise";
import { ExperimentMetricInterface } from "shared/experiments";
import { ExperimentReportResultDimension } from "shared/types/report";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { MetricDefaults } from "shared/types/organization";
import { findSnapshotById } from "back-end/src/models/ExperimentSnapshotModel";
import { logger } from "back-end/src/util/logger";
import {
  createDimensionFindingsForUpdate,
  planDimensionFindingsForUpdate,
  getDimensionFindingRowsArgs,
  markDimensionFindingsFailedForBreakdown,
  writeDimensionFindingsForBreakdown,
} from "back-end/src/enterprise/services/dimensionFindings";
import { ApiReqContext } from "back-end/types/api";

jest.mock("back-end/src/models/ExperimentSnapshotModel", () => ({
  findSnapshotById: jest.fn(),
}));
jest.mock("back-end/src/util/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock("shared/enterprise", () => ({
  ...jest.requireActual("shared/enterprise"),
  getDimensionFindingRows: jest.fn(),
}));

const mockFindSnapshotById = findSnapshotById as jest.MockedFunction<
  typeof findSnapshotById
>;
const mockGetDimensionSignalRows =
  getDimensionFindingRows as jest.MockedFunction<
    typeof getDimensionFindingRows
  >;

const metricDefaults = { minimumSampleSize: 150 } as MetricDefaults;

function metric(
  id: string,
  overrides: Partial<ExperimentMetricInterface> = {},
): ExperimentMetricInterface {
  return { id, ...overrides } as ExperimentMetricInterface;
}

function settings(overrides = {}) {
  return {
    variations: [{ id: "control" }, { id: "treatment" }],
    goalMetrics: ["met_goal"],
    secondaryMetrics: [],
    guardrailMetrics: [],
    ...overrides,
  };
}

function resultDimension(name: string): ExperimentReportResultDimension {
  return { name, srm: 1, variations: [] };
}

function makeBreakdown(
  overrides: Record<string, unknown> = {},
): ExperimentSnapshotInterface {
  return {
    id: "snp_breakdown",
    organization: "org_1",
    experiment: "exp_1",
    phase: 0,
    sourceSnapshotId: "snp_main",
    triggeredBy: "dag",
    status: "success",
    settings: settings(),
    analyses: [
      {
        settings: { dimensions: ["dim_a"] },
        results: [resultDimension("US"), resultDimension("CA")],
      },
    ],
    ...overrides,
  } as unknown as ExperimentSnapshotInterface;
}

function makeMainSnapshot(results = [resultDimension("")]) {
  return {
    id: "snp_main",
    analyses: [{ settings: { dimensions: [] }, results }],
  } as unknown as ExperimentSnapshotInterface;
}

function makeContext({ premium = true } = {}) {
  const create = jest.fn().mockResolvedValue({ id: "dfnd_1" });
  const generateId = jest.fn(() => "dfnd_1");
  const getBySnapshotId = jest.fn();
  const prepareDimensionFindingsEntry = jest.fn();
  const markDimensionFindingsFailed = jest.fn();
  const context = {
    org: { id: "org_1", settings: {} },
    hasPremiumFeature: jest.fn(() => premium),
    models: {
      dimensionFindings: {
        create,
        generateId,
        getBySnapshotId,
        prepareDimensionFindingsEntry,
        markDimensionFindingsFailed,
      },
    },
  } as unknown as ApiReqContext;
  return {
    context,
    create,
    getBySnapshotId,
    prepareDimensionFindingsEntry,
    markDimensionFindingsFailed,
  };
}

function findingsDoc(overrides = {}) {
  return {
    id: "dfnd_1",
    snapshotId: "snp_main",
    settings: { fdrHigh: 0.01, fdrSome: 0.05 },
    dimensions: { dim_a: { status: "pending" } },
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetDimensionSignalRows.mockReturnValue({
    testsRun: 2,
    testsByMetric: { met_goal: 2 },
    findings: [],
  });
});

describe("getDimensionFindingRowsArgs", () => {
  const base = {
    differenceType: "relative" as const,
    results: [resultDimension("US")],
    overall: resultDimension(""),
    metricMap: new Map<string, ExperimentMetricInterface>(),
    metricDefaults,
    srmThreshold: 0.001,
    fdrSome: 0.05,
  };

  it("de-duplicates metric ids across the three lists, in first-seen order", () => {
    const args = getDimensionFindingRowsArgs({
      ...base,
      settings: settings({
        goalMetrics: ["met_a", "met_b"],
        secondaryMetrics: ["met_b", "met_c"],
        guardrailMetrics: ["met_a", "met_d"],
      }),
    });

    expect(args.metricIds).toEqual(["met_a", "met_b", "met_c", "met_d"]);
  });

  it("passes the goal and guardrail lists through without secondary metrics", () => {
    const args = getDimensionFindingRowsArgs({
      ...base,
      settings: settings({
        goalMetrics: ["met_a"],
        secondaryMetrics: ["met_b"],
        guardrailMetrics: ["met_c"],
      }),
    });

    expect(args.goalMetricIds).toEqual(["met_a"]);
    expect(args.guardrailMetricIds).toEqual(["met_c"]);
    expect(args.metricIds).toContain("met_b");
  });

  it("detects quantile metrics from the metric map", () => {
    const args = getDimensionFindingRowsArgs({
      ...base,
      settings: settings({ goalMetrics: ["met_q", "met_plain", "met_gone"] }),
      metricMap: new Map([
        [
          "met_q",
          metric("met_q", {
            metricType: "quantile",
            quantileSettings: { type: "unit" },
          } as Partial<ExperimentMetricInterface>),
        ],
        ["met_plain", metric("met_plain")],
      ]),
    });

    expect(args.quantileMetricIds).toEqual(["met_q"]);
  });

  it("takes the minimum sample size from the metric, then the org default", () => {
    const args = getDimensionFindingRowsArgs({
      ...base,
      settings: settings({
        goalMetrics: ["met_own", "met_default", "met_gone"],
      }),
      metricMap: new Map([
        ["met_own", metric("met_own", { minSampleSize: 42 })],
        ["met_default", metric("met_default")],
      ]),
    });

    expect(args.minSampleSizes).toEqual({
      met_own: 42,
      met_default: 150,
      met_gone: 150,
    });
  });

  it("honors an org default of zero", () => {
    const args = getDimensionFindingRowsArgs({
      ...base,
      settings: settings({ goalMetrics: ["met_a"] }),
      metricDefaults: { minimumSampleSize: 0 } as MetricDefaults,
    });

    expect(args.minSampleSizes).toEqual({ met_a: 0 });
  });

  it("preserves variation order, baseline first", () => {
    const args = getDimensionFindingRowsArgs({
      ...base,
      settings: settings({
        variations: [{ id: "control" }, { id: "v1" }, { id: "v2" }],
      }),
    });

    expect(args.variationIds).toEqual(["control", "v1", "v2"]);
  });
});

describe("planDimensionFindingsForUpdate", () => {
  const args = {
    experimentId: "exp_1",
    snapshot: { id: "snp_main", phase: 2 },
    dimensionIds: ["dim_a", "dim_b"],
  };

  it("plans nothing without the feature", () => {
    const { context } = makeContext({ premium: false });

    expect(planDimensionFindingsForUpdate({ context, ...args })).toBeNull();
  });

  it("plans nothing when the main analysis is not relative", () => {
    const { context } = makeContext();

    expect(
      planDimensionFindingsForUpdate({
        context,
        ...args,
        snapshot: {
          ...args.snapshot,
          analyses: [
            { settings: { differenceType: "absolute" } },
          ] as unknown as ExperimentSnapshotInterface["analyses"],
        },
      }),
    ).toBeNull();
  });

  it("leaves out dimension ids that cannot be a document key", () => {
    const { context } = makeContext();

    const planned = planDimensionFindingsForUpdate({
      context,
      ...args,
      dimensionIds: ["dim_a", "a.b", "$where", "__proto__", ""],
    });

    expect(Object.keys(planned?.dimensions ?? {})).toEqual(["dim_a"]);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        experimentId: "exp_1",
        skipped: ["a.b", "$where", "__proto__", ""],
      }),
      expect.any(String),
    );
  });

  it("plans nothing when every dimension id is unsafe", () => {
    const { context } = makeContext();

    expect(
      planDimensionFindingsForUpdate({
        context,
        ...args,
        dimensionIds: ["a.b", "$where"],
      }),
    ).toBeNull();
  });

  it("plans the document under its own ID, with a pending entry per dimension", () => {
    const { context } = makeContext();

    expect(planDimensionFindingsForUpdate({ context, ...args })).toEqual({
      id: "dfnd_1",
      experiment: "exp_1",
      phase: 2,
      snapshotId: "snp_main",
      completedAt: null,
      settings: { fdrHigh: 0.01, fdrSome: 0.05 },
      dimensions: {
        dim_a: {
          status: "pending",
          testsRun: 0,
          testsByMetric: {},
          findings: null,
        },
        dim_b: {
          status: "pending",
          testsRun: 0,
          testsByMetric: {},
          findings: null,
        },
      },
    });
  });
});

describe("createDimensionFindingsForUpdate", () => {
  const findings = {
    id: "dfnd_1",
    experiment: "exp_1",
    phase: 2,
    snapshotId: "snp_main",
    completedAt: null,
    settings: { fdrHigh: 0.01, fdrSome: 0.05 },
    dimensions: {},
  };

  it("stores the planned document under its planned ID", async () => {
    const { context, create } = makeContext();

    await createDimensionFindingsForUpdate(context, findings);

    expect(create).toHaveBeenCalledWith(findings);
  });

  it("logs and swallows a create that rejects", async () => {
    const { context, create } = makeContext();
    create.mockRejectedValue(new Error("mongo is down"));

    await expect(
      createDimensionFindingsForUpdate(context, findings),
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });

  it("logs and swallows a create that throws synchronously", async () => {
    const { context, create } = makeContext();
    create.mockImplementation(() => {
      throw new Error(
        "Your organization does not have access to this feature.",
      );
    });

    await expect(
      createDimensionFindingsForUpdate(context, findings),
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });
});

describe("writeDimensionFindingsForBreakdown", () => {
  const metricMap = new Map<string, ExperimentMetricInterface>();

  async function write(
    ctx: ReturnType<typeof makeContext>,
    snapshot: ExperimentSnapshotInterface,
  ) {
    await writeDimensionFindingsForBreakdown({
      context: ctx.context,
      snapshot,
      metricMap,
    });
  }

  it.each([
    ["no source snapshot", { sourceSnapshotId: undefined }],
    ["an on-demand run", { triggeredBy: "manual" }],
    ["a dashboard run", { triggeredBy: "manual-dashboard" }],
    [
      "no dimension on the analysis",
      { analyses: [{ settings: { dimensions: [] }, results: [] }] },
    ],
    [
      "a dimension id that cannot be a document key",
      { analyses: [{ settings: { dimensions: ["a.b"] }, results: [] }] },
    ],
  ])("skips %s before reading anything", async (_label, overrides) => {
    const ctx = makeContext();

    await write(ctx, makeBreakdown(overrides));

    expect(ctx.getBySnapshotId).not.toHaveBeenCalled();
    expect(mockFindSnapshotById).not.toHaveBeenCalled();
    expect(ctx.prepareDimensionFindingsEntry).not.toHaveBeenCalled();
  });

  it("skips without the feature before reading anything", async () => {
    const ctx = makeContext({ premium: false });

    await write(ctx, makeBreakdown());

    expect(ctx.getBySnapshotId).not.toHaveBeenCalled();
    expect(mockFindSnapshotById).not.toHaveBeenCalled();
  });

  it("does not load the main snapshot when there is no findings document", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(null);

    await write(ctx, makeBreakdown());

    expect(mockFindSnapshotById).not.toHaveBeenCalled();
    expect(ctx.prepareDimensionFindingsEntry).not.toHaveBeenCalled();
  });

  it("does not load the main snapshot when the dimension was not planned", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(
      findingsDoc({ dimensions: { dim_other: { status: "pending" } } }),
    );

    await write(ctx, makeBreakdown());

    expect(mockFindSnapshotById).not.toHaveBeenCalled();
    expect(ctx.prepareDimensionFindingsEntry).not.toHaveBeenCalled();
  });

  it("prepares an entry carrying the breakdown's snapshot id", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(findingsDoc());
    mockFindSnapshotById.mockResolvedValue(makeMainSnapshot());

    await write(ctx, makeBreakdown());

    // No status: the model stores it as prepared until the run claims it.
    expect(ctx.prepareDimensionFindingsEntry).toHaveBeenCalledWith(
      "snp_main",
      "dim_a",
      {
        snapshotId: "snp_breakdown",
        testsRun: 2,
        testsByMetric: { met_goal: 2 },
        findings: [],
      },
    );
  });

  it("computes the rows with the document's own fdrSome", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(
      findingsDoc({ settings: { fdrHigh: 0.01, fdrSome: 0.2 } }),
    );
    mockFindSnapshotById.mockResolvedValue(makeMainSnapshot());

    await write(ctx, makeBreakdown());

    expect(mockGetDimensionSignalRows).toHaveBeenCalledWith(
      expect.objectContaining({ fdrSome: 0.2 }),
    );
  });

  it("compares the breakdown's results against the main snapshot's overall", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(findingsDoc());
    const overall = resultDimension("");
    mockFindSnapshotById.mockResolvedValue(makeMainSnapshot([overall]));

    await write(ctx, makeBreakdown());

    const args = mockGetDimensionSignalRows.mock.calls[0][0];
    expect(args.overall).toBe(overall);
    expect(args.results).toHaveLength(2);
  });

  it("marks the entry failed when the main snapshot is gone", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(findingsDoc());
    mockFindSnapshotById.mockResolvedValue(null);

    await write(ctx, makeBreakdown());

    expect(ctx.markDimensionFindingsFailed).toHaveBeenCalledWith(
      "snp_main",
      "dim_a",
      expect.objectContaining({ breakdownSnapshotId: "snp_breakdown" }),
    );
    expect(ctx.prepareDimensionFindingsEntry).not.toHaveBeenCalled();
  });

  it("marks the entry failed when the main snapshot has no analysis", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(findingsDoc());
    mockFindSnapshotById.mockResolvedValue({
      id: "snp_main",
      analyses: [],
    } as unknown as ExperimentSnapshotInterface);

    await write(ctx, makeBreakdown());

    expect(ctx.markDimensionFindingsFailed).toHaveBeenCalled();
    expect(ctx.prepareDimensionFindingsEntry).not.toHaveBeenCalled();
  });

  it("marks the entry failed when computing the rows throws", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(findingsDoc());
    mockFindSnapshotById.mockResolvedValue(makeMainSnapshot());
    mockGetDimensionSignalRows.mockImplementationOnce(() => {
      throw new Error("bad rows");
    });

    await write(ctx, makeBreakdown());

    expect(logger.error).toHaveBeenCalled();
    expect(ctx.markDimensionFindingsFailed).toHaveBeenCalledWith(
      "snp_main",
      "dim_a",
      {
        breakdownSnapshotId: "snp_breakdown",
        error: "The dimension findings could not be computed",
      },
    );
    expect(ctx.prepareDimensionFindingsEntry).not.toHaveBeenCalled();
  });

  it("warns about a very large entry without dropping rows", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(findingsDoc());
    mockFindSnapshotById.mockResolvedValue(makeMainSnapshot());
    const findings = Array.from({ length: 1001 }, () => ({
      metricId: "met_goal",
    }));
    mockGetDimensionSignalRows.mockReturnValue({
      testsRun: 1,
      testsByMetric: {},
      findings,
    } as unknown as ReturnType<typeof getDimensionFindingRows>);

    await write(ctx, makeBreakdown());

    expect(logger.warn).toHaveBeenCalled();
    expect(
      ctx.prepareDimensionFindingsEntry.mock.calls[0][2].findings,
    ).toHaveLength(1001);
  });
});

describe("markDimensionFindingsFailedForBreakdown", () => {
  it("passes the breakdown's id and error without reading the document", async () => {
    const ctx = makeContext();

    await markDimensionFindingsFailedForBreakdown({
      context: ctx.context,
      snapshot: makeBreakdown(),
      error: "query failed",
    });

    expect(ctx.markDimensionFindingsFailed).toHaveBeenCalledWith(
      "snp_main",
      "dim_a",
      { breakdownSnapshotId: "snp_breakdown", error: "query failed" },
    );
    expect(ctx.getBySnapshotId).not.toHaveBeenCalled();
  });

  it.each([
    ["no source snapshot", { sourceSnapshotId: undefined }],
    ["an on-demand run", { triggeredBy: "manual" }],
  ])("writes nothing for %s", async (_label, overrides) => {
    const ctx = makeContext();

    await markDimensionFindingsFailedForBreakdown({
      context: ctx.context,
      snapshot: makeBreakdown(overrides),
      error: "query failed",
    });

    expect(ctx.markDimensionFindingsFailed).not.toHaveBeenCalled();
  });

  it("writes nothing without the feature", async () => {
    const ctx = makeContext({ premium: false });

    await markDimensionFindingsFailedForBreakdown({
      context: ctx.context,
      snapshot: makeBreakdown(),
      error: "query failed",
    });

    expect(ctx.markDimensionFindingsFailed).not.toHaveBeenCalled();
  });
});
