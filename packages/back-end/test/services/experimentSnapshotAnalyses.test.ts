import {
  ExperimentSnapshotAnalysis,
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotInterface,
  MetricForSnapshot,
  SnapshotMetric,
} from "shared/types/experiment-snapshot";
import {
  ExperimentHealthSettings,
  ExperimentInterface,
} from "shared/types/experiment";
import { ExperimentMetricInterface } from "shared/experiments";
import {
  analyzeExperimentResults,
  getClusterSwitchbackAnalysisParams,
  getMetricsAndQueryDataForStatsEngine,
  runSnapshotAnalyses,
} from "back-end/src/services/stats";
import {
  addOrUpdateSnapshotAnalysis,
  addOrUpdateSnapshotMultipleAnalysis,
} from "back-end/src/models/ExperimentSnapshotModel";
import { getQueryMap } from "back-end/src/queryRunners/QueryExecutor";
import {
  createSnapshotAnalyses,
  createSnapshotAnalysesBatched,
  createSnapshotAnalysis,
  toSnapshotApiInterface,
  safeFloatOrNull,
} from "back-end/src/services/experiments";
import { getFactTableMap } from "back-end/src/models/FactTableModel";
import {
  buildExperimentBulkResultId,
  toApiResultAnalysis,
  toExperimentSnapshotBulkResultsApiInterface,
} from "back-end/src/api/experiments/bulkResultSerialization";

jest.mock("back-end/src/services/stats", () => ({
  analyzeExperimentResults: jest.fn(),
  getClusterSwitchbackAnalysisParams: jest.fn(),
  getMetricsAndQueryDataForStatsEngine: jest.fn(),
  runSnapshotAnalyses: jest.fn(),
  writeSnapshotAnalyses: jest.fn(),
}));

jest.mock("back-end/src/models/FactTableModel", () => ({
  getFactTableMap: jest.fn(),
}));

jest.mock("back-end/src/queryRunners/QueryRunner", () => ({
  QueryRunner: class {},
}));

jest.mock("back-end/src/queryRunners/QueryExecutor", () => ({
  getQueryMap: jest.fn(),
}));

jest.mock("back-end/src/models/ExperimentSnapshotModel", () => ({
  addOrUpdateSnapshotAnalysis: jest.fn(),
  addOrUpdateSnapshotMultipleAnalysis: jest.fn(),
  createExperimentSnapshotModel: jest.fn(),
  getLatestSnapshotMultipleExperiments: jest.fn(),
  updateSnapshot: jest.fn(),
  updateSnapshotAnalysis: jest.fn(),
}));

const healthSettings: ExperimentHealthSettings = {
  decisionFrameworkEnabled: false,
  srmThreshold: 0.001,
  multipleExposureMinPercent: 0.01,
  clusterIssueMinPercent: 0.01,
  experimentMinLengthDays: 7,
};

function makeAnalysisSettings(
  overrides: Partial<ExperimentSnapshotAnalysisSettings> = {},
): ExperimentSnapshotAnalysisSettings {
  return {
    dimensions: ["precomputed:country"],
    statsEngine: "bayesian",
    regressionAdjusted: false,
    sequentialTesting: false,
    baselineVariationIndex: 0,
    differenceType: "relative",
    pValueCorrection: null,
    numGoalMetrics: 1,
    numGuardrailMetrics: 0,
    ...overrides,
  };
}

function makeSnapshot(): ExperimentSnapshotInterface {
  return {
    id: "snp_1",
    organization: "org_1",
    experiment: "exp_1",
    phase: 0,
    dimension: null,
    dateCreated: new Date("2025-01-02T00:00:00Z"),
    runStarted: null,
    status: "success",
    settings: {
      manual: false,
      dimensions: [{ id: "precomputed:country" }],
      metricSettings: [],
      goalMetrics: ["met_1"],
      secondaryMetrics: [],
      guardrailMetrics: [],
      activationMetric: null,
      defaultMetricPriorSettings: {
        override: false,
        proper: false,
        mean: 0,
        stddev: 1,
      },
      regressionAdjustmentEnabled: false,
      attributionModel: "firstExposure",
      experimentId: "exp_1",
      queryFilter: "",
      segment: "",
      skipPartialData: false,
      datasourceId: "ds_1",
      exposureQueryId: "eq_1",
      startDate: new Date("2025-01-01T00:00:00Z"),
      endDate: new Date("2025-01-02T00:00:00Z"),
      variations: [
        { id: "0", weight: 0.5 },
        { id: "1", weight: 0.5 },
      ],
    },
    type: "standard",
    queries: [{ status: "success" } as never],
    unknownVariations: [],
    multipleExposures: 0,
    analyses: [],
  };
}

