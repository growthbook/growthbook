import mongoose from "mongoose";
import { getPendingDimensionFindingsEntry } from "shared/enterprise";
import { OrganizationInterface } from "shared/types/organization";
import { ExperimentReportResultDimension } from "shared/types/report";
import {
  ExperimentSnapshotAnalysis,
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotInterface,
} from "shared/types/experiment-snapshot";
import {
  connectTestMongo,
  disconnectTestMongo,
  clearCollections,
} from "back-end/test/test-helpers";
import { snapshotFactory } from "back-end/test/factories/Snapshot.factory";
import { computeMissingDimensionFindingsForExposureDimensions } from "back-end/src/enterprise/services/exposureDimensionFindings";
import { createExperimentSnapshotModel } from "back-end/src/models/ExperimentSnapshotModel";
import { ReqContextClass } from "back-end/src/services/context";
import { analyzeExperimentResults } from "back-end/src/services/stats";

// The stats engine is the one outside service here
jest.mock("back-end/src/services/stats", () => ({
  ...jest.requireActual("back-end/src/services/stats"),
  analyzeExperimentResults: jest.fn(),
}));

const ORG = {
  id: "org_1",
  name: "Exposure Findings Test",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [],
  settings: {},
} as unknown as OrganizationInterface;

const baseSettings = {
  dimensions: [],
  statsEngine: "frequentist",
  regressionAdjusted: false,
  sequentialTesting: false,
  sequentialTestingTuningParameter: 5000,
  differenceType: "relative",
  pValueCorrection: null,
  pValueThreshold: 0.05,
  baselineVariationIndex: 0,
  numGoalMetrics: 1,
  numGuardrailMetrics: 0,
} as ExperimentSnapshotAnalysisSettings;

// A value whose interval lies wholly above the Overall Results' is a finding
function value(
  name: string,
  ci: [number, number],
): ExperimentReportResultDimension {
  const metric = { value: 10, cr: 0.1, users: 100, ci, expected: ci[0] };
  return {
    name,
    srm: 1,
    variations: [
      { users: 100, metrics: { met_goal: { ...metric, ci: [0, 0] } } },
      { users: 100, metrics: { met_goal: metric } },
    ],
  };
}

const analysis = (
  dimensions: string[],
  results: ExperimentReportResultDimension[],
  status: ExperimentSnapshotAnalysis["status"] = "success",
): ExperimentSnapshotAnalysis => ({
  analysisKey: `key_${dimensions.join("_") || "overall"}`,
  dateCreated: new Date(),
  settings: { ...baseSettings, dimensions },
  results,
  status,
});

const pending = getPendingDimensionFindingsEntry();
const FAILED_ERROR = "The dimension findings could not be computed";

