import normal from "@stdlib/stats/base/dists/normal";
import { ExperimentReportResultDimension } from "shared/types/report";
import { IndexedPValue } from "shared/types/stats";
import { adjustPValuesBenjaminiHochberg } from "../experiments/experiments";
import type {
  ExperimentSignalRow,
  ExperimentSignalTier,
} from "./validators/experiment-signals";

const HIGH_TIER_P_VALUE = 0.01;
const SOME_TIER_P_VALUE = 0.05;

type Bounds = [number | null, number | null];

// A null or infinite bound is an open side.
function getBounds(ci?: readonly (number | null)[]): Bounds {
  const bound = (x: number | null | undefined) =>
    typeof x === "number" && Number.isFinite(x) ? x : null;
  return [bound(ci?.[0]), bound(ci?.[1])];
}

function getIntervalGap(slice: Bounds, overall: Bounds): number {
  return Math.max(
    0,
    slice[0] !== null && overall[1] !== null ? slice[0] - overall[1] : 0,
    overall[0] !== null && slice[1] !== null ? overall[0] - slice[1] : 0,
  );
}

type TestedSlice = {
  resultIndex: number;
  weight: number;
  variationTotal: number;
  pointEstimate: number;
  variance: number;
};

// The rule of hasEnoughData, on the metric totals of a slice or of the rest.
function meetsMinSampleSize(
  baselineTotal: number,
  variationTotal: number,
  minSampleSize: number,
): boolean {
  if (!baselineTotal || !variationTotal) return false;
  return Math.max(baselineTotal, variationTotal) >= minSampleSize;
}

function testSliceAgainstRest(
  slices: TestedSlice[],
  k: number,
  minSampleSize: number,
): { z: number; pValue: number } | null {
  let weightRest = 0;
  let variationTotalRest = 0;
  let effectRest = 0;
  let varianceRest = 0;
  slices.forEach((slice, j) => {
    if (j === k) return;
    weightRest += slice.weight;
    variationTotalRest += slice.variationTotal;
    effectRest += slice.weight * slice.pointEstimate;
    varianceRest += slice.weight ** 2 * slice.variance;
  });
  if (
    !meetsMinSampleSize(
      slices[k].weight,
      slices[k].variationTotal,
      minSampleSize,
    ) ||
    !meetsMinSampleSize(weightRest, variationTotalRest, minSampleSize)
  ) {
    return null;
  }
  effectRest /= weightRest;
  varianceRest /= weightRest ** 2;

  const z =
    (slices[k].pointEstimate - effectRest) /
    Math.sqrt(slices[k].variance + varianceRest);
  if (!Number.isFinite(z)) return null;
  return { z, pValue: 2 * normal.cdf(-Math.abs(z), 0, 1) };
}

// The slices of one metric and variation that can be tested against each
// other, or none when a test would not be valid.
function getTestedSlices(
  results: ExperimentReportResultDimension[],
  metricId: string,
  variationIndex: number,
): TestedSlice[] {
  const tested: TestedSlice[] = [];
  for (const [resultIndex, result] of results.entries()) {
    // The baseline's metric total: weighting slice lifts by it reproduces the
    // overall relative lift.
    const weight = result.variations[0]?.metrics[metricId]?.value ?? 0;
    if (!(weight > 0)) continue;
    const stats = result.variations[variationIndex]?.metrics[metricId];
    const moments = stats?.effectMoments ?? null;
    if (!stats || moments === null) return [];
    tested.push({
      resultIndex,
      weight,
      variationTotal: stats.value,
      pointEstimate: moments.pointEstimate,
      variance: moments.standardError ** 2,
    });
  }
  return tested.length > 1 ? tested : [];
}

/**
 * One row per metric, non-baseline variation and value of a dimension, testing
 * the value's effect against the rest of the dimension. `results` and `overall`
 * must be the same analysis with the first variation as its baseline.
 *
 * A value whose SRM p-value is below `srmThreshold` gets no rows. A value is
 * not tested when it or the rest is below the metric's entry in
 * `minSampleSizes`; a metric without an entry has no minimum. The metrics in
 * `quantileMetricIds` are never tested.
 */
