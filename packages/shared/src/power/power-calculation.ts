import omit from "lodash/omit";
import type {
  FactTablePopulationStep,
  PopulationInterface,
} from "shared/validators";
import type {
  PowerCalculationInterface,
  PowerCalculationMetricValues,
  PowerCalculationOverrides,
  PowerCalculationOverridesInput,
} from "shared/types/power-calculation";
import { checkSavedPopulation } from "../enterprise/product-analytics/populations";
import { hasPopulationSourceType } from "../populations";
import {
  getInvalidPowerCalculationParams,
  InvalidPowerCalculationParam,
  MetricParams,
  PowerCalculationParams,
  PowerCalculationResults,
  powerMetricWeeks,
} from "./power";

export const POWER_CALCULATION_TARGET_POWER = 0.8;
export const POWER_CALCULATION_WEEKS = 9;
// How far back the population queries measure traffic and metric values.
export const POWER_CALCULATION_LOOKBACK_WEEKS = 8;

// The stored fields the math depends on. A full calculation satisfies this, and
// so does an unsaved edit of one, which is how the UI previews a change.
export type PowerCalculationSettings = Pick<
  PowerCalculationInterface,
  | "population"
  | "metrics"
  | "variationWeights"
  | "coverage"
  | "overrides"
  | "statsEngineSettings"
  | "alpha"
  | "measured"
  | "datasourceId"
  | "populationDataId"
>;

const EPSILON = 1e-9;
const numbersDiffer = (a: number, b: number) => Math.abs(a - b) > EPSILON;

/**
 * The number of equal-sized arms that gives each arm the traffic of the
 * smallest one. Power is limited by the smallest arm, and the math only ever
 * divides traffic by this number, so it does not need to be an integer.
 */
export function getEffectiveNumberOfVariations(variationWeights: number[]) {
  const total = variationWeights.reduce((sum, w) => sum + w, 0);
  const smallest = Math.min(...variationWeights);
  if (!(total > 0) || !(smallest > 0)) return variationWeights.length;
  return total / smallest;
}

