import {
  checkPowerCalculationInputs,
  computePowerCalculationResults,
  getDetachedTargetMDEOverrides,
  getEffectiveNumberOfVariations,
  getPowerSyncStatus,
  getTargetMDEsToAttach,
  mergePowerCalculationOverrides,
  PowerCalculationParams,
  PowerCalculationSettings,
  powerMetricWeeks,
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
    const { measured, ...stored } = settings();
    const doc = {
      id: "powcalc_1",
      organization: "org_1",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      experimentId: "exp_1",
      ...stored,
    };
    expect(powerCalculationValidator.parse(doc)).toEqual(doc);
    expect(() =>
      powerCalculationValidator.parse({ ...doc, status: "success", measured }),
    ).toThrow();
  });

  it("does not accept stats settings in a create body", () => {
    expect(
      createPowerCalculationBodyValidator.safeParse({
        population: { type: "manual" },
        alpha: 0.5,
      }).success,
    ).toBe(false);
  });

  it("accepts any split an experiment can have, including a 0% variation", () => {
    const parse = (variationWeights: number[], coverage: number) =>
      createPowerCalculationBodyValidator.safeParse({
        population: { type: "manual" },
        variationWeights,
        coverage,
      }).success;
    expect(parse([1, 0], 0)).toBe(true);
    expect(parse([1.2, -0.2], 1)).toBe(false);
    expect(parse([0.5, 0.5], 1.5)).toBe(false);
  });
});

const paramsFor = (s: PowerCalculationSettings): PowerCalculationParams => {
  const checked = checkPowerCalculationInputs(s);
  if (!checked.ok) throw new Error(checked.description);
  return checked.params;
};

