import { daysBetween } from "shared/dates";
import {
  ExperimentMetricInterface,
  isBinomialMetric,
  quantileMetricType,
} from "shared/experiments";
import {
  computePowerCalculationResults,
  config,
  PowerCalculationResults,
  StatsEngineSettings,
} from "shared/power";
import { getScopedSettings } from "shared/settings";
import {
  DEFAULT_CONFIDENCE_LEVEL,
  DEFAULT_P_VALUE_THRESHOLD,
  DEFAULT_PROPER_PRIOR_STDDEV,
  DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER,
  DEFAULT_STATS_ENGINE,
} from "shared/constants";
import { meanVarianceFromSums, ratioVarianceFromSums } from "shared/util";
import { ExperimentInterface } from "shared/types/experiment";
import { OrganizationInterface } from "shared/types/organization";
import { ProjectInterface } from "shared/types/project";
import { PopulationDataInterface } from "shared/types/population-data";
import {
  PowerCalculationInterface,
  PowerCalculationMeasured,
  PowerCalculationMetric,
  PowerCalculationMetricValues,
} from "shared/types/power-calculation";

// The calculator's starting effect size when nothing else supplies one.
const DEFAULT_POWER_EFFECT_SIZE = 0.01;

const finiteOrZero = (n: number) => (Number.isFinite(n) ? n : 0);

/** Quantile metrics have no closed-form variance, so power skips them. */
export function isPowerCalculationMetric(metric: ExperimentMetricInterface) {
  return quantileMetricType(metric) === "";
}

/**
 * Turns the sums a population query returns into the traffic and per-metric
 * values the power math needs. A straight port of the front end's
 * `setMetricDataFromPopulationData`; the numbers must not move.
 */
export function derivePopulationInputs(
  populationData: Pick<
    PopulationDataInterface,
    "metrics" | "units" | "startDate" | "endDate"
  >,
  metricTypes: Record<string, "mean" | "binomial">,
): PowerCalculationMeasured {
  const metrics: Record<string, PowerCalculationMetricValues> = {};

  Object.entries(metricTypes).forEach(([id, type]) => {
    const queryMetric = populationData.metrics.find((m) => m.metricId === id);
    if (!queryMetric) {
      metrics[id] =
        type === "binomial"
          ? { conversionRate: 0 }
          : { mean: 0, standardDeviation: 0 };
      return;
    }

    const mdata = queryMetric.data;

    const isRatioMetric =
      mdata.denominator_sum ||
      mdata.denominator_sum_squares ||
      mdata.main_denominator_sum_product;

    if (isRatioMetric && type === "mean") {
      const mean = mdata.main_sum / (mdata.denominator_sum ?? 0);
      const variance = ratioVarianceFromSums({
        numerator_sum: mdata.main_sum,
        numerator_sum_squares: mdata.main_sum_squares,
        denominator_sum: mdata.denominator_sum ?? 0,
        denominator_sum_squares: mdata.denominator_sum_squares ?? 0,
        numerator_denominator_sum_product:
          mdata.main_denominator_sum_product ?? 0,
        n: mdata.count,
      });
      metrics[id] = {
        mean: finiteOrZero(mean),
        standardDeviation: finiteOrZero(Math.sqrt(variance)),
      };
      return;
    }

    const mean = (mdata.count ?? 0) === 0 ? 0 : mdata.main_sum / mdata.count;

    if (type === "binomial") {
      metrics[id] = { conversionRate: finiteOrZero(mean) };
      return;
    }

    const variance = meanVarianceFromSums(
      mdata.main_sum,
      mdata.main_sum_squares,
      mdata.count,
    );
    metrics[id] = {
      mean: finiteOrZero(mean),
      standardDeviation: finiteOrZero(Math.sqrt(variance)),
    };
  });

  // Average over the lookback window, not the number of week buckets: the
  // first and last buckets are partial.
  const lookbackWeeks =
    daysBetween(populationData.startDate, populationData.endDate) / 7;
  const usersPerWeek = Math.round(
    populationData.units.reduce((r, u) => r + u.count, 0) /
      (lookbackWeeks || 1),
  );

  return { usersPerWeek: finiteOrZero(usersPerWeek), metrics };
}

/**
 * Stats settings are inherited, never taken from the request. An
 * experiment-linked calculation resolves them through the experiment and its
 * project; a standalone one stops at the project or organization.
 */