function makeExperiment(): ExperimentInterface {
  return {
    id: "exp_1",
    organization: "org_1",
    trackingKey: "experiment-key",
    goalMetrics: [],
    secondaryMetrics: [],
    guardrailMetrics: [],
    phases: [
      {
        name: "Main",
        dateStarted: new Date("2025-01-01T00:00:00Z"),
        reason: "",
        coverage: 1,
        variationWeights: [0.5, 0.5],
      },
    ],
    variations: [
      { id: "0", name: "Control", key: "0" },
      { id: "1", name: "Variation", key: "1" },
    ],
  } as ExperimentInterface;
}

function makeSuccessAnalysis(
  settings: ExperimentSnapshotAnalysisSettings,
  results: ExperimentSnapshotAnalysis["results"] = [],
): ExperimentSnapshotAnalysis {
  return {
    analysisKey: `${settings.dimensions.join(",")}:${settings.differenceType}`,
    settings,
    dateCreated: new Date("2025-01-02T00:00:00Z"),
    status: "success",
    results,
  };
}

function makeSnapshotMetricData(
  overrides: Partial<SnapshotMetric> = {},
): SnapshotMetric {
  return { value: 10, cr: 0.5, users: 20, expected: 0.1, ...overrides };
}

// One result slice ("All") with the given per-variation metric data.
function makeOverallResult(
  metricId: string,
  perVariation: (SnapshotMetric | undefined)[],
): ExperimentSnapshotAnalysis["results"] {
  return [
    {
      name: "All",
      srm: 1,
      variations: perVariation.map((data) => ({
        users: data?.users ?? 0,
        metrics: data ? { [metricId]: data } : {},
      })),
    },
  ];
}

function makeMetricMap(
  entries: Record<string, string>,
): Map<string, ExperimentMetricInterface> {
  return new Map(
    Object.entries(entries).map(
      ([id, name]) => [id, { id, name } as ExperimentMetricInterface] as const,
    ),
  );
}

function makeComputedSettings(): NonNullable<
  MetricForSnapshot["computedSettings"]
> {
  return {
    windowSettings: {
      type: "conversion",
      delayValue: 2,
      delayUnit: "hours",
      windowValue: 72,
      windowUnit: "hours",
    },
    properPrior: true,
    properPriorMean: 0,
    properPriorStdDev: 0.3,
    regressionAdjustmentEnabled: true,
    regressionAdjustmentAvailable: true,
    regressionAdjustmentDays: 14,
    regressionAdjustmentReason: "",
    targetMDE: 0.05,
  };
}

describe("safeFloatOrNull", () => {
  it("preserves finite values, including zero", () => {
    expect(safeFloatOrNull(0)).toBe(0);
    expect(safeFloatOrNull(1.25)).toBe(1.25);
  });

  it("returns null for missing and non-finite values", () => {
    expect(safeFloatOrNull(undefined)).toBeNull();
    expect(safeFloatOrNull(Infinity)).toBeNull();
    expect(safeFloatOrNull(-Infinity)).toBeNull();
    expect(safeFloatOrNull(NaN)).toBeNull();
  });
});

describe("buildExperimentBulkResultId", () => {
  it("builds stable ids for overall and dimension result items", () => {
    expect(buildExperimentBulkResultId("snp_1", "")).toBe("snp_1:overall");
    expect(buildExperimentBulkResultId("snp_1", "precomputed:country")).toBe(
      "snp_1:dimension:precomputed%3Acountry",
    );
  });
});

