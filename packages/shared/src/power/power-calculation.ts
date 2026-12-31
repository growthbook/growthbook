import omit from "lodash/omit";
import {
  ExperimentMetricDefinition,
  expandMetricGroups,
  quantileMetricType,
} from "shared/experiments";
import type { ExperimentInterface } from "shared/types/experiment";
import type { MetricGroupInterface } from "shared/types/metric-groups";
import type {
  PowerCalculationInterface,
  PowerCalculationMeasured,
  PowerCalculationMetricValues,
  PowerCalculationOverrides,
  PowerCalculationOverridesInput,
} from "shared/types/power-calculation";
import {
  getInvalidPowerCalculationParams,
  InvalidPowerCalculationParam,
  PartialMetricParams,
  PowerCalculationParams,
  PowerCalculationResults,
  powerMetricWeeks,
} from "./power";

export const POWER_CALCULATION_TARGET_POWER = 0.8;
export const POWER_CALCULATION_WEEKS = 9;
export const POWER_CALCULATION_LOOKBACK_WEEKS = 8;

export type PowerCalculationSettings = Pick<
  PowerCalculationInterface,
  | "population"
  | "metrics"
  | "variationWeights"
  | "coverage"
  | "overrides"
  | "statsEngineSettings"
  | "alpha"
  | "datasourceId"
  | "populationDataId"
> & { measured?: PowerCalculationMeasured };

type PowerCalculationInputs = Omit<
  PowerCalculationParams,
  "metrics" | "usersPerWeek"
> & {
  usersPerWeek?: number;
  metrics: Record<string, PartialMetricParams>;
};

const EPSILON = 1e-9;
const numbersDiffer = (a: number, b: number) => Math.abs(a - b) > EPSILON;

export const SHARE_PERCENT_DIGITS = 4;
// A share counts as changed only when the difference shows at the precision the UI displays.
export const sharesDiffer = (a: number, b: number) =>
  +(a * 100).toFixed(SHARE_PERCENT_DIGITS) !==
  +(b * 100).toFixed(SHARE_PERCENT_DIGITS);

function everyVariationHasTraffic(variationWeights: number[]) {
  return variationWeights.every((w) => Number.isFinite(w) && w > 0);
}

// Power is limited by the smallest arm, so size the test as if every arm were that small.
export function getEffectiveNumberOfVariations(variationWeights: number[]) {
  const total = variationWeights.reduce((sum, w) => sum + w, 0);
  return total / Math.min(...variationWeights);
}

export function getEffectivePowerInputs(
  calc: Pick<PowerCalculationSettings, "metrics" | "measured" | "overrides">,
): {
  usersPerWeek?: number;
  metrics: Record<string, PowerCalculationMetricValues>;
} {
  const metrics: Record<string, PowerCalculationMetricValues> = {};
  Object.keys(calc.metrics).forEach((id) => {
    metrics[id] = {
      ...calc.measured?.metrics[id],
      ...calc.overrides.metrics?.[id],
    };
  });
  return {
    usersPerWeek: calc.overrides.usersPerWeek ?? calc.measured?.usersPerWeek,
    metrics,
  };
}

const sourceForMath: Record<
  PowerCalculationSettings["population"]["type"],
  PowerCalculationParams["metricValuesData"]["source"]
> = {
  manual: "manual",
  factTable: "factTable",
  population: "factTable",
  exposureQuery: "experiment",
};

function toPowerCalculationInputs(
  calc: PowerCalculationSettings,
): PowerCalculationInputs {
  const effective = getEffectivePowerInputs(calc);

  const metrics: Record<string, PartialMetricParams> = {};
  Object.entries(calc.metrics).forEach(([id, m]) => {
    const { type, ...base } = m;
    const values = effective.metrics[id];
    metrics[id] =
      type === "binomial"
        ? { ...base, type, conversionRate: values.conversionRate }
        : {
            ...base,
            type,
            mean: values.mean,
            standardDeviation: values.standardDeviation,
          };
  });

  return {
    metrics,
    nVariations: getEffectiveNumberOfVariations(calc.variationWeights),
    nWeeks: POWER_CALCULATION_WEEKS,
    alpha: calc.alpha,
    ...(effective.usersPerWeek !== undefined
      ? { usersPerWeek: Math.round(effective.usersPerWeek * calc.coverage) }
      : {}),
    targetPower: POWER_CALCULATION_TARGET_POWER,
    statsEngineSettings: calc.statsEngineSettings,
    metricValuesData: {
      source: sourceForMath[calc.population.type],
      ...("userIdType" in calc.population
        ? { identifierType: calc.population.userIdType }
        : {}),
      ...(calc.datasourceId ? { datasource: calc.datasourceId } : {}),
      ...(calc.populationDataId ? { populationId: calc.populationDataId } : {}),
    },
    customizedMetrics:
      calc.overrides.usersPerWeek !== undefined ||
      Object.values(calc.overrides.metrics ?? {}).some(
        (v) => Object.keys(v).length > 0,
      ),
  };
}