export function resolveInheritedSettings({
  organization,
  project,
  experiment,
}: {
  organization: OrganizationInterface;
  project?: ProjectInterface;
  experiment?: ExperimentInterface;
}): { statsEngineSettings: StatsEngineSettings; alpha: number } {
  const { settings } = getScopedSettings({
    organization,
    project,
    experiment,
  });

  const type =
    (settings.statsEngine.value ?? DEFAULT_STATS_ENGINE) === "bayesian"
      ? "bayesian"
      : "frequentist";

  return {
    statsEngineSettings: {
      type,
      sequentialTesting: settings.sequentialTestingEnabled.value
        ? settings.sequentialTestingTuningParameter.value ||
          DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER
        : false,
    },
    alpha:
      type === "frequentist"
        ? (settings.pValueThreshold.value ?? DEFAULT_P_VALUE_THRESHOLD)
        : 1 - (settings.confidenceLevel.value || DEFAULT_CONFIDENCE_LEVEL),
  };
}

/**
 * Builds the stored settings for one metric. Prior defaults come from the
 * metric, then the organization, exactly as the calculator's modal fills them.
 */
export function buildPowerCalculationMetric({
  metric,
  organization,
  input,
  existing,
  defaultEffectSize,
}: {
  metric: ExperimentMetricInterface;
  organization: OrganizationInterface;
  input?: Partial<PowerCalculationMetric>;
  existing?: PowerCalculationMetric;
  defaultEffectSize?: number;
}): PowerCalculationMetric {
  const orgSettings = organization.settings ?? {};
  const prior = metric.priorSettings;

  const settingDefault = (key: keyof typeof config) => {
    const c = config[key];
    return c.defaultSettingsValue?.(prior, orgSettings) ?? c.defaultValue;
  };
  const numberDefault = (key: keyof typeof config, fallback: number) => {
    const v = settingDefault(key);
    return typeof v === "number" ? v : fallback;
  };
  const booleanDefault = (key: keyof typeof config) =>
    settingDefault(key) === true;

  const fromSettings = {
    overrideMetricLevelSettings: booleanDefault("overrideMetricLevelSettings"),
    overrideProper: booleanDefault("overrideProper"),
    overridePriorLiftMean: numberDefault("overridePriorLiftMean", 0),
    overridePriorLiftStandardDeviation: numberDefault(
      "overridePriorLiftStandardDeviation",
      DEFAULT_PROPER_PRIOR_STDDEV,
    ),
    metricProper: booleanDefault("metricProper"),
    metricPriorLiftMean: numberDefault("metricPriorLiftMean", 0),
    metricPriorLiftStandardDeviation: numberDefault(
      "metricPriorLiftStandardDeviation",
      DEFAULT_PROPER_PRIOR_STDDEV,
    ),
  };

  return {
    effectSize: defaultEffectSize ?? DEFAULT_POWER_EFFECT_SIZE,
    ...fromSettings,
    // What the user chose before, then what this request changes.
    ...(existing
      ? {
          effectSize: existing.effectSize,
          overrideMetricLevelSettings: existing.overrideMetricLevelSettings,
          overrideProper: existing.overrideProper,
          overridePriorLiftMean: existing.overridePriorLiftMean,
          overridePriorLiftStandardDeviation:
            existing.overridePriorLiftStandardDeviation,
        }
      : {}),
    ...(input?.effectSize !== undefined
      ? { effectSize: input.effectSize }
      : {}),
    ...(input?.overrideMetricLevelSettings !== undefined
      ? { overrideMetricLevelSettings: input.overrideMetricLevelSettings }
      : {}),
    ...(input?.overrideProper !== undefined
      ? { overrideProper: input.overrideProper }
      : {}),
    ...(input?.overridePriorLiftMean !== undefined
      ? { overridePriorLiftMean: input.overridePriorLiftMean }
      : {}),
    ...(input?.overridePriorLiftStandardDeviation !== undefined
      ? {
          overridePriorLiftStandardDeviation:
            input.overridePriorLiftStandardDeviation,
        }
      : {}),
    // Always taken from the metric as it is now.
    name: metric.name,
    type: isBinomialMetric(metric) ? "binomial" : "mean",
  };
}

/** Results are computed on read; only the inputs are stored. */
export function computePowerCalculation(
  calc: PowerCalculationInterface,
): PowerCalculationResults | null {
  if (calc.status !== "success") return null;
  return computePowerCalculationResults(calc);
}
