import { OrganizationInterface } from "shared/types/organization";
import { ExperimentInterface } from "shared/types/experiment";
import { PopulationDataInterface } from "shared/types/population-data";
import {
  PowerCalculationInterface,
  PowerCalculationWithRun,
} from "shared/types/power-calculation";
import {
  ExperimentMetricInterface,
  isPowerCalculationMetric,
} from "shared/experiments";
import { powerMetricWeeks } from "shared/power";
import {
  buildPowerCalculationMetric,
  computePowerCalculation,
  getMeasuredInputs,
  getPowerCalculationRunState,
  resolveInheritedSettings,
  resolvePowerCalculationPrior,
} from "back-end/src/services/power";

function populationData(
  metrics: unknown[],
  units: { week: string; count: number }[] = [
    { week: "2026-07-13", count: 8000 },
  ],
) {
  return {
    startDate: new Date("2026-07-17T00:00:00Z"),
    endDate: new Date("2026-09-11T00:00:00Z"),
    units,
    metrics,
  } as unknown as PopulationDataInterface;
}

describe("getMeasuredInputs", () => {
  it("leaves out a metric with no units or no usable values", () => {
    const measured = getMeasuredInputs(
      populationData([
        {
          metricId: "conv",
          type: "binomial",
          data: { main_sum: 25, main_sum_squares: 25, count: 100 },
        },
        {
          metricId: "empty",
          type: "mean",
          data: { main_sum: 0, main_sum_squares: 0, count: 0 },
        },
        {
          metricId: "zero_denominator",
          type: "ratio",
          data: {
            main_sum: 4,
            main_sum_squares: 10,
            denominator_sum: 0,
            denominator_sum_squares: 8,
            main_denominator_sum_product: 8,
            count: 2,
          },
        },
      ]),
      {
        conv: "binomial",
        empty: "mean",
        zero_denominator: "mean",
        not_returned: "mean",
      },
    );
    expect(measured.metrics).toEqual({ conv: { conversionRate: 0.25 } });
  });
});

describe("getPowerCalculationRunState", () => {
  const calc = {
    population: {
      type: "factTable",
      factTableId: "ftb_1",
      userIdType: "user_id",
      rowFilters: [],
    },
    datasourceId: "ds_1",
    populationDataId: "popdat_1",
    metrics: { conv: { type: "binomial" } },
  } as unknown as PowerCalculationInterface;
  const run = (status: string, error?: string) =>
    ({
      ...populationData([
        {
          metricId: "conv",
          type: "binomial",
          data: { main_sum: 25, main_sum_squares: 25, count: 100 },
        },
      ]),
      status,
      error,
    }) as unknown as PopulationDataInterface;

  it("follows the query run the calculation points to", () => {
    expect(getPowerCalculationRunState(calc, run("running"))).toEqual({
      status: "running",
    });
    expect(getPowerCalculationRunState(calc, run("error", "boom"))).toEqual({
      status: "error",
      error: "boom",
    });
    expect(getPowerCalculationRunState(calc, run("success"))).toEqual({
      status: "success",
      measured: {
        usersPerWeek: 1000,
        metrics: { conv: { conversionRate: 0.25 } },
      },
    });
  });

  it("is an error when the run cannot be found", () => {
    expect(getPowerCalculationRunState(calc, null).status).toBe("error");
    expect(
      getPowerCalculationRunState(
        { ...calc, populationDataId: undefined },
        null,
      ).status,
    ).toBe("error");
  });

  it("needs no run for manual values", () => {
    expect(
      getPowerCalculationRunState(
        {
          ...calc,
          population: { type: "manual" },
          populationDataId: undefined,
        },
        null,
      ),
    ).toEqual({ status: "success" });
  });
});

const org = (settings: Record<string, unknown>) =>
  ({ id: "org_1", settings }) as unknown as OrganizationInterface;

describe("resolveInheritedSettings", () => {
  it("uses the p-value threshold for the frequentist engine", () => {
    expect(
      resolveInheritedSettings({
        organization: org({
          statsEngine: "frequentist",
          pValueThreshold: 0.01,
          confidenceLevel: 0.9,
        }),
      }),
    ).toEqual({
      statsEngineSettings: { type: "frequentist", sequentialTesting: false },
      alpha: 0.01,
    });
  });

  it("uses the two-sided equivalent of the chance-to-win threshold for the Bayesian engine", () => {
    const { statsEngineSettings, alpha } = resolveInheritedSettings({
      organization: org({ statsEngine: "bayesian", confidenceLevel: 0.95 }),
    });
    expect(statsEngineSettings.type).toBe("bayesian");
    expect(alpha).toBeCloseTo(0.1, 10);
  });

  it("carries the sequential tuning parameter when sequential testing is on", () => {
    expect(
      resolveInheritedSettings({
        organization: org({
          statsEngine: "frequentist",
          sequentialTestingEnabled: true,
          sequentialTestingTuningParameter: 2500,
        }),
      }).statsEngineSettings,
    ).toEqual({ type: "frequentist", sequentialTesting: 2500 });
  });

  it("lets the experiment's engine win over the organization's", () => {
    expect(
      resolveInheritedSettings({
        organization: org({ statsEngine: "bayesian" }),
        experiment: {
          id: "exp_1",
          statsEngine: "frequentist",
        } as unknown as ExperimentInterface,
      }).statsEngineSettings.type,
    ).toBe("frequentist");
  });
});

