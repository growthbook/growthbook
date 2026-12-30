import {
  computePowerCalculationResults,
  getAttachedTargetMDEOverrides,
  getAttachedTargetMDEs,
  getDetachedTargetMDEOverrides,
  getEffectiveNumberOfVariations,
  getPowerSyncStatus,
  mergePowerCalculationOverrides,
  PowerCalculationSettings,
  resolvePowerPopulation,
  powerMetricWeeks,
  toPowerCalculationParams,
} from "../src/power";
import {
  createPowerCalculationBodyValidator,
  powerCalculationPopulationValidator,
  powerCalculationValidator,
} from "../src/validators/power-calculation";

const metricBase = {
  effectSize: 0.05,
  overrideMetricLevelSettings: false,
  overridePriorLiftMean: 0,
  overridePriorLiftStandardDeviation: 0.3,
  overrideProper: false,
  metricPriorLiftMean: 0,
  metricPriorLiftStandardDeviation: 0.3,
  metricProper: false,
};

const settings = (
  overrides: Partial<PowerCalculationSettings> = {},
): PowerCalculationSettings => ({
  population: {
    type: "factTable",
    factTableId: "ftb_1",
    userIdType: "user_id",
    rowFilters: [],
  },
  datasourceId: "ds_1",
  populationDataId: "popdat_1",
  metrics: {
    met_rev: { ...metricBase, name: "Revenue", type: "mean" },
    met_conv: { ...metricBase, name: "Conversion", type: "binomial" },
  },
  variationWeights: [0.5, 0.5],
  coverage: 1,
  overrides: {},
  statsEngineSettings: { type: "frequentist", sequentialTesting: false },
  alpha: 0.05,
  measured: {
    usersPerWeek: 10000,
    metrics: {
      met_rev: { mean: 10, standardDeviation: 20 },
      met_conv: { conversionRate: 0.1 },
    },
  },
  ...overrides,
});

describe("power calculation validators", () => {
  it.each([
    [{ type: "manual" }],
    [
      {
        type: "factTable",
        factTableId: "ftb_1",
        userIdType: "user_id",
        rowFilters: [{ operator: "=", column: "country", values: ["US"] }],
      },
    ],
    [
      {
        type: "exposureQuery",
        exposureQueryId: "user_id",
        userIdType: "user_id",
      },
    ],
    [
      {
        type: "exposureQuery",
        exposureQueryId: "user_id",
        userIdType: "user_id",
        trackingKey: "checkout-v2",
      },
    ],
    [{ type: "population", populationId: "pop_1", userIdType: "user_id" }],
  ])("round-trips population %j", (population) => {
    expect(powerCalculationPopulationValidator.parse(population)).toEqual(
      population,
    );
  });

  it("does not accept raw SQL as a row filter", () => {
    expect(
      powerCalculationPopulationValidator.safeParse({
        type: "factTable",
        factTableId: "ftb_1",
        userIdType: "user_id",
        rowFilters: [{ operator: "sql_expr", values: ["1 = 1"] }],
      }).success,
    ).toBe(false);
    expect(
      powerCalculationPopulationValidator.safeParse({
        type: "factTable",
        factTableId: "ftb_1",
        userIdType: "user_id",
        rowFilters: [{ operator: "=", values: ["US"] }],
      }).success,
    ).toBe(false);
  });

  it("rejects fields from another population type", () => {
    expect(
      powerCalculationPopulationValidator.safeParse({
        type: "manual",
        factTableId: "ftb_1",
      }).success,
    ).toBe(false);
  });

  it("round-trips a stored calculation", () => {
    const doc = {
      id: "powcalc_1",
      organization: "org_1",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      experimentId: "exp_1",
      status: "success",
      ...settings(),
    };
    expect(powerCalculationValidator.parse(doc)).toEqual(doc);
  });

  it("does not accept stats settings in a create body", () => {
    expect(
      createPowerCalculationBodyValidator.safeParse({
        population: { type: "manual" },
        alpha: 0.5,
      }).success,
    ).toBe(false);
  });
});

