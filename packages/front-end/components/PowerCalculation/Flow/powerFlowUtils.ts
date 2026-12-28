import {
  computePowerCalculationResults,
  POWER_CALCULATION_WEEKS,
  PowerCalculationResults,
  PowerCalculationSettings,
  PowerSyncStatus,
} from "shared/power";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  PowerCalculationInterface,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";

export const weeksToDays = (weeks: number) => weeks * 7;
export const MAX_POWER_DAYS = weeksToDays(POWER_CALCULATION_WEEKS);

const percentFormatter = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 1,
});
const numberFormatter = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 2,
});
const integerFormatter = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 0,
});

const compactFormatter = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumSignificantDigits: 3,
});

export const formatCompact = (v: number) =>
  compactFormatter.format(v).toLowerCase();
export const formatPercent = (v: number) => percentFormatter.format(v);
export const formatNumber = (v: number) => numberFormatter.format(v);
export const formatInteger = (v: number) => integerFormatter.format(v);

// Percent shown in an input: 0.05 -> "5", without float noise like 5.000001.
export const toPercentInput = (v: number) => String(+(v * 100).toFixed(4));

export function parseNumberInput(value: string): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function getDaysToPower(
  results: PowerCalculationResults | null,
): number | null {
  if (!results || results.type !== "success") return null;
  return results.weekThreshold !== undefined
    ? weeksToDays(results.weekThreshold)
    : null;
}

/** Users exposed by the time every goal metric is powered; null if never. */
export function getUsersToPower(
  results: PowerCalculationResults | null,
): number | null {
  if (!results || results.type !== "success") return null;
  if (results.weekThreshold === undefined) return null;
  const users = results.weeks[results.weekThreshold - 1]?.users;
  return users === undefined ? null : Math.round(users);
}

export function getPowerResults(
  calc: PowerCalculationInterface | null,
  edits: Partial<PowerCalculationSettings> = {},
): PowerCalculationResults | null {
  if (!calc || calc.status !== "success") return null;
  return computePowerCalculationResults({ ...calc, ...edits });
}

// Strings, so a half-typed number is not lost.
export type RailDraft = {
  effectSizes: Record<string, string>;
  coverage: string;
  weights: string[];
};

export function toDraft(calc: PowerCalculationInterface): RailDraft {
  const total = calc.variationWeights.reduce((sum, w) => sum + w, 0) || 1;
  return {
    effectSizes: Object.fromEntries(
      Object.entries(calc.metrics).map(([id, m]) => [
        id,
        toPercentInput(m.effectSize),
      ]),
    ),
    coverage: toPercentInput(calc.coverage),
    weights: calc.variationWeights.map((w) => toPercentInput(w / total)),
  };
}

// Whether a rail input still means the stored value it was last synced to,
// under the same tolerances a save uses, so a value the server normalised
// (33.33 → 0.3333) still counts as untouched. An input that does not parse is
// an edit in progress and never counts as untouched.
const sameFraction = (input: string, stored: number, tolerance = 1e-9) => {
  const parsed = parseNumberInput(input);
  return parsed !== null && Math.abs(parsed / 100 - stored) < tolerance;
};

/**
 * The draft after a newer calculation arrives: each field takes the stored
 * value unless the user has moved it away from the value it was last synced
 * to, so a save of one field never undoes what is being typed in another.
 */
export function mergeStoredDraft(
  draft: RailDraft,
  previous: PowerCalculationInterface,
  next: PowerCalculationInterface,
): RailDraft {
  const stored = toDraft(next);
  const effectSizes = Object.fromEntries(
    Object.entries(stored.effectSizes).map(([id, value]) => {
      const typed = draft.effectSizes[id];
      const before = previous.metrics[id]?.effectSize;
      const untouched =
        typed === undefined ||
        before === undefined ||
        sameFraction(typed, before);
      return [id, untouched ? value : typed];
    }),
  );
  const coverage = sameFraction(draft.coverage, previous.coverage)
    ? stored.coverage
    : draft.coverage;
  const previousTotal =
    previous.variationWeights.reduce((sum, w) => sum + w, 0) || 1;
  const weightsUntouched =
    draft.weights.length === previous.variationWeights.length &&
    draft.weights.every((w, i) =>
      sameFraction(w, previous.variationWeights[i] / previousTotal, 1e-4),
    );
  return {
    effectSizes,
    coverage,
    weights: weightsUntouched ? stored.weights : draft.weights,
  };
}

