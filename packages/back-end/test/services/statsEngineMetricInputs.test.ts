import pick from "lodash/pick";
import { DEFAULT_TARGET_MDE } from "shared/constants";
import type {
  ExperimentSnapshotSettings,
  MetricForSnapshot,
} from "shared/types/experiment-snapshot";
import type { ExperimentMetricInterface } from "shared/experiments";
import { getMetricSettingsForStatsEngine } from "back-end/src/services/stats";
import { factMetricFactory } from "../factories/FactMetric.factory";

const metric = factMetricFactory.build({
  id: "fact_a",
  inverse: true,
  priorSettings: { override: true, proper: true, mean: 0.2, stddev: 0.4 },
  targetMDE: 0.05,
});

const computed = (
  overrides: Partial<NonNullable<MetricForSnapshot["computedSettings"]>>,
): MetricForSnapshot => ({
  id: "fact_a",
  computedSettings: {
    regressionAdjustmentEnabled: false,
    regressionAdjustmentAvailable: true,
    regressionAdjustmentDays: 14,
    regressionAdjustmentReason: "",
    properPrior: false,
    properPriorMean: 0.1,
    properPriorStdDev: 0.5,
    windowSettings: metric.windowSettings,
    ...overrides,
  },
});

const statsEngineInputs = (
  m: ExperimentMetricInterface,
  metricSettings: MetricForSnapshot[],
) =>
  pick(
    getMetricSettingsForStatsEngine(m, new Map(), {
      metricSettings,
      goalMetrics: ["fact_a"],
      secondaryMetrics: [],
      guardrailMetrics: ["fact_a"],
      regressionAdjustmentEnabled: false,
    } as unknown as ExperimentSnapshotSettings),
    [
      "custom_prior",
      "inverse",
      "prior_proper",
      "prior_mean",
      "prior_stddev",
      "target_mde",
      "business_metric_type",
    ],
  );

describe("the stats engine's priors, target MDE and roles for a metric", () => {
  it("only sends the mixture frozen in this snapshot", () => {
    const prior = {
      type: "normalMixture" as const,
      version: "2026-11-02",
      components: [{ mean: 0, stddev: 0.01, weight: 1 }],
    };
    const definition = {
      ...metric,
      customPrior: {
        type: "normalMixture" as const,
        versions: [
          {
            effectiveFrom: "2026-12-02",
            fitCutoff: "2026-12-01",
            components: [{ mean: 0, stddev: 0.3, weight: 1 }],
          },
        ],
      },
    };
    expect(
      statsEngineInputs(definition, [computed({ customPrior: { prior } })])
        .custom_prior,
    ).toEqual(prior);
    expect(statsEngineInputs(definition, []).custom_prior).toBeUndefined();
    expect(
      statsEngineInputs(definition, [
        computed({ customPrior: { skipped: "withdrawn" } }),
      ]).custom_prior,
    ).toBeUndefined();
  });

  it("reads the snapshot's computed settings over the definition", () => {
    expect(statsEngineInputs(metric, [computed({ targetMDE: 0.2 })])).toEqual({
      inverse: true,
      prior_proper: false,
      prior_mean: 0.1,
      prior_stddev: 0.5,
      target_mde: 0.2,
      business_metric_type: ["goal", "guardrail"],
    });
  });

  it("takes the default target MDE when the computed settings have none", () => {
    expect(statsEngineInputs(metric, [computed({})]).target_mde).toBe(
      DEFAULT_TARGET_MDE,
    );
  });

  it("reads the definition without computed settings", () => {
    expect(statsEngineInputs(metric, [])).toEqual({
      inverse: true,
      prior_proper: true,
      prior_mean: 0.2,
      prior_stddev: 0.4,
      target_mde: 0.05,
      business_metric_type: ["goal", "guardrail"],
    });
    expect(
      statsEngineInputs({ ...metric, targetMDE: undefined }, []).target_mde,
    ).toBe(DEFAULT_TARGET_MDE);
  });
});