describe("toPowerCalculationParams", () => {
  it("matches the inputs the calculator builds today for an even split", () => {
    const params = toPowerCalculationParams(settings());
    expect(params.nVariations).toBe(2);
    expect(params.usersPerWeek).toBe(10000);
    expect(params.nWeeks).toBe(9);
    expect(params.targetPower).toBe(0.8);
    expect(params.metrics.met_rev).toMatchObject({
      type: "mean",
      mean: 10,
      standardDeviation: 20,
    });
    expect(params.metrics.met_conv).toMatchObject({
      type: "binomial",
      conversionRate: 0.1,
    });
    expect(params.metricValuesData).toEqual({
      source: "factTable",
      identifierType: "user_id",
      datasource: "ds_1",
      populationId: "popdat_1",
    });
    expect(params.customizedMetrics).toBe(false);
  });

  it.each([
    [[0.3, 0.7], 1 / 0.3],
    [[0.95, 0.05], 20],
    [[1 / 3, 1 / 3, 1 / 3], 3],
    [[50, 50], 2],
  ])("sizes arms by the smallest weight %j", (weights, expected) => {
    expect(getEffectiveNumberOfVariations(weights)).toBeCloseTo(expected, 10);
  });

  it("gives a lopsided split the power of its smallest arm", () => {
    const lopsided = computePowerCalculationResults(
      settings({ variationWeights: [0.95, 0.05] }),
    );
    const twentyArms = powerMetricWeeks({
      ...toPowerCalculationParams(settings()),
      nVariations: 20,
    });
    expect(lopsided).toEqual(twentyArms);
  });

  it("applies coverage to traffic", () => {
    expect(
      toPowerCalculationParams(settings({ coverage: 0.25 })).usersPerWeek,
    ).toBe(2500);
  });

  it("lets overrides win over measured values", () => {
    const params = toPowerCalculationParams(
      settings({
        overrides: {
          usersPerWeek: 4000,
          metrics: { met_conv: { conversionRate: 0.2 } },
        },
      }),
    );
    expect(params.usersPerWeek).toBe(4000);
    expect(params.metrics.met_conv).toMatchObject({ conversionRate: 0.2 });
    expect(params.metrics.met_rev).toMatchObject({ mean: 10 });
    expect(params.customizedMetrics).toBe(true);
  });

  it("reports an error instead of computing with missing values", () => {
    expect(
      computePowerCalculationResults(settings({ measured: undefined })).type,
    ).toBe("error");
    expect(computePowerCalculationResults(settings({ metrics: {} })).type).toBe(
      "error",
    );
    expect(computePowerCalculationResults(settings()).type).toBe("success");
  });

  describe("error messages", () => {
    const description = (s: PowerCalculationSettings) => {
      const result = computePowerCalculationResults(s);
      return result.type === "error" ? result.description : "";
    };

    it("names a metric that had no data for the population", () => {
      const message = description(
        settings({
          measured: {
            usersPerWeek: 10000,
            metrics: {
              met_rev: { mean: 0, standardDeviation: 0 },
              met_conv: { conversionRate: 0.1 },
            },
          },
        }),
      );
      expect(message).toMatch(/"Revenue" has no data/);
      expect(message).toMatch(/remove it from the goal metrics/);
      expect(message).not.toMatch(/Conversion/);
    });

    it("treats a zero conversion rate as no data", () => {
      expect(
        description(
          settings({
            measured: {
              usersPerWeek: 10000,
              metrics: {
                met_rev: { mean: 10, standardDeviation: 20 },
                met_conv: { conversionRate: 0 },
              },
            },
          }),
        ),
      ).toMatch(/"Conversion" has no data/);
    });

    it("names the field when a metric has data but one value is out of range", () => {
      expect(
        description(
          settings({
            overrides: { metrics: { met_rev: { standardDeviation: 0 } } },
          }),
        ),
      ).toBe('"Revenue": standard deviation must be greater than 0.');
      expect(
        description(
          settings({
            metrics: {
              met_rev: {
                ...metricBase,
                effectSize: 0,
                name: "Revenue",
                type: "mean",
              },
              met_conv: { ...metricBase, name: "Conversion", type: "binomial" },
            },
          }),
        ),
      ).toBe('"Revenue": expected effect size must be greater than 0.');
    });

    it("says when the population has no users", () => {
      expect(
        description(settings({ measured: { usersPerWeek: 0, metrics: {} } })),
      ).toMatch(/^No users were found for this population/);
    });
  });
});