const isComplete = (
  inputs: PowerCalculationInputs,
  invalid: InvalidPowerCalculationParam[],
): inputs is PowerCalculationParams => invalid.length === 0;

export type PowerCalculationInputsCheck =
  | { ok: true; params: PowerCalculationParams }
  | { ok: false; description: string };

export function checkPowerCalculationInputs(
  calc: PowerCalculationSettings,
): PowerCalculationInputsCheck {
  if (!Object.keys(calc.metrics).length) {
    return { ok: false, description: "No metrics to calculate power for." };
  }
  if (!everyVariationHasTraffic(calc.variationWeights)) {
    return {
      ok: false,
      description:
        "Every variation needs traffic to calculate power. Give each variation a share above 0%.",
    };
  }
  const inputs = toPowerCalculationInputs(calc);
  const invalid = getInvalidPowerCalculationParams(
    calc.statsEngineSettings.type,
    inputs,
  );
  if (!isComplete(inputs, invalid)) {
    return {
      ok: false,
      description: describeInvalidPowerInputs(calc, invalid),
    };
  }
  return { ok: true, params: inputs };
}

export function computePowerCalculationResults(
  calc: PowerCalculationSettings,
): PowerCalculationResults {
  const checked = checkPowerCalculationInputs(calc);
  if (!checked.ok) return { type: "error", description: checked.description };
  return powerMetricWeeks(checked.params);
}

const PRIOR_KEYS: InvalidPowerCalculationParam["key"][] = [
  "overrideProper",
  "overridePriorLiftMean",
  "overridePriorLiftStandardDeviation",
  "metricProper",
  "metricPriorLiftMean",
  "metricPriorLiftStandardDeviation",
];

function describeInvalidPowerInputs(
  calc: PowerCalculationSettings,
  invalid: InvalidPowerCalculationParam[],
): string {
  const effective = getEffectivePowerInputs(calc);
  const measuredByQuery = calc.population.type !== "manual";
  const sentences: string[] = [];

  if (invalid.some((i) => !i.metricId && i.key === "usersPerWeek")) {
    sentences.push(
      effective.usersPerWeek === undefined
        ? "Users per week is not set. Set it in Edit inputs."
        : "No users were found for this population. Check the population, or set users per week in Edit inputs.",
    );
  }

  const byMetric = new Map<string, InvalidPowerCalculationParam["key"][]>();
  invalid.forEach(({ metricId, key }) => {
    if (!metricId) return;
    byMetric.set(metricId, [...(byMetric.get(metricId) ?? []), key]);
  });

  byMetric.forEach((keys, metricId) => {
    const name = `"${calc.metrics[metricId]?.name || metricId}"`;
    const values = effective.metrics[metricId] ?? {};

    if (measuredByQuery && !Object.keys(values).length) {
      sentences.push(
        `${name} has no data for the users in this population. Run the queries again if it was added since the last run. Otherwise check that it uses the same data as the population, set its values in Edit inputs, or remove it from the goal metrics.`,
      );
      return;
    }

    const measuredOnly = (key: keyof PowerCalculationMetricValues) =>
      measuredByQuery &&
      calc.overrides.metrics?.[metricId]?.[key] === undefined;
    const nextStep = (field: string) =>
      `Check the population, set its ${field} in Edit inputs, or remove it from the goal metrics.`;
    if (
      keys.includes("conversionRate") &&
      values.conversionRate === 0 &&
      measuredOnly("conversionRate")
    ) {
      sentences.push(
        `${name} had no conversions in this population, so power can't be calculated. ${nextStep("conversion rate")}`,
      );
      return;
    }
    if (
      keys.includes("standardDeviation") &&
      values.standardDeviation === 0 &&
      measuredOnly("standardDeviation")
    ) {
      sentences.push(
        `${name} has the same value for every user in this population, so power can't be calculated. ${nextStep("standard deviation")}`,
      );
      return;
    }

    const problems: string[] = [];
    if (keys.includes("effectSize")) {
      problems.push("expected effect size must be greater than 0");
    }
    if (keys.includes("conversionRate")) {
      problems.push(
        values.conversionRate === undefined
          ? "conversion rate is missing"
          : "conversion rate must be between 0% and 100%",
      );
    }
    if (keys.includes("mean")) problems.push("mean is missing");
    if (keys.includes("standardDeviation")) {
      problems.push(
        values.standardDeviation === undefined
          ? "standard deviation is missing"
          : "standard deviation must be greater than 0",
      );
    }
    if (keys.some((k) => PRIOR_KEYS.includes(k))) {
      problems.push("prior settings are missing");
    }
    if (problems.length) {
      sentences.push(`${name}: ${problems.join("; ")}.`);
    }
  });

  return sentences.length
    ? sentences.join(" ")
    : "Traffic or metric values are missing or out of range. Check the inputs for each metric.";
}