describe("checkPowerCalculationInputs", () => {
  it("matches the inputs the calculator builds today for an even split", () => {
    const params = paramsFor(settings());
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
      ...paramsFor(settings()),
      nVariations: 20,
    });
    expect(lopsided).toEqual(twentyArms);
  });

  it("applies coverage to traffic", () => {
    expect(paramsFor(settings({ coverage: 0.25 })).usersPerWeek).toBe(2500);
  });

  it("lets overrides win over measured values", () => {
    const params = paramsFor(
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

  it("does not compute when a variation has no traffic", () => {
    const result = computePowerCalculationResults(
      settings({ variationWeights: [1, 0] }),
    );
    expect(result).toEqual({
      type: "error",
      description: expect.stringMatching(/^Every variation needs traffic/),
    });
  });

  it("does not compute a manual mean metric from a standard deviation alone", () => {
    const result = computePowerCalculationResults(
      settings({
        population: { type: "manual" },
        measured: undefined,
        overrides: {
          usersPerWeek: 10000,
          metrics: {
            met_rev: { standardDeviation: 20 },
            met_conv: { conversionRate: 0.1 },
          },
        },
      }),
    );
    expect(result).toEqual({
      type: "error",
      description: '"Revenue": mean is missing.',
    });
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
            metrics: { met_conv: { conversionRate: 0.1 } },
          },
        }),
      );
      expect(message).toMatch(/"Revenue" has no data/);
      expect(message).toMatch(/remove it from the goal metrics/);
      expect(message).not.toMatch(/Conversion/);
    });

    it("says what a measured zero means and what to do, apart from no data", () => {
      const withMeasured = (metrics: Record<string, object>) =>
        description(settings({ measured: { usersPerWeek: 10000, metrics } }));
      expect(
        withMeasured({
          met_rev: { mean: 10, standardDeviation: 20 },
          met_conv: { conversionRate: 0 },
        }),
      ).toBe(
        '"Conversion" had no conversions in this population, so power can\'t be calculated. Check the population, set its conversion rate in Edit inputs, or remove it from the goal metrics.',
      );
      expect(
        withMeasured({
          met_rev: { mean: 10, standardDeviation: 0 },
          met_conv: { conversionRate: 0.1 },
        }),
      ).toMatch(/^"Revenue" has the same value for every user/);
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

    it("says when users per week was never set", () => {
      expect(
        description(
          settings({ population: { type: "manual" }, measured: undefined }),
        ),
      ).toMatch(/^Users per week is not set/);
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

  it("lists metrics the last run has no values for", () => {
    const measured = {
      usersPerWeek: 10000,
      metrics: { met_rev: { mean: 10, standardDeviation: 20 } },
    };
    expect(
      getPowerSyncStatus(settings({ measured }), experiment)
        .unmeasuredMetricIds,
    ).toEqual(["met_conv"]);
    expect(
      getPowerSyncStatus(settings({ measured: undefined }), experiment)
        .unmeasuredMetricIds,
    ).toEqual([]);
    expect(
      getPowerSyncStatus(
        settings({ population: { type: "manual" }, measured }),
        experiment,
      ).unmeasuredMetricIds,
    ).toEqual([]);
  });

  it("flags weights, variation count and coverage", () => {
    const weights = getPowerSyncStatus(
      settings({ variationWeights: [0.3, 0.7] }),
      experiment,
    );
    expect(weights).toMatchObject({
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

  it("ignores share differences too small to show", () => {
    expect(
      getPowerSyncStatus(
        settings({ variationWeights: [0.5 + 1e-8, 0.5 - 1e-8] }),
        experiment,
      ),
    ).toMatchObject({ weightsDiffer: false, coverageDiffers: false });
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

  it("writes its effect sizes into the experiment's overrides and records them", () => {
    expect(
      getTargetMDEsToAttach(settings(), {
        goalMetricIds: ["met_rev"],
        targetMDEOverrides: [
          { id: "met_rev", targetMDE: 0.2 },
          { id: "met_other", targetMDE: 0.3 },
        ],
      }),
    ).toEqual({
      attachedTargetMDEs: { met_rev: 0.05 },
      targetMDEOverrides: [
        { id: "met_rev", targetMDE: 0.05 },
        { id: "met_other", targetMDE: 0.3 },
      ],
    });
  });

  it("takes back only the targets it wrote, and only while they are unchanged", () => {
    const { attachedTargetMDEs } = getTargetMDEsToAttach(settings(), {
      goalMetricIds: ["met_rev", "met_conv"],
      targetMDEOverrides: [],
    });
    expect(
      getDetachedTargetMDEOverrides({ attachedTargetMDEs }, [
        { id: "met_rev", targetMDE: 0.05 },
        { id: "met_conv", targetMDE: 0.1 },
        { id: "met_other", targetMDE: 0.3 },
      ]),
    ).toEqual([
      { id: "met_conv", targetMDE: 0.1 },
      { id: "met_other", targetMDE: 0.3 },
    ]);
  });

  it("keeps owning a target it wrote for a goal metric since removed, while it is unchanged", () => {
    const { attachedTargetMDEs } = getTargetMDEsToAttach(
      settings({ attachedTargetMDEs: { met_rev: 0.05, met_conv: 0.05 } }),
      {
        goalMetricIds: ["met_rev"],
        targetMDEOverrides: [
          { id: "met_rev", targetMDE: 0.05 },
          { id: "met_conv", targetMDE: 0.05 },
        ],
      },
    );
    expect(attachedTargetMDEs).toEqual({ met_rev: 0.05, met_conv: 0.05 });
    expect(
      getTargetMDEsToAttach(
        settings({ attachedTargetMDEs: { met_rev: 0.05, met_conv: 0.05 } }),
        {
          goalMetricIds: ["met_rev"],
          targetMDEOverrides: [{ id: "met_conv", targetMDE: 0.2 }],
        },
      ).attachedTargetMDEs,
    ).toEqual({ met_rev: 0.05 });
  });

  it("leaves hand-set targets alone when nothing was attached", () => {
    const handSet = [{ id: "met_rev", targetMDE: 0.05 }];
    expect(getDetachedTargetMDEOverrides({}, handSet)).toEqual(handSet);
  });
});