describe("toApiResultAnalysis", () => {
  const data: SnapshotMetric = {
    value: 10,
    cr: 1,
    users: 10,
    expected: 0.25,
  };

  it("maps stats to effect and omits percentChange and risk", () => {
    const result = toApiResultAnalysis("bayesian", "relative", data);

    expect(result.effect).toBe(0.25);
    expect(result).not.toHaveProperty("percentChange");
    expect(result).not.toHaveProperty("risk");
  });

  it("returns null for missing and non-finite statistics", () => {
    const result = toApiResultAnalysis("frequentist", "absolute", {
      value: 5,
      cr: 0.5,
      users: 10,
      pValue: Infinity,
    });

    expect(result.effect).toBeNull();
    expect(result.pValue).toBeNull();
    expect(result.mean).toBeNull();
    expect(result.effectStandardError).toBeNull();
  });

  it("maps the uplift stddev to effectStandardError", () => {
    expect(
      toApiResultAnalysis("frequentist", "relative", {
        ...data,
        uplift: { dist: "normal", mean: 0.25, stddev: 0.04 },
      }).effectStandardError,
    ).toBe(0.04);
  });

  it("passes the stored denominator through unchanged", () => {
    expect(
      toApiResultAnalysis("bayesian", "relative", {
        value: 5,
        cr: 0.5,
        users: 10,
        denominator: 40,
      }).denominator,
    ).toBe(40);

    expect(
      toApiResultAnalysis("bayesian", "relative", {
        value: 5,
        cr: 0.5,
        users: 10,
        denominator: 0,
      }).denominator,
    ).toBe(0);

    expect(
      toApiResultAnalysis("bayesian", "relative", {
        value: 5,
        cr: 0.5,
        users: 10,
      }).denominator,
    ).toBeNull();
  });
});

describe("toSnapshotApiInterface (legacy contract)", () => {
  it("keeps the legacy shape: no bulk-only fields, current-experiment settings", () => {
    const snapshot = makeSnapshot();
    snapshot.analyses = [
      makeSuccessAnalysis(
        makeAnalysisSettings({ dimensions: [""] }),
        makeOverallResult("met_1", [
          makeSnapshotMetricData(),
          makeSnapshotMetricData(),
        ]),
      ),
    ];

    const result = toSnapshotApiInterface(
      makeExperiment(),
      snapshot,
      new Map(),
      [],
    );

    // Legacy dimension descriptor has no `precomputed` flag.
    expect(result.dimension).toEqual({ type: "none" });
    // Bulk-only metadata must not appear on the legacy payload.
    expect(result).not.toHaveProperty("snapshotId");
    expect(result).not.toHaveProperty("dateCreated");
    expect(result).not.toHaveProperty("type");
    // Settings still come from the current experiment (tracking key).
    expect(result.settings.experimentId).toBe("experiment-key");
    // Variation id is the current internal id.
    expect(result.results[0].metrics[0].variations[0].variationId).toBe("0");
  });

  it("describes the experiment's current assignment query, not the snapshot's", () => {
    const snapshot = makeSnapshot();
    snapshot.settings = {
      ...snapshot.settings,
      exposureQueryId: "eq_old",
      exposureQueryIdentifierType: "user_id",
    };
    const experiment = {
      ...makeExperiment(),
      exposureQueryId: "eq_new",
      exposureQueryIdentifierType: "anonymous_id",
    };

    const { settings } = toSnapshotApiInterface(
      experiment,
      snapshot,
      new Map(),
      [],
    );

    expect(settings.assignmentQuery).toEqual({
      id: "eq_new",
      identifierType: "anonymous_id",
    });
    expect(settings.assignmentQueryId).toBe("eq_new");
  });

  it("dates a new-metrics update's results by its base update, not its own run", () => {
    const refresh = makeSnapshot();
    const dataEnd = new Date("2025-01-02T00:00:00.000Z");
    const baseRanAt = new Date("2025-01-02T00:05:00.000Z");
    const baseRunStarted = new Date("2025-01-02T00:05:00.130Z");
    const ranAt = new Date("2025-01-05T09:30:00.000Z");
    Object.assign(refresh, {
      dateCreated: ranAt,
      runStarted: ranAt,
      settings: { ...refresh.settings, endDate: dataEnd },
      updateScope: {
        kind: "new_metrics" as const,
        parentSnapshotId: "snp_base",
        queriedMetricIds: ["met_1"],
        base: {
          dateCreated: baseRanAt,
          runStarted: baseRunStarted,
          cutoffDate: dataEnd,
        },
      },
    });
    const fullRun = { ...refresh, updateScope: undefined };

    const toDates = (snapshot: typeof refresh) => {
      const { dateEnd, dateUpdated } = toSnapshotApiInterface(
        makeExperiment(),
        snapshot,
        new Map(),
        [],
      );
      return { dateEnd, dateUpdated };
    };

    expect(toDates(refresh)).toEqual({
      dateEnd: baseRunStarted.toISOString(),
      dateUpdated: baseRanAt.toISOString(),
    });
    expect(toDates(fullRun)).toEqual({
      dateEnd: ranAt.toISOString(),
      dateUpdated: ranAt.toISOString(),
    });
  });

  it("emits 0 (not null) for missing statistics to preserve its contract", () => {
    const snapshot = makeSnapshot();
    snapshot.analyses = [
      makeSuccessAnalysis(
        makeAnalysisSettings({ dimensions: [""] }),
        makeOverallResult("met_1", [
          { value: 5, cr: 0.5, users: 10 } as SnapshotMetric,
        ]),
      ),
    ];

    const result = toSnapshotApiInterface(
      makeExperiment(),
      snapshot,
      new Map(),
      [],
    );
    const analysis = result.results[0].metrics[0].variations[0].analyses[0];

    expect(analysis.percentChange).toBe(0);
    expect(analysis.pValue).toBe(0);
    expect(analysis.effectStandardError).toBe(0);
  });

  it("returns the effect standard error from the stored uplift distribution", () => {
    const snapshot = makeSnapshot();
    snapshot.analyses = [
      makeSuccessAnalysis(
        makeAnalysisSettings({ dimensions: [""] }),
        makeOverallResult("met_1", [
          makeSnapshotMetricData(),
          makeSnapshotMetricData({
            uplift: { dist: "normal", mean: 0.1, stddev: 0.02 },
          }),
        ]),
      ),
    ];

    const result = toSnapshotApiInterface(
      makeExperiment(),
      snapshot,
      new Map(),
      [],
    );

    expect(
      result.results[0].metrics[0].variations[1].analyses[0]
        .effectStandardError,
    ).toBe(0.02);
  });
});