export function mergePowerCalculationOverrides(
  existing: PowerCalculationOverrides,
  input: PowerCalculationOverridesInput,
): PowerCalculationOverrides {
  const metrics = { ...existing.metrics };
  const result: PowerCalculationOverrides = { ...existing, metrics };

  if (input.usersPerWeek === null) {
    delete result.usersPerWeek;
  } else if (input.usersPerWeek !== undefined) {
    result.usersPerWeek = input.usersPerWeek;
  }

  Object.entries(input.metrics ?? {}).forEach(([id, values]) => {
    if (values === null) {
      delete metrics[id];
      return;
    }
    const merged: PowerCalculationMetricValues = { ...metrics[id] };
    (["mean", "standardDeviation", "conversionRate"] as const).forEach((k) => {
      const v = values[k];
      if (v === null) {
        delete merged[k];
      } else if (v !== undefined) {
        merged[k] = v;
      }
    });
    if (Object.keys(merged).length) {
      metrics[id] = merged;
    } else {
      delete metrics[id];
    }
  });

  return result;
}

export type TargetMDEOverride = { id: string; targetMDE?: number };

export type PowerSyncExperiment = {
  goalMetricIds: string[];
  variationWeights: number[];
  coverage: number;
  targetMDEOverrides: TargetMDEOverride[];
  identifierType?: string;
};

export type PowerSyncStatus = {
  unmeasuredMetricIds: string[];
  variationCountDiffers: boolean;
  weightsDiffer: boolean;
  coverageDiffers: boolean;
  identifierMismatch: { analysis: string; experiment: string } | null;
  targetMDEChanges: { metricId: string; current?: number; next: number }[];
  attached: boolean;
};

export function getPowerSyncStatus(
  calc: Pick<
    PowerCalculationSettings,
    "metrics" | "variationWeights" | "coverage" | "population" | "measured"
  >,
  experiment: PowerSyncExperiment,
): PowerSyncStatus {
  const calcIds = Object.keys(calc.metrics);
  const measured = calc.measured;
  const unmeasuredMetricIds =
    calc.population.type !== "manual" && measured
      ? calcIds.filter((id) => !(id in measured.metrics))
      : [];

  const variationCountDiffers =
    calc.variationWeights.length !== experiment.variationWeights.length;
  const weightsDiffer =
    variationCountDiffers ||
    calc.variationWeights.some((w, i) =>
      sharesDiffer(w, experiment.variationWeights[i]),
    );

  const analysisIdentifierType =
    calc.population.type === "manual" ? undefined : calc.population.userIdType;
  const identifierMismatch =
    analysisIdentifierType &&
    experiment.identifierType &&
    analysisIdentifierType !== experiment.identifierType
      ? {
          analysis: analysisIdentifierType,
          experiment: experiment.identifierType,
        }
      : null;

  const targetMDEChanges: PowerSyncStatus["targetMDEChanges"] = [];
  calcIds.forEach((metricId) => {
    if (!experiment.goalMetricIds.includes(metricId)) return;
    const current = experiment.targetMDEOverrides.find(
      (o) => o.id === metricId,
    )?.targetMDE;
    const next = calc.metrics[metricId].effectSize;
    if (current === undefined || numbersDiffer(current, next)) {
      targetMDEChanges.push({
        metricId,
        ...(current !== undefined ? { current } : {}),
        next,
      });
    }
  });

  return {
    unmeasuredMetricIds,
    variationCountDiffers,
    weightsDiffer,
    coverageDiffers: sharesDiffer(calc.coverage, experiment.coverage),
    identifierMismatch,
    targetMDEChanges,
    attached: calcIds.length > 0 && targetMDEChanges.length === 0,
  };
}