describe("mergePowerCalculationOverrides", () => {
  it("sets, keeps and clears values", () => {
    expect(
      mergePowerCalculationOverrides(
        {
          usersPerWeek: 100,
          metrics: {
            a: { mean: 1, standardDeviation: 2 },
            b: { conversionRate: 0.1 },
            c: { conversionRate: 0.3 },
          },
        },
        {
          usersPerWeek: null,
          metrics: {
            a: { mean: null, standardDeviation: 3 },
            b: { conversionRate: null },
            c: null,
            d: { mean: 5 },
          },
        },
      ),
    ).toEqual({
      metrics: { a: { standardDeviation: 3 }, d: { mean: 5 } },
    });
  });
});

describe("getPowerSyncStatus", () => {
  const experiment = {
    goalMetricIds: ["met_rev", "met_conv"],
    variationWeights: [0.5, 0.5],
    coverage: 1,
    targetMDEOverrides: [] as { id: string; targetMDE?: number }[],
  };

  it("lists the target MDEs Attach would write", () => {
    const status = getPowerSyncStatus(settings(), experiment);
    expect(status.stale).toBe(false);
    expect(status.attached).toBe(false);
    expect(status.targetMDEChanges).toEqual([
      { metricId: "met_rev", next: 0.05 },
      { metricId: "met_conv", next: 0.05 },
    ]);
  });

  it("is attached once every override matches", () => {
    const status = getPowerSyncStatus(settings(), {
      ...experiment,
      targetMDEOverrides: [
        { id: "met_rev", targetMDE: 0.05 },
        { id: "met_conv", targetMDE: 0.05 },
        { id: "met_other", targetMDE: 0.2 },
      ],
    });
    expect(status.attached).toBe(true);
    expect(status.targetMDEChanges).toEqual([]);
  });

  it("goes stale when goal metrics change", () => {
    const status = getPowerSyncStatus(settings(), {
      ...experiment,
      goalMetricIds: ["met_rev", "met_new"],
    });
    expect(status.stale).toBe(true);
    expect(status.missingMetricIds).toEqual(["met_new"]);
    expect(status.extraMetricIds).toEqual(["met_conv"]);
    expect(status.targetMDEChanges.map((c) => c.metricId)).toEqual(["met_rev"]);
  });

  it("flags weights, variation count and coverage without going stale", () => {
    const weights = getPowerSyncStatus(
      settings({ variationWeights: [0.3, 0.7] }),
      experiment,
    );
    expect(weights).toMatchObject({
      stale: false,
      weightsDiffer: true,
      variationCountDiffers: false,
    });
    const count = getPowerSyncStatus(
      settings({ variationWeights: [0.34, 0.33, 0.33], coverage: 0.5 }),
      experiment,
    );
    expect(count).toMatchObject({
      weightsDiffer: true,
      variationCountDiffers: true,
      coverageDiffers: true,
    });
  });

  it("reports a population measured per another identifier type", () => {
    expect(
      getPowerSyncStatus(settings(), {
        ...experiment,
        identifierType: "user_id",
      }).identifierMismatch,
    ).toBeNull();
    expect(
      getPowerSyncStatus(settings(), {
        ...experiment,
        identifierType: "region_id",
      }).identifierMismatch,
    ).toEqual({ analysis: "user_id", experiment: "region_id" });
    // Nothing to compare: the experiment's is unknown, or values were typed in.
    expect(
      getPowerSyncStatus(settings(), experiment).identifierMismatch,
    ).toBeNull();
    expect(
      getPowerSyncStatus(settings({ population: { type: "manual" } }), {
        ...experiment,
        identifierType: "region_id",
      }).identifierMismatch,
    ).toBeNull();
  });

  it("merges effect sizes into the experiment's overrides", () => {
    expect(
      getAttachedTargetMDEOverrides(settings(), {
        goalMetricIds: ["met_rev"],
        targetMDEOverrides: [
          { id: "met_rev", targetMDE: 0.2 },
          { id: "met_other", targetMDE: 0.3 },
        ],
      }),
    ).toEqual([
      { id: "met_rev", targetMDE: 0.05 },
      { id: "met_other", targetMDE: 0.3 },
    ]);
  });

  it("takes its effect sizes back out of the experiment's overrides", () => {
    expect(
      getDetachedTargetMDEOverrides(settings(), [
        { id: "met_rev", targetMDE: 0.05 },
        { id: "met_other", targetMDE: 0.3 },
      ]),
    ).toEqual([{ id: "met_other", targetMDE: 0.3 }]);
  });

  it("records what Attach wrote and leaves other targets alone on Detach", () => {
    const attachedTargetMDEs = getAttachedTargetMDEs(settings(), {
      goalMetricIds: ["met_rev", "met_conv"],
    });
    expect(attachedTargetMDEs).toEqual({ met_rev: 0.05, met_conv: 0.05 });
    expect(
      getDetachedTargetMDEOverrides({ ...settings(), attachedTargetMDEs }, [
        { id: "met_rev", targetMDE: 0.05 },
        // Changed by hand since Attach: theirs now.
        { id: "met_conv", targetMDE: 0.1 },
        { id: "met_other", targetMDE: 0.3 },
      ]),
    ).toEqual([
      { id: "met_conv", targetMDE: 0.1 },
      { id: "met_other", targetMDE: 0.3 },
    ]);
  });
});