describe("buildPowerCalculationMetric", () => {
  const metric = {
    id: "fact__1",
    name: "Purchases",
    metricType: "proportion",
    priorSettings: { override: true, proper: true, mean: 0.02, stddev: 0.1 },
  } as unknown as ExperimentMetricInterface;
  const prior = { proper: true, mean: 0.02, stddev: 0.1 };

  it("fills type, name and prior from what it is given", () => {
    expect(buildPowerCalculationMetric({ metric, prior })).toEqual({
      name: "Purchases",
      type: "binomial",
      effectSize: 0.01,
      overrideMetricLevelSettings: false,
      overrideProper: true,
      overridePriorLiftMean: 0.02,
      overridePriorLiftStandardDeviation: 0.1,
      metricProper: true,
      metricPriorLiftMean: 0.02,
      metricPriorLiftStandardDeviation: 0.1,
    });
  });

  it("keeps earlier choices and applies the request on top", () => {
    const existing = buildPowerCalculationMetric({
      metric,
      prior,
      input: { effectSize: 0.08, overrideMetricLevelSettings: true },
    });
    const next = buildPowerCalculationMetric({
      metric,
      prior,
      existing,
      input: { effectSize: 0.03 },
      defaultEffectSize: 0.5,
    });
    expect(next.effectSize).toBe(0.03);
    expect(next.overrideMetricLevelSettings).toBe(true);
  });

  it("starts from the default effect size it is given", () => {
    expect(
      buildPowerCalculationMetric({ metric, prior, defaultEffectSize: 0.1 })
        .effectSize,
    ).toBe(0.1);
  });

  describe("resolvePowerCalculationPrior", () => {
    const orgDefault = org({
      metricDefaults: {
        priorSettings: { override: false, proper: true, mean: 0, stddev: 0.5 },
      },
    });
    const noOverride = {
      ...metric,
      priorSettings: { override: false, proper: false, mean: 0, stddev: 1 },
    } as unknown as ExperimentMetricInterface;

    it("uses the metric's prior, then the organization's", () => {
      expect(
        resolvePowerCalculationPrior({ metric, organization: orgDefault }),
      ).toEqual(prior);
      expect(
        resolvePowerCalculationPrior({
          metric: noOverride,
          organization: orgDefault,
        }),
      ).toEqual({ proper: true, mean: 0, stddev: 0.5 });
    });

    it("lets the experiment's override for the metric win", () => {
      expect(
        resolvePowerCalculationPrior({
          metric,
          organization: orgDefault,
          metricOverrides: [
            {
              id: "fact__1",
              properPriorOverride: true,
              properPriorEnabled: true,
              properPriorMean: 0.05,
              properPriorStdDev: 0.2,
            },
          ],
        }),
      ).toEqual({ proper: true, mean: 0.05, stddev: 0.2 });
    });
  });

  it("leaves quantile metrics out", () => {
    expect(isPowerCalculationMetric(metric)).toBe(true);
    expect(
      isPowerCalculationMetric({
        metricType: "quantile",
        quantileSettings: { type: "unit", quantile: 0.9, ignoreZeros: false },
      } as unknown as ExperimentMetricInterface),
    ).toBe(false);
  });
});

describe("computePowerCalculation", () => {
  const calc = {
    status: "success",
    population: { type: "manual" },
    metrics: {
      conv: {
        name: "Conversion",
        type: "binomial",
        effectSize: 0.05,
        overrideMetricLevelSettings: false,
        overrideProper: false,
        overridePriorLiftMean: 0,
        overridePriorLiftStandardDeviation: 0.3,
        metricProper: false,
        metricPriorLiftMean: 0,
        metricPriorLiftStandardDeviation: 0.3,
      },
    },
    variationWeights: [0.5, 0.5],
    coverage: 1,
    overrides: {
      usersPerWeek: 20000,
      metrics: { conv: { conversionRate: 0.1 } },
    },
    statsEngineSettings: { type: "frequentist", sequentialTesting: false },
    alpha: 0.05,
  } as unknown as PowerCalculationWithRun;

  it("returns the same numbers as calling the math directly", () => {
    expect(computePowerCalculation(calc)).toEqual(
      powerMetricWeeks({
        metrics: {
          conv: { ...calc.metrics.conv, type: "binomial", conversionRate: 0.1 },
        },
        nVariations: 2,
        nWeeks: 9,
        alpha: 0.05,
        usersPerWeek: 20000,
        targetPower: 0.8,
        statsEngineSettings: { type: "frequentist", sequentialTesting: false },
        metricValuesData: { source: "manual" },
      }),
    );
  });

  it("has no results until the calculation has finished", () => {
    expect(computePowerCalculation({ ...calc, status: "running" })).toBeNull();
    expect(computePowerCalculation({ ...calc, status: "error" })).toBeNull();
  });
});
