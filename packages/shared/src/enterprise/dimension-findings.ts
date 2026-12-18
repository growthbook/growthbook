import normal from "@stdlib/stats/base/dists/normal";
import { ExperimentReportResultDimension } from "shared/types/report";
import { SnapshotMetric } from "shared/types/experiment-snapshot";
import { DifferenceType } from "shared/types/stats";
import { getMetricRoleRank, MetricRoles } from "../experiments/metric-roles";
import type {
  DimensionFindingArm,
  DimensionFindingComputedRow,
  DimensionFindingRow,
  DimensionFindingTier,
  DimensionFindingsEntry,
  DimensionFindingsSettings,
} from "./validators/dimension-findings";

export const DEFAULT_DIMENSION_FINDINGS_SETTINGS: DimensionFindingsSettings = {
  fdrHigh: 0.01,
  fdrSome: 0.05,
};

export const MAX_DIMENSION_FINDING_ROWS = 20;

export function compareDimensionFindingRows(
  roles?: MetricRoles,
): (a: DimensionFindingComputedRow, b: DimensionFindingComputedRow) => number {
  // Without roles every row ranks alike, so the tier decides.
  const roleRank = (metricId: string) =>
    roles ? getMetricRoleRank(metricId, roles) : 0;
  const tierRank = (tier: DimensionFindingTier | null) =>
    tier === "high" ? 0 : tier === "some" ? 1 : 2;
  return (a, b) =>
    roleRank(a.metricId) - roleRank(b.metricId) ||
    tierRank(a.tier) - tierRank(b.tier) ||
    (a.sliceVsRest.pValueAdjusted ?? Infinity) -
      (b.sliceVsRest.pValueAdjusted ?? Infinity) ||
    b.gap - a.gap ||
    b.unitShare - a.unitShare;
}

/**
 * Orders rows most important first and keeps at most `limit` of them. Only the
 * strongest tier is surfaced for now; the rest stay stored, and still count
 * towards the correction family, which is computed before this runs.
 */
export function rankDimensionFindingRows(
  rows: DimensionFindingComputedRow[],
  { metricRoles, limit }: { metricRoles?: MetricRoles; limit?: number } = {},
): DimensionFindingComputedRow[] {
  const ranked = rows
    .filter((row) => row.tier === "high")
    .sort(compareDimensionFindingRows(metricRoles));
  return limit === undefined ? ranked : ranked.slice(0, limit);
}

function omitUndefined<T extends object>(row: T): T {
  return Object.fromEntries(
    Object.entries(row).filter(([, v]) => v !== undefined),
  ) as T;
}

// One arm's stored totals, or nothing when the arm has no result at all.
function toArm(
  stats: SnapshotMetric | undefined,
): DimensionFindingArm | undefined {
  if (!stats) return undefined;
  const arm = omitUndefined({
    value: stats.value,
    denominator: stats.denominator,
    cr: stats.cr,
    users: stats.users,
    stats: stats.stats,
  });
  return Object.keys(arm).length > 0 ? arm : undefined;
}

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

function getPValue(z: number): number {
  return 2 * normal.cdf(-Math.abs(z), 0, 1);
}

