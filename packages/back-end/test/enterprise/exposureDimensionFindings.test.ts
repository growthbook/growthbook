import { ExperimentReportResultDimension } from "shared/types/report";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { publishDimensionFindingsForExposureDimension } from "back-end/src/enterprise/services/dimensionFindings";
import { computeMissingDimensionFindingsForExposureDimensions } from "back-end/src/enterprise/services/exposureDimensionFindings";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { findSnapshotById } from "back-end/src/models/ExperimentSnapshotModel";
import { analyzeExperimentResults } from "back-end/src/services/stats";
import { ApiReqContext } from "back-end/types/api";

jest.mock("back-end/src/enterprise/services/dimensionFindings", () => ({
  publishDimensionFindingsForExposureDimension: jest.fn(),
}));
jest.mock("back-end/src/models/ExperimentModel", () => ({
  getExperimentById: jest.fn(),
}));
// Only the read: saving an analysis would fail here
jest.mock("back-end/src/models/ExperimentSnapshotModel", () => ({
  findSnapshotById: jest.fn(),
}));
jest.mock("back-end/src/models/MetricModel", () => ({
  getMetricMap: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock("back-end/src/models/FactTableModel", () => ({
  getFactTableMap: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock("back-end/src/queryRunners/QueryExecutor", () => ({
  getQueryMap: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock("back-end/src/services/stats", () => ({
  analyzeExperimentResults: jest.fn(),
}));
jest.mock("back-end/src/util/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock("shared/experiments", () => ({
  ...jest.requireActual("shared/experiments"),
  expandDerivedMetricsInMap: jest.fn(),
}));

const baseSettings = {
  dimensions: [] as string[],
  statsEngine: "frequentist",
  differenceType: "relative",
  baselineVariationIndex: 0,
};

const value = (name: string): ExperimentReportResultDimension => ({
  name,
  srm: 1,
  variations: [],
});

// A dimension analysis as the analysis pass stores it on the snapshot
const storedAnalysis = (
  dimensionId: string,
  results: ExperimentReportResultDimension[],
  status = "success",
) => ({
  status,
  settings: { ...baseSettings, dimensions: [dimensionId] },
  results,
});

function makeSnapshot(
  status = "success",
  stored: ReturnType<typeof storedAnalysis>[] = [],
): ExperimentSnapshotInterface {
  return {
    id: "snp_main",
    experiment: "exp_1",
    status,
    queries: [],
    settings: {},
    analyses: [
      { status: "success", settings: baseSettings, results: [value("")] },
      ...stored,
    ],
  } as unknown as ExperimentSnapshotInterface;
}

function makeContext(dimensions: Record<string, { status: string }>) {
  const getById = jest.fn().mockResolvedValue({
    id: "dfnd_1",
    snapshotId: "snp_main",
    completedAt: null,
    dimensions,
  });
  const markDimensionFindingsFailed = jest.fn().mockResolvedValue(true);
  const context = {
    models: {
      dimensionFindings: { getById, markDimensionFindingsFailed },
      metricGroups: { getAll: jest.fn().mockResolvedValue([]) },
    },
  } as unknown as ApiReqContext;
  return { context, getById, markDimensionFindingsFailed };
}

const pending = { status: "pending" };
const compute = (context: ApiReqContext) =>
  computeMissingDimensionFindingsForExposureDimensions(context, "dfnd_1");

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(findSnapshotById).mockResolvedValue(makeSnapshot());
  jest.mocked(getExperimentById).mockResolvedValue({
    id: "exp_1",
    phases: [{}],
    variations: [{ name: "Control" }, { name: "Treatment" }],
  } as never);
});

describe("computeMissingDimensionFindingsForExposureDimensions", () => {
  it("loads nothing when no exposure dimension is pending", async () => {
    const { context } = makeContext({
      "precomputed:country": { status: "succeeded" },
      dim_unit: pending,
    });

    await compute(context);

    expect(findSnapshotById).not.toHaveBeenCalled();
  });

  it("computes nothing when the Overall Results did not succeed", async () => {
    const { context } = makeContext({ "precomputed:country": pending });
    jest.mocked(findSnapshotById).mockResolvedValue(makeSnapshot("error"));

    await compute(context);

    expect(analyzeExperimentResults).not.toHaveBeenCalled();
    expect(publishDimensionFindingsForExposureDimension).not.toHaveBeenCalled();
  });

  it("analyzes the pending exposure dimensions in one call and publishes each", async () => {
    const { context } = makeContext({
      "precomputed:country": pending,
      "precomputed:browser": pending,
      "precomputed:device": { status: "succeeded" },
      dim_unit: pending,
    });
    jest.mocked(analyzeExperimentResults).mockResolvedValue({
      results: [[value("US")], [value("Chrome")]].map((dimensions) => ({
        unknownVariations: [],
        multipleExposures: 0,
        dimensions,
      })),
    });

    await compute(context);

    expect(analyzeExperimentResults).toHaveBeenCalledTimes(1);
    expect(
      jest.mocked(analyzeExperimentResults).mock.calls[0][0].analysisSettings,
    ).toEqual([
      { ...baseSettings, dimensions: ["precomputed:country"] },
      { ...baseSettings, dimensions: ["precomputed:browser"] },
    ]);
    expect(
      jest
        .mocked(publishDimensionFindingsForExposureDimension)
        .mock.calls.map(([{ dimensionId, results, overall }]) => ({
          dimensionId,
          results,
          overall,
        })),
    ).toEqual([
      {
        dimensionId: "precomputed:country",
        results: [value("US")],
        overall: value(""),
      },
      {
        dimensionId: "precomputed:browser",
        results: [value("Chrome")],
        overall: value(""),
      },
    ]);
  });

  it("reads the analyses the pass stored and analyzes only the rest", async () => {
    const { context } = makeContext({
      "precomputed:country": pending,
      "precomputed:browser": pending,
      "precomputed:device": pending,
    });
    jest
      .mocked(findSnapshotById)
      .mockResolvedValue(
        makeSnapshot("success", [
          storedAnalysis("precomputed:country", [value("US")]),
          storedAnalysis("precomputed:browser", [], "error"),
        ]),
      );
    jest.mocked(analyzeExperimentResults).mockResolvedValue({
      results: [
        {
          unknownVariations: [],
          multipleExposures: 0,
          dimensions: [value("Mobile")],
        },
      ],
    });

    await compute(context);

    expect(
      jest.mocked(analyzeExperimentResults).mock.calls[0][0].analysisSettings,
    ).toEqual([{ ...baseSettings, dimensions: ["precomputed:device"] }]);
    expect(
      jest
        .mocked(publishDimensionFindingsForExposureDimension)
        .mock.calls.map(([{ dimensionId, results }]) => ({
          dimensionId,
          results,
        })),
    ).toEqual([
      { dimensionId: "precomputed:country", results: [value("US")] },
      { dimensionId: "precomputed:device", results: [value("Mobile")] },
    ]);
  });

  it("analyzes nothing when the pass stored every pending dimension", async () => {
    const { context } = makeContext({ "precomputed:country": pending });
    jest
      .mocked(findSnapshotById)
      .mockResolvedValue(
        makeSnapshot("success", [
          storedAnalysis("precomputed:country", [value("US")]),
        ]),
      );

    await compute(context);

    expect(analyzeExperimentResults).not.toHaveBeenCalled();
    expect(publishDimensionFindingsForExposureDimension).toHaveBeenCalledTimes(
      1,
    );
  });

  it.each([
    ["and the failure is stored", true],
    ["and the failure cannot be stored", false],
  ])(
    "marks the pending exposure dimensions failed when the analysis fails, %s",
    async (_label, stored) => {
      const { context, markDimensionFindingsFailed } = makeContext({
        "precomputed:country": pending,
        "precomputed:browser": { status: "succeeded" },
        dim_unit: pending,
      });
      jest
        .mocked(analyzeExperimentResults)
        .mockRejectedValue(new Error("Stats engine unavailable"));
      if (!stored) {
        markDimensionFindingsFailed.mockRejectedValue(
          new Error("Mongo unavailable"),
        );
      }

      await expect(compute(context)).resolves.toBeUndefined();

      expect(markDimensionFindingsFailed.mock.calls).toEqual([
        [
          "snp_main",
          "precomputed:country",
          {
            breakdownSnapshotId: "snp_main",
            error: "The dimension findings could not be computed",
          },
        ],
      ]);
    },
  );

  it("does not throw when the findings cannot be read", async () => {
    const { context, getById, markDimensionFindingsFailed } = makeContext({
      "precomputed:country": pending,
    });
    getById.mockRejectedValue(new Error("Mongo unavailable"));

    await expect(compute(context)).resolves.toBeUndefined();

    expect(markDimensionFindingsFailed).not.toHaveBeenCalled();
  });
});
