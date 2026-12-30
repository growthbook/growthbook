import {
  computePowerCalculationResults,
  POWER_CALCULATION_WEEKS,
  PowerCalculationResults,
  PowerCalculationSettings,
  PowerSyncStatus,
} from "shared/power";
import { pluralize } from "shared/util";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  PowerCalculationInterface,
  PowerCalculationWithRun,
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

export function getUsersToPower(
  results: PowerCalculationResults | null,
): number | null {
  if (!results || results.type !== "success") return null;
  if (results.weekThreshold === undefined) return null;
  const users = results.weeks[results.weekThreshold - 1]?.users;
  return users === undefined ? null : Math.round(users);
}

export function getPowerResults(
  calc: PowerCalculationWithRun | null,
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

// The three settings the rail edits. Every save sends all of them, so the last save wins whole.
export type WhatIfBody = {
  metrics: Record<string, { effectSize: number }>;
  coverage: number;
  variationWeights: number[];
};

export function parseDraft(
  calc: PowerCalculationInterface,
  draft: RailDraft,
): {
  edits: Pick<
    PowerCalculationSettings,
    "metrics" | "coverage" | "variationWeights"
  >;
  // Null while any field is invalid
  body: WhatIfBody | null;
  invalidEffectSizes: string[];
  coverageError: string | null;
  weightsError: string | null;
  invalidWeights: number[];
} {
  // Text the user has not changed keeps the stored number, not its rounded display value.
  const stored = toDraft(calc);

  const metrics = { ...calc.metrics };
  const invalidEffectSizes: string[] = [];
  Object.keys(calc.metrics).forEach((id) => {
    const value = draft.effectSizes[id] ?? stored.effectSizes[id];
    if (value === stored.effectSizes[id]) return;
    const parsed = parseNumberInput(value);
    if (parsed === null || parsed <= 0) {
      invalidEffectSizes.push(id);
      return;
    }
    metrics[id] = { ...metrics[id], effectSize: parsed / 100 };
  });

  let coverage = calc.coverage;
  let coverageError: string | null = null;
  if (draft.coverage !== stored.coverage) {
    const parsed = parseNumberInput(draft.coverage);
    if (parsed !== null && parsed > 0 && parsed <= 100) {
      coverage = parsed / 100;
    } else {
      coverageError = "Traffic included must be above 0% and at most 100%.";
    }
  }

  let variationWeights = calc.variationWeights;
  let weightsError: string | null = null;
  let invalidWeights: number[] = [];
  if (draft.weights.join("|") !== stored.weights.join("|")) {
    const parsedWeights = draft.weights.map(parseNumberInput);
    const total = parsedWeights.reduce<number>((sum, w) => sum + (w ?? 0), 0);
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
      variationWeights = parsedWeights.map((w) => (w ?? 0) / 100);
    }
  }

  const valid = !invalidEffectSizes.length && !coverageError && !weightsError;
  return {
    edits: { metrics, coverage, variationWeights },
    body: valid
      ? {
          metrics: Object.fromEntries(
            Object.entries(metrics).map(([id, m]) => [
              id,
              { effectSize: m.effectSize },
            ]),
          ),
          coverage,
          variationWeights,
        }
      : null,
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
  resolve: "experiment" | "rerun" | "inputs";
};

const MAX_COMPARED_DIGITS = 4;

// Shows two values that differ with enough digits to see the difference.
function formatDistinct<T>(
  analysis: T,
  experiment: T,
  format: (value: T, digits: number) => string,
): { analysis: string; experiment: string } {
  for (let digits = 0; digits < MAX_COMPARED_DIGITS; digits++) {
    const shown = {
      analysis: format(analysis, digits),
      experiment: format(experiment, digits),
    };
    if (shown.analysis !== shown.experiment) return shown;
  }
  return {
    analysis: format(analysis, MAX_COMPARED_DIGITS),
    experiment: format(experiment, MAX_COMPARED_DIGITS),
  };
}

const formatShare = (value: number, digits: number) =>
  `${+(value * 100).toFixed(digits)}%`;

export const formatSplit = (weights: number[], digits = 0) =>
  weights.map((w) => +(w * 100).toFixed(digits)).join(" / ");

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
  if (syncStatus.unmeasuredMetricIds.length) {
    rows.push({
      setting: "Goal metrics",
      analysis: `Not measured: ${syncStatus.unmeasuredMetricIds
        .map((id) => calc.metrics[id]?.name ?? id)
        .join(", ")}`,
      experiment: pluralize(Object.keys(calc.metrics).length, "goal metric"),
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
      ...formatDistinct(calc.coverage, phase.coverage, formatShare),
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
      ...formatDistinct(
        calc.variationWeights,
        phase.variationWeights,
        formatSplit,
      ),
      resolve: "experiment",
    });
  }
  return rows;
}

// Advice names what an editor can do; a viewer only sees the differences.
export function describeOutOfSync(
  rows: OutOfSyncRow[],
  canEdit: boolean,
): {
  needsRerun: boolean;
  needsExperiment: boolean;
  needsInputs: boolean;
  advice: string;
} {
  const needsRerun = rows.some((r) => r.resolve === "rerun");
  const needsExperiment = rows.some((r) => r.resolve === "experiment");
  const needsInputs = rows.some((r) => r.resolve === "inputs");
  const advice = [
    needsRerun ? "Run the analysis again to measure every goal metric." : "",
    needsExperiment
      ? "Update the experiment to match, or reset these settings to the experiment's."
      : "",
    needsInputs
      ? "To measure the experiment's identifier type, open the analysis, then select New calculation from its menu."
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    needsRerun,
    needsExperiment,
    needsInputs,
    advice: canEdit ? advice : "",
  };
}

export const hasOverrides = (
  calc: Pick<PowerCalculationInterface, "overrides">,
) =>
  calc.overrides.usersPerWeek !== undefined ||
  Object.keys(calc.overrides.metrics ?? {}).length > 0;