function testSliceAgainstRest(
  slices: TestedSlice[],
  k: number,
  minSampleSize: number,
): number | null {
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
  return Number.isFinite(z) ? z : null;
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
 * What one dimension stores: a row per metric, non-baseline variation and
 * value, testing the value's effect against the rest of the dimension, and the
 * counts of the tests run on goal and guardrail metrics. `results` and
 * `overall` must be the same analysis with the first variation as its baseline,
 * and `variationIds` must be in the order of their variations.
 *
 * Throws unless the analysis is relative: the weights of the rest are the
 * baseline metric totals, which only combine relative lifts, and a scaled
 * effect grows with the size of its slice.
 *
 * A value whose SRM p-value is below `srmThreshold` gets no rows. A value is
 * not tested when it or the rest is below the metric's entry in
 * `minSampleSizes`; a metric without an entry has no minimum. The metrics in
 * `quantileMetricIds` are never tested.
 *
 * A row is only kept when a later read could show it: its interval is apart
 * from the overall one, or it is a counted test with a p-value at or below
 * `fdrSome`. Correcting never lowers a p-value, so no other row can get a tier.
 */
export function getDimensionFindingRows({
  differenceType,
  results,
  overall,
  variationIds,
  metricIds,
  goalMetricIds,
  guardrailMetricIds,
  quantileMetricIds,
  minSampleSizes,
  srmThreshold,
  fdrSome,
}: {
  differenceType: DifferenceType;
  results: ExperimentReportResultDimension[];
  overall: ExperimentReportResultDimension;
  variationIds: string[];
  metricIds: string[];
  goalMetricIds: string[];
  guardrailMetricIds: string[];
  quantileMetricIds: string[];
  minSampleSizes: Record<string, number>;
  srmThreshold: number;
  fdrSome: number;
}): Pick<DimensionFindingsEntry, "testsRun" | "testsByMetric"> & {
  findings: DimensionFindingRow[];
} {
  if (differenceType !== "relative") {
    // The methods here could be extended to absolute analyses but that is unnecessary
    // for the first version of dimension findings.
    throw new Error(
      `Dimension findings need a relative analysis, not ${differenceType}`,
    );
  }

  const units = results.map((result) =>
    result.variations.reduce((sum, variation) => sum + variation.users, 0),
  );
  const totalUnits = units.reduce((sum, n) => sum + n, 0);
  const familyMetricIds = new Set([...goalMetricIds, ...guardrailMetricIds]);

  let testsRun = 0;
  const testsByMetric: Record<string, number> = {};
  const findings: DimensionFindingRow[] = [];
  metricIds.forEach((metricId) => {
    for (
      let variationIndex = 1;
      variationIndex < variationIds.length;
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
        const baselineStats = result.variations[0]?.metrics[metricId];

        const bounds = getBounds(stats.ci);
        const k = tested.findIndex(
          (slice) => slice.resultIndex === resultIndex,
        );
        const z =
          k === -1
            ? null
            : testSliceAgainstRest(tested, k, minSampleSizes[metricId] ?? 0);
        const gap = getIntervalGap(bounds, overallBounds);

        const counted = z !== null && familyMetricIds.has(metricId);
        if (counted) {
          testsRun += 1;
          testsByMetric[metricId] = (testsByMetric[metricId] ?? 0) + 1;
        }
        if (!(gap > 0) && !(counted && getPValue(z) <= fdrSome)) return;

        findings.push({
          metricId,
          variationId: variationIds[variationIndex],
          value: result.name,
          unitShare: totalUnits > 0 ? units[resultIndex] / totalUnits : 0,
          gap,
          sliceVsRest: { z },
          slice: omitUndefined({
            lift: stats.expected ?? null,
            ciLower: bounds[0],
            ciUpper: bounds[1],
            pValue: stats.pValue,
            pValueAdjusted: stats.pValueAdjusted,
            ciAdjusted: stats.ciAdjusted
              ? getBounds(stats.ciAdjusted)
              : undefined,
            chanceToWin: stats.chanceToWin,
            uplift: stats.uplift,
            variation: toArm(stats),
            baseline: toArm(baselineStats),
          }),
        });
      });
    }
  });
  return { testsRun, testsByMetric, findings };
}

function getTier(
  pValueAdjusted: number | null,
  settings: DimensionFindingsSettings,
): DimensionFindingTier | null {
  if (pValueAdjusted === null) return null;
  if (pValueAdjusted <= settings.fdrHigh) return "high";
  if (pValueAdjusted <= settings.fdrSome) return "some";
  return null;
}

/**
 * Corrects the tests of every succeeded dimension together and keeps the rows
 * worth showing. A row is a corrected test when it has a `z` and its dimension
 * counted tests for its metric. The rows must have been stored with
 * `settings.fdrSome`.
 */
export function combineDimensionFindings({
  dimensions,
  settings,
}: {
  dimensions: Record<string, DimensionFindingsEntry>;
  settings: DimensionFindingsSettings;
}): {
  status: "analyzing" | "done";
  familySize: number;
  testsByMetric: Record<string, number>;
  rows: DimensionFindingComputedRow[];
} {
  const entries = Object.entries(dimensions);
  let familySize = 0;
  const testsByMetric: Record<string, number> = {};
  const stored: (DimensionFindingRow & { dimensionId: string })[] = [];
  const tests: { index: number; pValue: number }[] = [];
  entries.forEach(([dimensionId, entry]) => {
    if (entry.status !== "succeeded") return;
    familySize += entry.testsRun;
    const countedMetricIds = new Set(Object.keys(entry.testsByMetric));
    countedMetricIds.forEach((metricId) => {
      testsByMetric[metricId] =
        (testsByMetric[metricId] ?? 0) + entry.testsByMetric[metricId];
    });
    (entry.findings ?? []).forEach((row) => {
      const z = row.sliceVsRest.z;
      if (z !== null && countedMetricIds.has(row.metricId)) {
        tests.push({ index: stored.length, pValue: getPValue(z) });
      }
      stored.push({ ...row, dimensionId });
    });
  });

  // Benjamini-Hochberg over the whole family, of which only the smallest
  // p-values are stored. Their ranks are those in the whole family, and a
  // dropped test cannot bring an adjusted p-value to fdrSome or below, so
  // every adjusted p-value at or below fdrSome is exact.
  tests.sort((a, b) => a.pValue - b.pValue);
  const adjusted = new Map<number, number>();
  let smallest = 1;
  for (let i = tests.length - 1; i >= 0; i--) {
    smallest = Math.min(smallest, (tests[i].pValue * familySize) / (i + 1));
    if (smallest <= settings.fdrSome) adjusted.set(tests[i].index, smallest);
  }

  const rows = stored.map((row, i) => {
    const pValueAdjusted = adjusted.get(i) ?? null;
    return {
      ...row,
      // The correction sits beside the test it corrects.
      sliceVsRest: { ...row.sliceVsRest, pValueAdjusted },
      tier: getTier(pValueAdjusted, settings),
    };
  });

  return {
    status: entries.some(([, entry]) => entry.status === "pending")
      ? "analyzing"
      : "done",
    familySize,
    testsByMetric,
    rows: rows.filter((row) => row.tier !== null || row.gap > 0),
  };
}