describe("toSnapshotApiInterface variation labels", () => {
  // Column 0 holds the data of key "0", column 1 the data of key "1".
  const makeTwoColumnSnapshot = () => {
    const snapshot = makeSnapshot();
    snapshot.analyses = [
      makeSuccessAnalysis(
        makeAnalysisSettings({ dimensions: [""] }),
        makeOverallResult("met_1", [
          makeSnapshotMetricData({ value: 100 }),
          makeSnapshotMetricData({ value: 200 }),
        ]),
      ),
    ];
    return snapshot;
  };
  const reorderedExperiment = (): ExperimentInterface => ({
    ...makeExperiment(),
    variations: [
      { id: "var_b", name: "B", key: "1", screenshots: [] },
      { id: "var_a", name: "A", key: "0", screenshots: [] },
    ],
  });
  const toLabels = (
    experiment: ExperimentInterface,
    snapshot: ExperimentSnapshotInterface,
  ) =>
    toSnapshotApiInterface(
      experiment,
      snapshot,
      new Map(),
      [],
    ).results[0].metrics[0].variations.map((v) => ({
      variationId: v.variationId,
      variationName: v.variationName,
      numerator: v.analyses[0].numerator,
    }));

  it("labels each column by its snapshot key after variations are reordered", () => {
    expect(toLabels(reorderedExperiment(), makeTwoColumnSnapshot())).toEqual([
      { variationId: "var_a", variationName: "A", numerator: 100 },
      { variationId: "var_b", variationName: "B", numerator: 200 },
    ]);
  });

  it("leaves the result of a removed variation unlabelled", () => {
    const snapshot = makeSnapshot();
    snapshot.settings = {
      ...snapshot.settings,
      variations: [
        { id: "0", weight: 0.34 },
        { id: "1", weight: 0.33 },
        { id: "2", weight: 0.33 },
      ],
    };
    snapshot.analyses = [
      makeSuccessAnalysis(
        makeAnalysisSettings({ dimensions: [""] }),
        makeOverallResult("met_1", [
          makeSnapshotMetricData({ value: 100 }),
          makeSnapshotMetricData({ value: 200 }),
          makeSnapshotMetricData({ value: 300 }),
        ]),
      ),
    ];
    const experiment: ExperimentInterface = {
      ...makeExperiment(),
      variations: [
        { id: "var_b", name: "B", key: "1", screenshots: [] },
        { id: "var_c", name: "C", key: "2", screenshots: [] },
      ],
    };

    expect(toLabels(experiment, snapshot)).toEqual([
      { variationId: undefined, variationName: undefined, numerator: 100 },
      { variationId: "var_b", variationName: "B", numerator: 200 },
      { variationId: "var_c", variationName: "C", numerator: 300 },
    ]);
  });

  it("labels by position a snapshot saved before variation keys were", () => {
    // What migrateSnapshot gives such a snapshot: positions, not keys.
    const snapshot = makeTwoColumnSnapshot();
    snapshot.settings = {
      ...snapshot.settings,
      variations: [
        { id: "0", weight: 0 },
        { id: "1", weight: 0 },
      ],
    };
    const experiment: ExperimentInterface = {
      ...makeExperiment(),
      variations: [
        { id: "var_a", name: "A", key: "1", screenshots: [] },
        { id: "var_b", name: "B", key: "2", screenshots: [] },
      ],
    };

    expect(toLabels(experiment, snapshot)).toEqual([
      { variationId: "var_a", variationName: "A", numerator: 100 },
      { variationId: "var_b", variationName: "B", numerator: 200 },
    ]);
  });

  it("labels columns by position when the snapshot has no variation keys", () => {
    const snapshot = makeTwoColumnSnapshot();
    snapshot.settings = { ...snapshot.settings, variations: [] };

    expect(toLabels(reorderedExperiment(), snapshot)).toEqual([
      { variationId: "var_b", variationName: "B", numerator: 100 },
      { variationId: "var_a", variationName: "A", numerator: 200 },
    ]);
  });
});