export function getTargetMDEsToAttach(
  calc: Pick<PowerCalculationInterface, "metrics" | "attachedTargetMDEs">,
  experiment: Pick<PowerSyncExperiment, "goalMetricIds" | "targetMDEOverrides">,
): {
  attachedTargetMDEs: Record<string, number>;
  targetMDEOverrides: TargetMDEOverride[];
} {
  const writing = Object.fromEntries(
    Object.entries(calc.metrics)
      .filter(([id]) => experiment.goalMetricIds.includes(id))
      .map(([id, m]) => [id, m.effectSize]),
  );
  const stillOwned = Object.fromEntries(
    Object.entries(calc.attachedTargetMDEs ?? {}).filter(
      ([id, targetMDE]) =>
        !(id in writing) &&
        experiment.targetMDEOverrides.some(
          (o) =>
            o.id === id &&
            o.targetMDE !== undefined &&
            !numbersDiffer(o.targetMDE, targetMDE),
        ),
    ),
  );
  const attachedTargetMDEs = { ...stillOwned, ...writing };
  const targetMDEOverrides = experiment.targetMDEOverrides.map((o) =>
    o.id in writing ? { ...o, targetMDE: writing[o.id] } : o,
  );
  Object.entries(writing).forEach(([id, targetMDE]) => {
    if (!targetMDEOverrides.some((o) => o.id === id)) {
      targetMDEOverrides.push({ id, targetMDE });
    }
  });
  return { attachedTargetMDEs, targetMDEOverrides };
}

export function getDetachedTargetMDEOverrides(
  calc: Pick<PowerCalculationInterface, "attachedTargetMDEs">,
  targetMDEOverrides: TargetMDEOverride[],
): TargetMDEOverride[] {
  const attached = calc.attachedTargetMDEs ?? {};
  return targetMDEOverrides.flatMap((o) => {
    const stillAsAttached =
      o.id in attached &&
      o.targetMDE !== undefined &&
      !numbersDiffer(o.targetMDE, attached[o.id]);
    if (!stillAsAttached) return [o];
    const rest = omit(o, "targetMDE");
    return Object.keys(rest).length > 1 ? [rest] : [];
  });
}

export function isPowerCalculationMetric(metric: ExperimentMetricDefinition) {
  return quantileMetricType(metric) === "";
}

export function getPowerGoalMetricIds(
  experiment: Pick<ExperimentInterface, "goalMetrics" | "datasource">,
  metricGroups: MetricGroupInterface[],
  getMetricById: (id: string) => ExperimentMetricDefinition | null | undefined,
): string[] {
  return Array.from(
    new Set(expandMetricGroups(experiment.goalMetrics ?? [], metricGroups)),
  ).filter((id) => {
    const metric = getMetricById(id);
    return (
      !!metric &&
      isPowerCalculationMetric(metric) &&
      metric.datasource === experiment.datasource
    );
  });
}

// Shared so the app can check an experiment's unsaved plan by the rule the server applies to the saved one.
export function getPowerCalculateBlockedReason(
  experiment: Pick<
    ExperimentInterface,
    "isClusterExperiment" | "datasource" | "goalMetrics"
  >,
  powerGoalMetricIds: string[],
): string | null {
  if (experiment.isClusterExperiment) {
    return "Power analysis is unavailable for cluster experiments.";
  }
  if (!experiment.datasource) {
    return "Select a Data Source for the experiment to estimate how long it needs to run.";
  }
  if (powerGoalMetricIds.length) return null;
  return experiment.goalMetrics?.length
    ? "None of this experiment's goal metrics can be used for power analysis. Quantile metrics and metrics from another Data Source are not supported."
    : "Add goal metrics to the experiment to estimate how long it needs to run.";
}
