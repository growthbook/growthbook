import { OrganizationInterface } from "shared/types/organization";
import { ExperimentInterface } from "shared/types/experiment";
import { PopulationDataInterface } from "shared/types/population-data";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import { ExperimentMetricInterface } from "shared/experiments";
import { powerMetricWeeks } from "shared/power";
import {
  buildPowerCalculationMetric,
  computePowerCalculation,
  derivePopulationInputs,
  isPowerCalculationMetric,
  resolveInheritedSettings,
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

// Parity fixtures: the same cases as front-end/test/powerCalculationMetricValues
// and powerCalculationUsersPerWeek, which cover the function this was ported from.
describe("derivePopulationInputs", () => {
  it("stores a standard deviation for mean metrics", () => {
    const { metrics } = derivePopulationInputs(
      populationData([
        {
          metricId: "mean_metric",
          type: "mean",
          data: { main_sum: 10, main_sum_squares: 30, count: 4 },
        },
      ]),
      { mean_metric: "mean" },
    );

    // variance = (30 - 10^2 / 4) / 3 = 5 / 3
    expect(metrics.mean_metric.mean).toBeCloseTo(2.5, 10);
    expect(metrics.mean_metric.standardDeviation).toBeCloseTo(
      Math.sqrt(5 / 3),
      10,
    );
  });

  it("stores a standard deviation for ratio metrics", () => {
    const { metrics } = derivePopulationInputs(
      populationData([
        {
          metricId: "ratio_metric",
          type: "ratio",
          data: {
            main_sum: 4,
            main_sum_squares: 10,
            denominator_sum: 4,
            denominator_sum_squares: 8,
            main_denominator_sum_product: 8,
            count: 2,
          },
        },
      ]),
      { ratio_metric: "mean" },
    );

    // numerator variance 2, denominator variance 0, covariance 0, both means 2,
    // so the delta method variance is 2 / 2^2 = 0.5
    expect(metrics.ratio_metric.mean).toBeCloseTo(1, 10);
    expect(metrics.ratio_metric.standardDeviation).toBeCloseTo(
      Math.sqrt(0.5),
      10,
    );
  });

  it("stores a conversion rate for binomial metrics", () => {
    const { metrics } = derivePopulationInputs(
      populationData([
        {
          metricId: "conv",
          type: "binomial",
          data: { main_sum: 25, main_sum_squares: 25, count: 100 },
        },
      ]),
      { conv: "binomial" },
    );
    expect(metrics.conv).toEqual({ conversionRate: 0.25 });
  });

  it("zeroes metrics the query returned nothing for", () => {
    const { metrics } = derivePopulationInputs(populationData([]), {
      a: "mean",
      b: "binomial",
    });
    expect(metrics).toEqual({
      a: { mean: 0, standardDeviation: 0 },
      b: { conversionRate: 0 },
    });
  });

  it("averages users over the lookback window, not the number of week buckets", () => {
    // A 56 day lookback covers 8 weeks but touches 9 week buckets, because the
    // first and last ones are partial.
    const units = [
      { week: "2026-07-13", count: 800 },
      { week: "2026-07-20", count: 900 },
      { week: "2026-07-27", count: 900 },
      { week: "2026-08-03", count: 900 },
      { week: "2026-08-10", count: 900 },
      { week: "2026-08-17", count: 900 },
      { week: "2026-08-24", count: 900 },
      { week: "2026-08-31", count: 900 },
      { week: "2026-09-07", count: 900 },
    ];

    // 8000 users over 8 weeks, not over 9 buckets
    expect(
      derivePopulationInputs(populationData([], units), {}).usersPerWeek,
    ).toBe(1000);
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

  it("uses one minus the confidence level for the Bayesian engine", () => {
    const { statsEngineSettings, alpha } = resolveInheritedSettings({
      organization: org({ statsEngine: "bayesian", confidenceLevel: 0.9 }),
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

  it("fills type, name and prior defaults from the metric", () => {
    expect(
      buildPowerCalculationMetric({ metric, organization: org({}) }),
    ).toEqual({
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

  it("falls back to organization prior defaults", () => {
    const built = buildPowerCalculationMetric({
      metric: {
        id: "fact__2",
        name: "Revenue",
        metricType: "mean",
        priorSettings: { override: false, proper: false, mean: 0, stddev: 1 },
      } as unknown as ExperimentMetricInterface,
      organization: org({
        metricDefaults: {
          priorSettings: {
            override: false,
            proper: true,
            mean: 0,
            stddev: 0.5,
          },
        },
      }),
    });
    expect(built).toMatchObject({
      type: "mean",
      metricProper: true,
      metricPriorLiftStandardDeviation: 0.5,
    });
  });

  it("keeps earlier choices and applies the request on top", () => {
    const existing = buildPowerCalculationMetric({
      metric,
      organization: org({}),
      input: { effectSize: 0.08, overrideMetricLevelSettings: true },
    });
    const next = buildPowerCalculationMetric({
      metric,
      organization: org({}),
      existing,
      input: { effectSize: 0.03 },
      defaultEffectSize: 0.5,
    });
    expect(next.effectSize).toBe(0.03);
    expect(next.overrideMetricLevelSettings).toBe(true);
  });

  it("starts from the default effect size it is given", () => {
    expect(
      buildPowerCalculationMetric({
        metric,
        organization: org({}),
        defaultEffectSize: 0.1,
      }).effectSize,
    ).toBe(0.1);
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
  } as unknown as PowerCalculationInterface;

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