describe("toExperimentSnapshotBulkResultsApiInterface", () => {
  it("repeats the snapshot-wide health fields on every item", () => {
    const snapshot = makeSnapshot();
    snapshot.unknownVariations = ["2"];
    snapshot.analyses = [
      makeSuccessAnalysis(makeAnalysisSettings({ dimensions: [""] })),
      makeSuccessAnalysis(makeAnalysisSettings()),
    ];

    const results = toExperimentSnapshotBulkResultsApiInterface(
      makeExperiment(),
      snapshot,
      new Map(),
      [],
      healthSettings,
    );

    expect(results.map((r) => r.health.unknownVariations)).toEqual([
      ["2"],
      ["2"],
    ]);
  });

  it("uses a unique dimension result id while preserving snapshotId", () => {
    const snapshot = makeSnapshot();
    snapshot.analyses = [makeSuccessAnalysis(makeAnalysisSettings())];

    const [result] = toExperimentSnapshotBulkResultsApiInterface(
      makeExperiment(),
      snapshot,
      new Map(),
      [],
      healthSettings,
    );

    expect(result.id).toBe("snp_1:dimension:precomputed%3Acountry");
    expect(result.snapshotId).toBe(snapshot.id);
  });

  it("sources settings, dates, and metric lists from the snapshot, not the experiment", () => {
    const snapshot = makeSnapshot();
    snapshot.settings.metricSettings = [
      { id: "met_1", computedSettings: makeComputedSettings() },
    ];
    snapshot.analyses = [
      makeSuccessAnalysis(
        makeAnalysisSettings({ dimensions: [""], regressionAdjusted: true }),
        makeOverallResult("met_1", [
          makeSnapshotMetricData(),
          makeSnapshotMetricData(),
        ]),
      ),
    ];

    // Drift the current experiment away from the snapshot.
    const experiment = makeExperiment();
    experiment.trackingKey = "renamed-key";
    experiment.datasource = "ds_current";
    experiment.goalMetrics = ["met_current"];
    experiment.phases[0].dateStarted = new Date("2024-06-01T00:00:00Z");

    const [result] = toExperimentSnapshotBulkResultsApiInterface(
      experiment,
      snapshot,
      makeMetricMap({ met_1: "Revenue" }),
      [],
      healthSettings,
    );

    expect(result.settings.experimentId).toBe("exp_1");
    expect(result.settings.datasourceId).toBe("ds_1");
    expect(result.settings.assignmentQueryId).toBe("eq_1");
    // Metric list comes from snapshot.settings.goalMetrics.
    expect(result.settings.goals.map((g) => g.metricId)).toEqual(["met_1"]);
    // Analysis window is the snapshot window, not the current phase.
    expect(result.dateStart).toBe(snapshot.settings.startDate.toISOString());
    // Per-analysis flag comes from the stored analysis.
    expect(result.settings.regressionAdjustmentEnabled).toBe(true);
    // Best-effort current display name resolved by id.
    expect(result.results[0].metrics[0].metricName).toBe("Revenue");
  });

  it("exposes snapshot effective metric settings when stored", () => {
    const snapshot = makeSnapshot();
    snapshot.settings.metricSettings = [
      { id: "met_1", computedSettings: makeComputedSettings() },
    ];
    snapshot.analyses = [
      makeSuccessAnalysis(makeAnalysisSettings({ dimensions: [""] })),
    ];

    const [result] = toExperimentSnapshotBulkResultsApiInterface(
      makeExperiment(),
      snapshot,
      new Map(),
      [],
      healthSettings,
    );

    expect(result.settings.goals[0].effectiveSettings).toEqual({
      windowType: "conversion",
      windowValue: 72,
      windowUnit: "hours",
      delayValue: 2,
      delayUnit: "hours",
      properPrior: true,
      properPriorMean: 0,
      properPriorStdDev: 0.3,
      regressionAdjustmentEnabled: true,
      regressionAdjustmentDays: 14,
      targetMDE: 0.05,
    });
  });

  it("omits effectiveSettings for legacy snapshots without computed settings", () => {
    const snapshot = makeSnapshot();
    snapshot.settings.metricSettings = [];
    snapshot.analyses = [
      makeSuccessAnalysis(makeAnalysisSettings({ dimensions: [""] })),
    ];

    const [result] = toExperimentSnapshotBulkResultsApiInterface(
      makeExperiment(),
      snapshot,
      new Map(),
      [],
      healthSettings,
    );

    expect(result.settings.goals[0]).toEqual({ metricId: "met_1" });
  });

  it("resolves variation id/name by snapshot key, keeping index authoritative", () => {
    const snapshot = makeSnapshot();
    // Snapshot stored warehouse keys that differ from internal ids.
    snapshot.settings.variations = [
      { id: "control", weight: 0.5 },
      { id: "treatment", weight: 0.5 },
    ];
    snapshot.analyses = [
      makeSuccessAnalysis(
        makeAnalysisSettings({ dimensions: [""] }),
        makeOverallResult("met_1", [
          makeSnapshotMetricData(),
          makeSnapshotMetricData(),
        ]),
      ),
    ];

    const experiment = makeExperiment();
    experiment.variations = [
      { id: "var_abc", name: "Control", key: "control" },
      { id: "var_def", name: "Treatment", key: "treatment" },
    ] as ExperimentInterface["variations"];

    const [result] = toExperimentSnapshotBulkResultsApiInterface(
      experiment,
      snapshot,
      new Map(),
      [],
      healthSettings,
    );

    const variations = result.results[0].metrics[0].variations;
    expect(variations[0]).toEqual(
      expect.objectContaining({
        variationIndex: 0,
        variationKey: "control",
        variationId: "var_abc",
        variationName: "Control",
      }),
    );
    expect(variations[1]).toEqual(
      expect.objectContaining({
        variationIndex: 1,
        variationKey: "treatment",
        variationId: "var_def",
      }),
    );
  });

  it("omits variationId/name when the snapshot key no longer matches a variation", () => {
    const snapshot = makeSnapshot();
    snapshot.settings.variations = [
      { id: "gone", weight: 0.5 },
      { id: "1", weight: 0.5 },
    ];
    snapshot.analyses = [
      makeSuccessAnalysis(
        makeAnalysisSettings({ dimensions: [""] }),
        makeOverallResult("met_1", [
          makeSnapshotMetricData(),
          makeSnapshotMetricData(),
        ]),
      ),
    ];

    const [result] = toExperimentSnapshotBulkResultsApiInterface(
      makeExperiment(),
      snapshot,
      new Map(),
      [],
      healthSettings,
    );

    const [removed, kept] = result.results[0].metrics[0].variations;
    expect(removed.variationKey).toBe("gone");
    expect(removed).not.toHaveProperty("variationId");
    expect(removed).not.toHaveProperty("variationName");
    expect(kept.variationId).toBe("1");
  });

  it("expands multiple dimensions into unique items and folds difference types", () => {
    const snapshot = makeSnapshot();
    const relativeOverall = makeAnalysisSettings({ dimensions: [""] });
    const absoluteOverall = makeAnalysisSettings({
      dimensions: [""],
      differenceType: "absolute",
    });
    const relativeDim = makeAnalysisSettings({
      dimensions: ["precomputed:country"],
    });
    snapshot.settings.precomputedUnitDimensionIds = [];
    snapshot.analyses = [
      makeSuccessAnalysis(
        relativeOverall,
        makeOverallResult("met_1", [makeSnapshotMetricData()]),
      ),
      makeSuccessAnalysis(
        absoluteOverall,
        makeOverallResult("met_1", [makeSnapshotMetricData()]),
      ),
      makeSuccessAnalysis(
        relativeDim,
        makeOverallResult("met_1", [makeSnapshotMetricData()]),
      ),
    ];

    const results = toExperimentSnapshotBulkResultsApiInterface(
      makeExperiment(),
      snapshot,
      new Map(),
      [],
      healthSettings,
    );

    // One item per dimension, each with a unique id.
    expect(results.map((r) => r.id)).toEqual([
      "snp_1:overall",
      "snp_1:dimension:precomputed%3Acountry",
    ]);
    // The overall item folds relative + absolute into the analyses array.
    const overallAnalyses =
      results[0].results[0].metrics[0].variations[0].analyses;
    expect(overallAnalyses.map((a) => a.differenceType)).toEqual([
      "relative",
      "absolute",
    ]);
  });

  it("falls back to phase dates for legacy snapshots without settings dates", () => {
    const snapshot = makeSnapshot();
    // Simulate a legacy snapshot missing stored window dates.
    (snapshot.settings as { startDate?: Date }).startDate = undefined;
    (snapshot.settings as { endDate?: Date }).endDate = undefined;
    snapshot.analyses = [
      makeSuccessAnalysis(makeAnalysisSettings({ dimensions: [""] })),
    ];

    const [result] = toExperimentSnapshotBulkResultsApiInterface(
      makeExperiment(),
      snapshot,
      new Map(),
      [],
      healthSettings,
    );

    expect(result.dateStart).toBe(
      new Date("2025-01-01T00:00:00Z").toISOString(),
    );
  });
});