export function getDimensionSignalRows({
  dimension,
  results,
  overall,
  metricIds,
  quantileMetricIds,
  minSampleSizes,
  srmThreshold,
}: {
  dimension: string;
  results: ExperimentReportResultDimension[];
  overall: ExperimentReportResultDimension;
  metricIds: string[];
  quantileMetricIds: string[];
  minSampleSizes: Record<string, number>;
  srmThreshold: number;
}): ExperimentSignalRow[] {
  const units = results.map((result) =>
    result.variations.reduce((sum, variation) => sum + variation.users, 0),
  );
  const totalUnits = units.reduce((sum, n) => sum + n, 0);
  const numVariations = Math.max(
    0,
    ...results.map((result) => result.variations.length),
  );

  const rows: ExperimentSignalRow[] = [];
  metricIds.forEach((metricId) => {
    for (
      let variationIndex = 1;
      variationIndex < numVariations;
      variationIndex++
    ) {
      const overallStats =
        overall.variations[variationIndex]?.metrics[metricId];
      // A failed result carries placeholder zeros, not an interval.
      const overallBounds = getBounds(
        overallStats?.errorMessage ? undefined : overallStats?.ci,
      );
      // The quantile lifts of slices do not average to the lift of the rest.
      const tested = quantileMetricIds.includes(metricId)
        ? []
        : getTestedSlices(results, metricId, variationIndex);

      results.forEach((result, resultIndex) => {
        if (result.srm < srmThreshold) return;
        const stats = result.variations[variationIndex]?.metrics[metricId];
        if (!stats || stats.errorMessage) return;

        const bounds = getBounds(stats.ci);
        const k = tested.findIndex(
          (slice) => slice.resultIndex === resultIndex,
        );
        const test =
          k === -1
            ? null
            : testSliceAgainstRest(tested, k, minSampleSizes[metricId] ?? 0);

        rows.push({
          dimension,
          dimensionValue: result.name,
          metricId,
          variationIndex,
          lift: stats.expected ?? null,
          ciLower: bounds[0],
          ciUpper: bounds[1],
          unitShare: totalUnits > 0 ? units[resultIndex] / totalUnits : 0,
          z: test?.z ?? null,
          pValue: test?.pValue ?? null,
          pValueAdjusted: null,
          gap: getIntervalGap(bounds, overallBounds),
          tier: null,
        });
      });
    }
  });
  return rows;
}

function getTier(pValueAdjusted: number | null): ExperimentSignalTier | null {
  if (pValueAdjusted === null) return null;
  if (pValueAdjusted <= HIGH_TIER_P_VALUE) return "high";
  if (pValueAdjusted <= SOME_TIER_P_VALUE) return "some";
  return null;
}

/**
 * Corrects the tests of every dimension together and keeps the rows worth
 * showing. Only goal and guardrail metrics are in the corrected family.
 */
export function getExperimentSignals({
  rows,
  goalMetricIds,
  guardrailMetricIds,
}: {
  rows: ExperimentSignalRow[];
  goalMetricIds: string[];
  guardrailMetricIds: string[];
}): {
  rows: ExperimentSignalRow[];
  familySize: number;
  testsByMetric: Record<string, number>;
  testsRun: Record<string, number>;
} {
  const familyMetricIds = new Set([...goalMetricIds, ...guardrailMetricIds]);
  const testsByMetric: Record<string, number> = {};
  const testsRun: Record<string, number> = {};
  const pValues: IndexedPValue[] = [];
  rows.forEach((row, i) => {
    testsRun[row.dimension] ??= 0;
    if (row.pValue === null || !familyMetricIds.has(row.metricId)) return;
    pValues.push({
      pValue: row.pValue,
      index: [i, row.variationIndex, row.metricId],
    });
    testsByMetric[row.metricId] = (testsByMetric[row.metricId] ?? 0) + 1;
    testsRun[row.dimension] += 1;
  });

  const adjusted = new Map<number, number>();
  if (pValues.length > 0) {
    adjustPValuesBenjaminiHochberg(pValues).forEach((p) =>
      adjusted.set(p.index[0], p.pValue),
    );
  }

  const signals = rows.map((row, i) => {
    const pValueAdjusted = adjusted.get(i) ?? null;
    return { ...row, pValueAdjusted, tier: getTier(pValueAdjusted) };
  });

  return {
    rows: signals.filter((row) => row.tier !== null || row.gap > 0),
    familySize: pValues.length,
    testsByMetric,
    testsRun,
  };
}