export function parseDraft(
  calc: PowerCalculationInterface,
  draft: RailDraft,
): {
  edits: Pick<
    PowerCalculationSettings,
    "metrics" | "coverage" | "variationWeights"
  >;
  body: UpdatePowerCalculationBody;
  /** Metric ids whose typed effect size cannot be saved. */
  invalidEffectSizes: string[];
  coverageError: string | null;
  weightsError: string | null;
  /** Indexes of the variation fields the weights error is about. */
  invalidWeights: number[];
} {
  const body: UpdatePowerCalculationBody = {};

  // An invalid value is kept out of the edits and the body, so the result
  // and a save use the stored value meanwhile; it is reported so the rail
  // can mark it and Attach can wait for it.
  const metrics = { ...calc.metrics };
  const invalidEffectSizes: string[] = [];
  Object.entries(draft.effectSizes).forEach(([id, value]) => {
    if (!metrics[id]) return;
    const parsed = parseNumberInput(value);
    if (parsed === null || parsed <= 0) {
      invalidEffectSizes.push(id);
      return;
    }
    const effectSize = parsed / 100;
    if (Math.abs(effectSize - metrics[id].effectSize) < 1e-9) return;
    metrics[id] = { ...metrics[id], effectSize };
    body.metrics = { ...body.metrics, [id]: { effectSize } };
  });

  let coverage = calc.coverage;
  let coverageError: string | null = null;
  const parsedCoverage = parseNumberInput(draft.coverage);
  if (parsedCoverage !== null && parsedCoverage > 0 && parsedCoverage <= 100) {
    if (Math.abs(parsedCoverage / 100 - coverage) > 1e-9) {
      coverage = parsedCoverage / 100;
      body.coverage = coverage;
    }
  } else {
    coverageError = "Traffic included must be between 0% and 100%.";
  }

  let variationWeights = calc.variationWeights;
  let weightsError: string | null = null;
  const parsedWeights = draft.weights.map(parseNumberInput);
  const total = parsedWeights.reduce<number>((sum, w) => sum + (w ?? 0), 0);
  let invalidWeights: number[] = [];
  const outOfRange = parsedWeights.flatMap((w, i) =>
    w === null || w <= 0 || w >= 100 ? [i] : [],
  );
  if (outOfRange.length) {
    weightsError =
      "Every variation needs a share of traffic above 0% and below 100%.";
    invalidWeights = outOfRange;
  } else if (Math.abs(total - 100) > 0.1) {
    weightsError = `Variations add up to ${+total.toFixed(2)}%. They must add up to 100%.`;
    invalidWeights = parsedWeights.map((_, i) => i);
  } else {
    const next = parsedWeights.map((w) => (w ?? 0) / 100);
    const changed =
      next.length !== variationWeights.length ||
      next.some((w, i) => Math.abs(w - variationWeights[i]) > 1e-4);
    if (changed) {
      variationWeights = next;
      body.variationWeights = next;
    }
  }

  return {
    edits: { metrics, coverage, variationWeights },
    body,
    invalidEffectSizes,
    coverageError,
    weightsError,
    invalidWeights,
  };
}

export type OutOfSyncRow = {
  setting: string;
  analysis: string;
  experiment: string;
  // How it is brought back in line: by changing the experiment (or resetting
  // to it), by running the queries again, or by choosing other inputs.
  resolve: "experiment" | "rerun" | "inputs";
};

export const formatSplit = (weights: number[]) =>
  weights.map((w) => Math.round(w * 100)).join(" / ");

export function getOutOfSyncRows(
  syncStatus: PowerSyncStatus | null,
  calc: Pick<
    PowerCalculationInterface,
    "metrics" | "variationWeights" | "coverage"
  >,
  experiment: Pick<ExperimentInterfaceStringDates, "phases">,
): OutOfSyncRow[] {
  if (!syncStatus) return [];
  const rows: OutOfSyncRow[] = [];
  const metricCount = Object.keys(calc.metrics).length;
  if (syncStatus.missingMetricIds.length || syncStatus.extraMetricIds.length) {
    const onExperiment =
      metricCount -
      syncStatus.extraMetricIds.length +
      syncStatus.missingMetricIds.length;
    rows.push({
      setting: "Goal metrics",
      analysis: String(metricCount),
      experiment: String(onExperiment),
      resolve: "rerun",
    });
  }
  if (syncStatus.identifierMismatch) {
    rows.push({
      setting: "Identifier type",
      analysis: syncStatus.identifierMismatch.analysis,
      experiment: syncStatus.identifierMismatch.experiment,
      resolve: "inputs",
    });
  }
  const phase = experiment.phases[experiment.phases.length - 1];
  if (!phase) return rows;
  if (syncStatus.coverageDiffers) {
    rows.push({
      setting: "Traffic included",
      analysis: formatPercent(calc.coverage),
      experiment: formatPercent(phase.coverage),
      resolve: "experiment",
    });
  }
  if (syncStatus.variationCountDiffers) {
    rows.push({
      setting: "Variations",
      analysis: String(calc.variationWeights.length),
      experiment: String(phase.variationWeights.length),
      resolve: "experiment",
    });
  } else if (syncStatus.weightsDiffer) {
    rows.push({
      setting: "Traffic split",
      analysis: formatSplit(calc.variationWeights),
      experiment: formatSplit(phase.variationWeights),
      resolve: "experiment",
    });
  }
  return rows;
}

export function describeOutOfSync(rows: OutOfSyncRow[]): {
  needsRerun: boolean;
  needsExperiment: boolean;
  needsInputs: boolean;
  advice: string;
} {
  const needsRerun = rows.some((r) => r.resolve === "rerun");
  const needsExperiment = rows.some((r) => r.resolve === "experiment");
  const needsInputs = rows.some((r) => r.resolve === "inputs");
  const settingsAdvice =
    needsRerun && needsExperiment
      ? "Update the experiment to match, or re-run the analysis."
      : needsRerun
        ? "Re-run the analysis to include the new goal metrics."
        : needsExperiment
          ? "Update the experiment to match, or reset these settings to the experiment's."
          : "";
  const inputsAdvice = needsInputs
    ? "To measure the experiment's identifier type, open the analysis and select Edit inputs."
    : "";
  return {
    needsRerun,
    needsExperiment,
    needsInputs,
    advice: [settingsAdvice, inputsAdvice].filter(Boolean).join(" "),
  };
}

export const hasOverrides = (
  calc: Pick<PowerCalculationInterface, "overrides">,
) =>
  calc.overrides.usersPerWeek !== undefined ||
  Object.keys(calc.overrides.metrics ?? {}).length > 0;