describe("createSnapshotAnalysesBatched", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getQueryMap as jest.Mock).mockResolvedValue(new Map());
  });

  it("writes errored final analyses when the stats engine fails", async () => {
    const analysisSettingsList = [
      makeAnalysisSettings({ differenceType: "relative" }),
      makeAnalysisSettings({ differenceType: "absolute" }),
    ];
    (analyzeExperimentResults as jest.Mock).mockRejectedValue(
      new Error("stats failed"),
    );

    const analyses = await createSnapshotAnalysesBatched(
      { org: { id: "org_1" } } as never,
      {
        experiment: makeExperiment(),
        snapshot: makeSnapshot(),
        metricMap: new Map(),
        analysisSettingsList,
      },
    );

    expect(addOrUpdateSnapshotAnalysis).not.toHaveBeenCalled();
    expect(addOrUpdateSnapshotMultipleAnalysis).toHaveBeenCalledWith({
      context: { org: { id: "org_1" } },
      id: "snp_1",
      analyses: [
        expect.objectContaining({
          settings: analysisSettingsList[0],
          results: [],
          status: "error",
          error: "stats failed",
        }),
        expect.objectContaining({
          settings: analysisSettingsList[1],
          results: [],
          status: "error",
          error: "stats failed",
        }),
      ],
    });
    expect(analyses).toEqual([
      expect.objectContaining({
        settings: analysisSettingsList[0],
        status: "error",
        error: "stats failed",
      }),
      expect.objectContaining({
        settings: analysisSettingsList[1],
        status: "error",
        error: "stats failed",
      }),
    ]);
  });

  it("forwards the raw query map to analyzeExperimentResults for per-dimension routing", async () => {
    const parentQuery = { id: "qry_parent" };
    const unitQuery = { id: "qry_unit_country" };
    (getQueryMap as jest.Mock).mockResolvedValue(
      new Map([
        ["met_1", parentQuery],
        ["unitdim:dim_country:met_1", unitQuery],
      ]),
    );
    (analyzeExperimentResults as jest.Mock).mockResolvedValue({
      results: [{ dimensions: [{ name: "US", variations: [] }] }],
    });

    const analysisSettingsList = [
      makeAnalysisSettings({
        differenceType: "relative",
        dimensions: ["dim_country"],
      }),
    ];
    const analyses = await createSnapshotAnalysesBatched(
      { org: { id: "org_1" } } as never,
      {
        experiment: makeExperiment(),
        snapshot: {
          ...makeSnapshot(),
          settings: {
            ...makeSnapshot().settings,
            precomputedUnitDimensionIds: ["dim_country"],
          },
        },
        metricMap: new Map(),
        analysisSettingsList,
      },
    );

    // getQueryMapForAnalysis no longer pre-routes; the raw map is handed to
    // analyzeExperimentResults, which owns the per-dimension selection.
    const queryData = (analyzeExperimentResults as jest.Mock).mock.calls[0][0]
      .queryData as Map<string, unknown>;
    expect(Array.from(queryData.keys())).toEqual([
      "met_1",
      "unitdim:dim_country:met_1",
    ]);
    expect(queryData.get("met_1")).toBe(parentQuery);
    expect(queryData.get("unitdim:dim_country:met_1")).toBe(unitQuery);
    expect(analyses[0]).toEqual(
      expect.objectContaining({
        settings: analysisSettingsList[0],
        status: "success",
        results: [{ name: "US", variations: [] }],
      }),
    );
  });
});