describe("computeMissingDimensionFindingsForExposureDimensions", () => {
  let context: ReqContextClass;

  beforeAll(async () => {
    await connectTestMongo();
  }, 60000);

  afterAll(async () => {
    await disconnectTestMongo();
  });

  beforeEach(() => {
    jest
      .spyOn(ReqContextClass.prototype, "hasPremiumFeature")
      .mockReturnValue(true);
    context = new ReqContextClass({
      org: ORG,
      auditUser: { type: "api_key", apiKey: "key_test" },
      role: "admin",
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    jest.mocked(analyzeExperimentResults).mockReset();
    const db = mongoose.connection.db!;
    const collections = await db.listCollections().toArray();
    await clearCollections(collections.map(({ name }) => name));
  });

  async function seed({
    dimensions,
    stored = [],
    snapshotStatus = "success",
  }: {
    dimensions: Record<string, { status: string }>;
    stored?: ExperimentSnapshotAnalysis[];
    snapshotStatus?: ExperimentSnapshotInterface["status"];
  }) {
    await mongoose.connection.collection("experiments").insertOne({
      id: "exp_1",
      organization: ORG.id,
      project: "",
      variations: [
        { id: "0", key: "0", name: "Control" },
        { id: "1", key: "1", name: "Treatment" },
      ],
      phases: [{ name: "Main" }],
    });
    const snapshot = snapshotFactory.build({
      id: "snp_main",
      organization: ORG.id,
      experiment: "exp_1",
      status: snapshotStatus,
    });
    snapshot.settings.goalMetrics = ["met_goal"];
    snapshot.settings.variations = [
      { id: "0", weight: 0.5 },
      { id: "1", weight: 0.5 },
    ];
    snapshot.analyses = [analysis([], [value("", [0, 0.02])]), ...stored];
    await createExperimentSnapshotModel({ context, data: snapshot });
    await mongoose.connection.collection("dimensionfindings").insertOne({
      id: "dfnd_1",
      organization: ORG.id,
      dateCreated: new Date(),
      dateUpdated: new Date(),
      experiment: "exp_1",
      phase: 0,
      snapshotId: "snp_main",
      completedAt: null,
      settings: { fdrHigh: 0.01, fdrSome: 0.05 },
      dimensions,
    });
  }

  const compute = () =>
    computeMissingDimensionFindingsForExposureDimensions(context, "dfnd_1");

  // Each dimension's stored status and the values its finding rows name
  async function readEntries() {
    const doc = await context.models.dimensionFindings.getById("dfnd_1");
    return Object.fromEntries(
      Object.entries(doc?.dimensions ?? {}).map(([id, entry]) => [
        id,
        {
          status: entry.status,
          values: (entry.findings ?? []).map((row) => row.value),
        },
      ]),
    );
  }

  const mockStats = (...dimensions: ExperimentReportResultDimension[][]) =>
    jest.mocked(analyzeExperimentResults).mockResolvedValue({
      results: dimensions.map((d) => ({
        unknownVariations: [],
        multipleExposures: 0,
        dimensions: d,
      })),
    });

  it("leaves unit dimensions and published exposure dimensions alone", async () => {
    await seed({
      dimensions: {
        "precomputed:country": { ...pending, status: "succeeded" },
        dim_unit: pending,
      },
    });

    await compute();

    expect(analyzeExperimentResults).not.toHaveBeenCalled();
    expect(await readEntries()).toEqual({
      "precomputed:country": { status: "succeeded", values: [] },
      dim_unit: { status: "pending", values: [] },
    });
  });

  it("leaves the entries pending when the Overall Results did not succeed", async () => {
    await seed({
      dimensions: { "precomputed:country": pending },
      snapshotStatus: "error",
    });

    await compute();

    expect(analyzeExperimentResults).not.toHaveBeenCalled();
    expect(await readEntries()).toEqual({
      "precomputed:country": { status: "pending", values: [] },
    });
  });

  it("analyzes the pending exposure dimensions in one call and publishes each", async () => {
    await seed({
      dimensions: {
        "precomputed:country": pending,
        "precomputed:browser": pending,
        dim_unit: pending,
      },
    });
    mockStats([value("US", [0.1, 0.2])], [value("Chrome", [0.3, 0.4])]);

    await compute();

    expect(analyzeExperimentResults).toHaveBeenCalledTimes(1);
    expect(
      jest.mocked(analyzeExperimentResults).mock.calls[0][0].analysisSettings,
    ).toEqual([
      { ...baseSettings, dimensions: ["precomputed:country"] },
      { ...baseSettings, dimensions: ["precomputed:browser"] },
    ]);
    expect(await readEntries()).toEqual({
      "precomputed:country": { status: "succeeded", values: ["US"] },
      "precomputed:browser": { status: "succeeded", values: ["Chrome"] },
      dim_unit: { status: "pending", values: [] },
    });
  });

  it("reads the stored analyses that succeeded and analyzes the rest", async () => {
    await seed({
      dimensions: {
        "precomputed:country": pending,
        "precomputed:browser": pending,
        "precomputed:device": pending,
        "precomputed:plan": pending,
      },
      stored: [
        analysis(["precomputed:country"], [value("US", [0.1, 0.2])]),
        // What a request from the app stores while it computes, or if it fails
        analysis(["precomputed:browser"], [], "running"),
        analysis(["precomputed:device"], [], "error"),
      ],
    });
    mockStats(
      [value("Chrome", [0.3, 0.4])],
      [value("Mobile", [0.3, 0.4])],
      [value("Pro", [0.3, 0.4])],
    );

    await compute();

    expect(
      jest.mocked(analyzeExperimentResults).mock.calls[0][0].analysisSettings,
    ).toEqual([
      { ...baseSettings, dimensions: ["precomputed:browser"] },
      { ...baseSettings, dimensions: ["precomputed:device"] },
      { ...baseSettings, dimensions: ["precomputed:plan"] },
    ]);
    expect(await readEntries()).toEqual({
      "precomputed:country": { status: "succeeded", values: ["US"] },
      "precomputed:browser": { status: "succeeded", values: ["Chrome"] },
      "precomputed:device": { status: "succeeded", values: ["Mobile"] },
      "precomputed:plan": { status: "succeeded", values: ["Pro"] },
    });
  });

  it("analyzes nothing when the pass stored every pending dimension", async () => {
    await seed({
      dimensions: { "precomputed:country": pending },
      stored: [analysis(["precomputed:country"], [value("US", [0.1, 0.2])])],
    });

    await compute();

    expect(analyzeExperimentResults).not.toHaveBeenCalled();
    expect(await readEntries()).toEqual({
      "precomputed:country": { status: "succeeded", values: ["US"] },
    });
  });

  it("marks the pending exposure dimensions failed when the analysis fails", async () => {
    await seed({
      dimensions: {
        "precomputed:country": pending,
        "precomputed:browser": { ...pending, status: "succeeded" },
        dim_unit: pending,
      },
    });
    jest
      .mocked(analyzeExperimentResults)
      .mockRejectedValue(new Error("Stats engine unavailable"));

    await expect(compute()).resolves.toBeUndefined();

    const doc = await context.models.dimensionFindings.getById("dfnd_1");
    expect(doc?.dimensions).toMatchObject({
      "precomputed:country": {
        status: "failed",
        snapshotId: "snp_main",
        error: FAILED_ERROR,
      },
      "precomputed:browser": { status: "succeeded" },
      dim_unit: { status: "pending" },
    });
  });

  // The database is the outside service that fails in these two
  it("does not throw when the failure cannot be stored", async () => {
    await seed({ dimensions: { "precomputed:country": pending } });
    jest
      .mocked(analyzeExperimentResults)
      .mockRejectedValue(new Error("Stats engine unavailable"));
    jest
      .spyOn(context.models.dimensionFindings, "markDimensionFindingsFailed")
      .mockRejectedValue(new Error("Mongo unavailable"));

    await expect(compute()).resolves.toBeUndefined();
  });

  it("does not throw when the findings cannot be read", async () => {
    await seed({ dimensions: { "precomputed:country": pending } });
    const getById = jest
      .spyOn(context.models.dimensionFindings, "getById")
      .mockRejectedValue(new Error("Mongo unavailable"));

    await expect(compute()).resolves.toBeUndefined();

    getById.mockRestore();
    expect(await readEntries()).toEqual({
      "precomputed:country": { status: "pending", values: [] },
    });
  });
});