/** Measured values with the user's overrides applied on top. */
export function getEffectivePowerInputs(
  calc: Pick<PowerCalculationSettings, "metrics" | "measured" | "overrides">,
): {
  usersPerWeek: number;
  metrics: Record<string, PowerCalculationMetricValues>;
} {
  const metrics: Record<string, PowerCalculationMetricValues> = {};
  Object.keys(calc.metrics).forEach((id) => {
    metrics[id] = {
      ...calc.measured?.metrics?.[id],
      ...calc.overrides.metrics?.[id],
    };
  });
  return {
    usersPerWeek:
      calc.overrides.usersPerWeek ?? calc.measured?.usersPerWeek ?? 0,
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

/** Turns a stored calculation into the inputs `powerMetricWeeks` takes. */
export function toPowerCalculationParams(
  calc: PowerCalculationSettings,
): PowerCalculationParams {
  const effective = getEffectivePowerInputs(calc);

  const metrics: Record<string, MetricParams> = {};
  Object.entries(calc.metrics).forEach(([id, m]) => {
    const { type, ...base } = m;
    const values = effective.metrics[id] ?? {};
    metrics[id] =
      type === "binomial"
        ? { ...base, type, conversionRate: values.conversionRate ?? 0 }
        : {
            ...base,
            type,
            mean: values.mean ?? 0,
            standardDeviation: values.standardDeviation ?? 0,
          };
  });

  return {
    metrics,
    nVariations: getEffectiveNumberOfVariations(calc.variationWeights),
    nWeeks: POWER_CALCULATION_WEEKS,
    alpha: calc.alpha,
    usersPerWeek: Math.round(effective.usersPerWeek * calc.coverage),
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

export function computePowerCalculationResults(
  calc: PowerCalculationSettings,
): PowerCalculationResults {
  if (!Object.keys(calc.metrics).length) {
    return { type: "error", description: "No metrics to calculate power for." };
  }
  const params = toPowerCalculationParams(calc);
  const invalid = getInvalidPowerCalculationParams(
    calc.statsEngineSettings.type,
    params,
  );
  if (invalid.length) {
    return {
      type: "error",
      description: describeInvalidPowerInputs(params, invalid),
    };
  }
  return powerMetricWeeks(params);
}

const PRIOR_KEYS: InvalidPowerCalculationParam["key"][] = [
  "overrideProper",
  "overridePriorLiftMean",
  "overridePriorLiftStandardDeviation",
  "metricProper",
  "metricPriorLiftMean",
  "metricPriorLiftStandardDeviation",
];

/**
 * Says which input stops the calculation, by metric name. A metric whose
 * measured values are all zero had no data for the population (for example,
 * it reads tables the population's units are not in), which gets its own
 * sentence because the fix is to change or remove the metric.
 */
export function describeInvalidPowerInputs(
  params: PowerCalculationParams,
  invalid: InvalidPowerCalculationParam[],
): string {
  const sentences: string[] = [];

  if (invalid.some((i) => !i.metricId && i.key === "usersPerWeek")) {
    sentences.push(
      "No users were found for this population. Check the population, or set users per week in Edit inputs.",
    );
  }

  const byMetric = new Map<string, InvalidPowerCalculationParam["key"][]>();
  invalid.forEach(({ metricId, key }) => {
    if (!metricId) return;
    byMetric.set(metricId, [...(byMetric.get(metricId) ?? []), key]);
  });

  byMetric.forEach((keys, metricId) => {
    const metric = params.metrics[metricId];
    const name = `"${metric?.name || metricId}"`;

    const noData =
      metric?.type === "binomial"
        ? !metric.conversionRate
        : !!metric && !metric.mean && !metric.standardDeviation;
    if (noData) {
      sentences.push(
        `${name} has no data for the users in this population. Check that it uses the same data as the population, set its values in Edit inputs, or remove it from the goal metrics.`,
      );
      return;
    }

    const problems: string[] = [];
    if (keys.includes("effectSize")) {
      problems.push("expected effect size must be greater than 0");
    }
    if (keys.includes("conversionRate")) {
      problems.push("conversion rate must be between 0% and 100%");
    }
    if (keys.includes("mean")) problems.push("mean is missing");
    if (keys.includes("standardDeviation")) {
      problems.push("standard deviation must be greater than 0");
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

/** Applies a request's overrides to the stored ones. `null` clears a value. */
export function mergePowerCalculationOverrides(
  existing: PowerCalculationOverrides,
  input: PowerCalculationOverridesInput,
): PowerCalculationOverrides {
  const result: PowerCalculationOverrides = {
    ...existing,
    metrics: { ...existing.metrics },
  };

  if (input.usersPerWeek === null) {
    delete result.usersPerWeek;
  } else if (input.usersPerWeek !== undefined) {
    result.usersPerWeek = input.usersPerWeek;
  }

  Object.entries(input.metrics ?? {}).forEach(([id, values]) => {
    if (!result.metrics) return;
    if (values === null) {
      delete result.metrics[id];
      return;
    }
    const merged: PowerCalculationMetricValues = { ...result.metrics[id] };
    (["mean", "standardDeviation", "conversionRate"] as const).forEach((k) => {
      const v = values[k];
      if (v === null) {
        delete merged[k];
      } else if (v !== undefined) {
        merged[k] = v;
      }
    });
    if (Object.keys(merged).length) {
      result.metrics[id] = merged;
    } else {
      delete result.metrics[id];
    }
  });

  return result;
}

/* -------------------------------------------------------------- sync status */

// The parts of an experiment a calculation is compared against.
export type PowerSyncExperiment = {
  // Goal metrics power can be calculated for, with metric groups expanded.
  goalMetricIds: string[];
  variationWeights: number[];
  coverage: number;
  targetMDEOverrides: { id: string; targetMDE?: number }[];
  // The identifier type the experiment is analysed by. Unset when its
  // assignment query cannot be found, which is then not compared.
  identifierType?: string;
};

export type PowerSyncStatus = {
  // Goal metrics on the experiment that the calculation does not cover.
  missingMetricIds: string[];
  // Metrics in the calculation that are no longer goal metrics.
  extraMetricIds: string[];
  // The calculation was built for a different set of goal metrics.
  stale: boolean;
  variationCountDiffers: boolean;
  weightsDiffer: boolean;
  coverageDiffers: boolean;
  // The population was measured per a different identifier type than the
  // experiment is analysed by. Allowed, but the estimate counts other units.
  identifierMismatch: { analysis: string; experiment: string } | null;
  // Target MDEs that Attach would write, for metrics still on the experiment.
  targetMDEChanges: { metricId: string; current?: number; next: number }[];
  // Every effect size already matches the experiment's target MDE.
  attached: boolean;
};

export function getPowerSyncStatus(
  calc: Pick<
    PowerCalculationInterface,
    "metrics" | "variationWeights" | "coverage" | "population"
  >,
  experiment: PowerSyncExperiment,
): PowerSyncStatus {
  const calcIds = Object.keys(calc.metrics);
  const missingMetricIds = experiment.goalMetricIds.filter(
    (id) => !calcIds.includes(id),
  );
  const extraMetricIds = calcIds.filter(
    (id) => !experiment.goalMetricIds.includes(id),
  );

  const variationCountDiffers =
    calc.variationWeights.length !== experiment.variationWeights.length;
  const weightsDiffer =
    variationCountDiffers ||
    calc.variationWeights.some((w, i) =>
      numbersDiffer(w, experiment.variationWeights[i]),
    );

  // Manual values were not measured per any identifier.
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
    if (extraMetricIds.includes(metricId)) return;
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
    missingMetricIds,
    extraMetricIds,
    stale: missingMetricIds.length > 0 || extraMetricIds.length > 0,
    variationCountDiffers,
    weightsDiffer,
    coverageDiffers: numbersDiffer(calc.coverage, experiment.coverage),
    identifierMismatch,
    targetMDEChanges,
    attached: calcIds.length > 0 && targetMDEChanges.length === 0,
  };
}

/**
 * The experiment's target MDE overrides after Attach: the calculation's effect
 * sizes for the metrics still on the experiment, every other override kept.
 */
export function getAttachedTargetMDEOverrides(
  calc: Pick<PowerCalculationInterface, "metrics">,
  experiment: Pick<PowerSyncExperiment, "goalMetricIds" | "targetMDEOverrides">,
): { id: string; targetMDE?: number }[] {
  const result = experiment.targetMDEOverrides.map((o) => ({ ...o }));
  Object.entries(calc.metrics).forEach(([id, m]) => {
    if (!experiment.goalMetricIds.includes(id)) return;
    const existing = result.find((o) => o.id === id);
    if (existing) {
      existing.targetMDE = m.effectSize;
    } else {
      result.push({ id, targetMDE: m.effectSize });
    }
  });
  return result;
}

/** The target MDEs Attach writes: one per calculation metric still on the experiment. */
export function getAttachedTargetMDEs(
  calc: Pick<PowerCalculationInterface, "metrics">,
  experiment: Pick<PowerSyncExperiment, "goalMetricIds">,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(calc.metrics)
      .filter(([id]) => experiment.goalMetricIds.includes(id))
      .map(([id, m]) => [id, m.effectSize]),
  );
}

/**
 * The experiment's target MDE overrides with the ones Attach wrote taken out.
 * A target the user changed since is theirs and stays; so does one set by
 * hand for a metric the calculation never attached. A calculation attached
 * before this was recorded falls back to its metrics. An override left with
 * nothing but an id is dropped.
 */
export function getDetachedTargetMDEOverrides(
  calc: Pick<PowerCalculationInterface, "metrics" | "attachedTargetMDEs">,
  targetMDEOverrides: { id: string; targetMDE?: number }[],
): { id: string; targetMDE?: number }[] {
  const attached = calc.attachedTargetMDEs;
  const wasAttached = (o: { id: string; targetMDE?: number }) =>
    attached
      ? o.id in attached &&
        o.targetMDE !== undefined &&
        !numbersDiffer(o.targetMDE, attached[o.id])
      : o.id in calc.metrics;
  return targetMDEOverrides.flatMap((o) => {
    if (!wasAttached(o)) return [o];
    const rest = omit(o, "targetMDE");
    return Object.keys(rest).length > 1 ? [rest] : [];
  });
}

/* ---------------------------------------------------------- saved Populations */

export type ResolvedPowerPopulation =
  | { ok: true; step: FactTablePopulationStep }
  | { ok: false; violations: string[] };

/**
 * Checks that a saved Population can be the population of a Power Calculation
 * on a Data Source, counted by an identifier type, and returns the step the
 * query runs. Shared so the picker offers exactly what the server accepts.
 */
export function resolvePowerPopulation(
  savedPopulation: Pick<
    PopulationInterface,
    "datasource" | "userIdTypes" | "steps"
  >,
  { datasource, userIdType }: { datasource: string; userIdType: string },
): ResolvedPowerPopulation {
  const resolved = checkSavedPopulation({
    savedPopulation,
    unit: userIdType,
    datasource,
  });
  if (!resolved.ok) {
    return {
      ok: false,
      violations: resolved.violations.map((v) =>
        // The shared check words this for a metric chart.
        v.replace("as the metrics", "as the experiment"),
      ),
    };
  }
  const { step } = resolved;
  // The queries read the Population's Fact Table, which one defined from an
  // experiment's exposures does not have.
  if (!hasPopulationSourceType(step, "factTable")) {
    return {
      ok: false,
      violations: [
        "Populations defined from an experiment are not supported for Power Calculations yet.",
      ],
    };
  }
  if (step.aggregateFilter) {
    return {
      ok: false,
      violations: [
        "Populations with a threshold are not supported for Power Calculations yet.",
      ],
    };
  }
  return { ok: true, step };
}