describe("createSnapshotAnalysis", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("forwards the raw query map to analyzeExperimentResults for lazy analyses", async () => {
    const parentQuery = { id: "qry_parent" };
    const unitQuery = { id: "qry_unit_country" };
    (getQueryMap as jest.Mock).mockResolvedValue(
      new Map([
        ["met_1", parentQuery],
        ["unitdim:dim_country:met_1", unitQuery],
      ]),
    );
    (analyzeExperimentResults as jest.Mock).mockResolvedValue({
      results: [{ dimensions: [] }],
    });

    await createSnapshotAnalysis({ org: { id: "org_1" } } as never, {
      experiment: makeExperiment(),
      snapshot: {
        ...makeSnapshot(),
        settings: {
          ...makeSnapshot().settings,
          precomputedUnitDimensionIds: ["dim_country"],
        },
      },
      metricMap: new Map(),
      analysisSettings: makeAnalysisSettings({
        dimensions: ["dim_country"],
      }),
    });

    // getQueryMapForAnalysis no longer pre-routes; the raw map is handed to
    // analyzeExperimentResults, which owns the per-dimension selection.
    const queryData = (analyzeExperimentResults as jest.Mock).mock.calls[0][0]
      .queryData as Map<string, unknown>;
    expect(Array.from(queryData.keys())).toEqual([
      "met_1",
      "unitdim:dim_country:met_1",
    ]);
    expect(queryData.get("met_1")).toBe(parentQuery);
    expect(queryData.get("unitdim:dim_country:met_1")).toBe(unitQuery);
  });
});

