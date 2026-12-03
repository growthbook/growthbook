import {
  computePowerCalculationResults,
  PowerCalculationResults,
  PowerCalculationSettings,
} from "shared/power";
import { PowerCalculationInterface } from "shared/types/power-calculation";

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

// 20600 -> "20.6k", for a column that has no room for the full number.
export const formatCompact = (v: number) =>
  compactFormatter.format(v).toLowerCase();
export const formatPercent = (v: number) => percentFormatter.format(v);
export const formatNumber = (v: number) => numberFormatter.format(v);
export const formatInteger = (v: number) => integerFormatter.format(v);

// Percent shown in an input: 0.05 -> "5", without float noise like 5.000001.
export const toPercentInput = (v: number) => String(+(v * 100).toFixed(4));

// A number typed into an input, or null while it is empty or not a number.
export function parseNumberInput(value: string): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// Days until every metric reaches the target power, or null if it takes
// longer than the weeks the calculation looks at.
export function getDaysToPower(
  results: PowerCalculationResults | null,
): number | null {
  if (!results || results.type !== "success") return null;
  return results.weekThreshold !== undefined ? results.weekThreshold * 7 : null;
}

// Results for a finished calculation, computed in the browser with the same
// shared function the server uses.
export function getPowerResults(
  calc: PowerCalculationInterface | null,
  edits: Partial<PowerCalculationSettings> = {},
): PowerCalculationResults | null {
  if (!calc || calc.status !== "success") return null;
  return computePowerCalculationResults({ ...calc, ...edits });
}

export function getStatisticsLabel(
  calc: Pick<PowerCalculationInterface, "statsEngineSettings" | "alpha">,
): string {
  if (calc.statsEngineSettings.type === "bayesian") {
    return `Bayesian · ${formatPercent(1 - calc.alpha)} chance to win`;
  }
  return `Frequentist · ${formatNumber(calc.alpha)} p-value threshold${
    calc.statsEngineSettings.sequentialTesting ? " · sequential testing" : ""
  }`;
}