describe("resolvePowerPopulation", () => {
  const saved = {
    datasource: "ds_1",
    userIdTypes: ["user_id", "anonymous_id"],
    steps: [
      {
        source: { type: "factTable" as const, factTableId: "ftb_1" },
        rowFilters: [
          { operator: "=" as const, column: "country", values: ["US"] },
        ],
      },
    ],
  };
  const request = { datasource: "ds_1", userIdType: "user_id" };

  it("returns the step the query runs", () => {
    expect(resolvePowerPopulation(saved, request)).toEqual({
      ok: true,
      step: saved.steps[0],
    });
  });

  it("rejects another Data Source, in the experiment's terms", () => {
    expect(
      resolvePowerPopulation(saved, { ...request, datasource: "ds_2" }),
    ).toEqual({
      ok: false,
      violations: [
        "The Population must use the same Data Source as the experiment.",
      ],
    });
  });

  it("rejects an identifier type the Population does not support", () => {
    const result = resolvePowerPopulation(saved, {
      ...request,
      userIdType: "device_id",
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a Population with a threshold", () => {
    const result = resolvePowerPopulation(
      {
        ...saved,
        steps: [
          {
            ...saved.steps[0],
            aggregateFilter: ">=3",
            aggregateFilterColumn: "$$count",
          },
        ],
      },
      request,
    );
    expect(result).toEqual({
      ok: false,
      violations: [
        "Populations with a threshold are not supported for Power Calculations yet.",
      ],
    });
  });

  it("rejects a Population defined from an experiment", () => {
    const result = resolvePowerPopulation(
      {
        ...saved,
        steps: [
          {
            source: {
              type: "experimentExposure" as const,
              experimentId: "exp_1",
            },
          },
        ],
      },
      request,
    );
    expect(result).toEqual({
      ok: false,
      violations: [
        "Populations defined from an experiment are not supported for Power Calculations yet.",
      ],
    });
  });
});