describe("createSnapshotAnalyses (bulk)", () => {
  // The bulk builder derives its cluster/switchback stats-engine arguments the
  // same way as analyzeExperimentResults; both must route through
  // getClusterSwitchbackAnalysisParams. If the bulk builder omitted them, a
  // switchback snapshot would reach the engine with a zero period length and
  // zero burn proportions and its scaled results would fail.
  const switchbackParams = {
    isClusterExperiment: true,
    isSwitchback: true,
    switchbackBurnInProp: 1 / 24,
    switchbackBurnOutProp: 1 / 24,
    switchbackPeriodLengthDays: 1,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (getQueryMap as jest.Mock).mockResolvedValue(new Map());
    (getFactTableMap as jest.Mock).mockResolvedValue(new Map());
    (getMetricsAndQueryDataForStatsEngine as jest.Mock).mockReturnValue({
      queryResults: [],
      metricSettings: [],
      unknownVariations: [],
    });
    (getClusterSwitchbackAnalysisParams as jest.Mock).mockReturnValue(
      switchbackParams,
    );
    (runSnapshotAnalyses as jest.Mock).mockResolvedValue([]);
  });

  it("forwards the snapshot's cluster/switchback params to the stats engine", async () => {
    const snapshot = makeSnapshot();
    snapshot.settings = {
      ...snapshot.settings,
      isClusterExperiment: true,
      switchbackSettings: {
        periodHours: 24,
        burnInHours: 1,
        burnOutHours: 1,
      },
    } as ExperimentSnapshotInterface["settings"];

    const context = {
      org: { id: "org_1" },
      models: { metricGroups: { getAll: jest.fn().mockResolvedValue([]) } },
    } as never;

    await createSnapshotAnalyses(
      [
        {
          experiment: makeExperiment(),
          snapshot,
          analysisSettings: makeAnalysisSettings(),
          metricMap: new Map(),
        },
      ],
      context,
    );

    // The builder must derive the params from the snapshot's own settings.
    expect(getClusterSwitchbackAnalysisParams).toHaveBeenCalledWith(
      snapshot.settings,
    );

    // ...and forward them to the stats engine request.
    const engineParams = (runSnapshotAnalyses as jest.Mock).mock.calls[0][0];
    expect(engineParams).toHaveLength(1);
    expect(engineParams[0]).toEqual(expect.objectContaining(switchbackParams));
  });
});
