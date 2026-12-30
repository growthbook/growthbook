import {
  ExperimentMetricInterface,
  getMetricSnapshotSettings,
  isBinomialMetric,
  quantileMetricType,
} from "shared/experiments";
import {
  chanceToWinThresholdToAlpha,
  computePowerCalculationResults,
  getPopulationInputs,
  PowerCalculationResults,
  StatsEngineSettings,
} from "shared/power";
import { getScopedSettings } from "shared/settings";
import {
  DEFAULT_CONFIDENCE_LEVEL,
  DEFAULT_P_VALUE_THRESHOLD,
  DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER,
  DEFAULT_STATS_ENGINE,
} from "shared/constants";
import { ExperimentInterface, MetricOverride } from "shared/types/experiment";
import { OrganizationInterface } from "shared/types/organization";
import { ProjectInterface } from "shared/types/project";
import { PopulationDataInterface } from "shared/types/population-data";
import {
  PowerCalculationInterface,
  PowerCalculationMeasured,
  PowerCalculationMetric,
  PowerCalculationRunState,
  PowerCalculationWithRun,
} from "shared/types/power-calculation";

const DEFAULT_POWER_EFFECT_SIZE = 0.01;

// Quantile metrics have no closed-form variance, so power skips them.
export function isPowerCalculationMetric(metric: ExperimentMetricInterface) {
  return quantileMetricType(metric) === "";
}

export function getMeasuredInputs(
  populationData: Pick<
    PopulationDataInterface,
    "metrics" | "units" | "startDate" | "endDate"
  >,
  metricTypes: Record<string, "mean" | "binomial">,
): PowerCalculationMeasured {
  const hasUnits = (id: string) =>
    (populationData.metrics.find((m) => m.metricId === id)?.data.count ?? 0) >
    0;
  const { usersPerWeek, metrics } = getPopulationInputs(
    populationData,
    Object.fromEntries(
      Object.entries(metricTypes).filter(([id]) => hasUnits(id)),
    ),
  );
  return {
    usersPerWeek,
    metrics: Object.fromEntries(
      Object.entries(metrics).filter(([, values]) =>
        Object.values(values).every(Number.isFinite),
      ),
    ),
  };
}

export function getPowerCalculationRunState(
  calc: Pick<
    PowerCalculationInterface,
    "population" | "datasourceId" | "populationDataId" | "metrics"
  >,
  populationData: Pick<
    PopulationDataInterface,
    "status" | "error" | "metrics" | "units" | "startDate" | "endDate"
  > | null,
): PowerCalculationRunState {
  if (calc.population.type === "manual" || !calc.datasourceId) {
    return { status: "success" };
  }
  if (!calc.populationDataId || !populationData) {
    return {
      status: "error",
      error:
        "The query results for this analysis could not be found. Run it again.",
    };
  }
  if (populationData.status === "running") return { status: "running" };
  if (populationData.status === "error") {
    return {
      status: "error",
      error: populationData.error || "Error running one or more queries",
    };
  }
  return {
    status: "success",
    measured: getMeasuredInputs(
      populationData,
      Object.fromEntries(
        Object.entries(calc.metrics).map(([id, m]) => [id, m.type]),
      ),
    ),
  };
}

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
        : chanceToWinThresholdToAlpha(
            settings.confidenceLevel.value || DEFAULT_CONFIDENCE_LEVEL,
          ),
  };
}

export type PowerCalculationPrior = {
  proper: boolean;
  mean: number;
  stddev: number;
};

// The prior the experiment's analysis will use for this metric
export function resolvePowerCalculationPrior({
  metric,
  organization,
  metricOverrides,
}: {
  metric: ExperimentMetricInterface;
  organization: Pick<OrganizationInterface, "settings">;
  metricOverrides?: MetricOverride[];
}): PowerCalculationPrior {
  const { metricSnapshotSettings } = getMetricSnapshotSettings({
    metric,
    denominatorMetrics: [],
    experimentRegressionAdjustmentEnabled: false,
    organizationSettings: organization.settings,
    metricOverrides,
  });
  return {
    proper: metricSnapshotSettings.properPrior,
    mean: metricSnapshotSettings.properPriorMean,
    stddev: metricSnapshotSettings.properPriorStdDev,
  };
}

type PowerCalculationMetricChoices = Pick<
  PowerCalculationMetric,
  | "effectSize"
  | "overrideMetricLevelSettings"
  | "overrideProper"
  | "overridePriorLiftMean"
  | "overridePriorLiftStandardDeviation"
>;

const pickChoices = (
  from: Partial<PowerCalculationMetricChoices> | undefined,
): Partial<PowerCalculationMetricChoices> => ({
  ...(from?.effectSize !== undefined ? { effectSize: from.effectSize } : {}),
  ...(from?.overrideMetricLevelSettings !== undefined
    ? { overrideMetricLevelSettings: from.overrideMetricLevelSettings }
    : {}),
  ...(from?.overrideProper !== undefined
    ? { overrideProper: from.overrideProper }
    : {}),
  ...(from?.overridePriorLiftMean !== undefined
    ? { overridePriorLiftMean: from.overridePriorLiftMean }
    : {}),
  ...(from?.overridePriorLiftStandardDeviation !== undefined
    ? {
        overridePriorLiftStandardDeviation:
          from.overridePriorLiftStandardDeviation,
      }
    : {}),
});

export function buildPowerCalculationMetric({
  metric,
  prior,
  input,
  existing,
  defaultEffectSize,
}: {
  metric: ExperimentMetricInterface;
  prior: PowerCalculationPrior;
  input?: Partial<PowerCalculationMetricChoices>;
  existing?: PowerCalculationMetric;
  defaultEffectSize?: number;
}): PowerCalculationMetric {
  return {
    effectSize: defaultEffectSize ?? DEFAULT_POWER_EFFECT_SIZE,
    overrideMetricLevelSettings: false,
    overrideProper: prior.proper,
    overridePriorLiftMean: prior.mean,
    overridePriorLiftStandardDeviation: prior.stddev,
    ...pickChoices(existing),
    ...pickChoices(input),
    metricProper: prior.proper,
    metricPriorLiftMean: prior.mean,
    metricPriorLiftStandardDeviation: prior.stddev,
    name: metric.name,
    type: isBinomialMetric(metric) ? "binomial" : "mean",
  };
}

export function computePowerCalculation(
  calc: PowerCalculationWithRun,
): PowerCalculationResults | null {
  if (calc.status !== "success") return null;
  return computePowerCalculationResults(calc);
}
