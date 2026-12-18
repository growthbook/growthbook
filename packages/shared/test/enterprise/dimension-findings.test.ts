import normal from "@stdlib/stats/base/dists/normal";
import {
  DEFAULT_DIMENSION_FINDINGS_SETTINGS,
  DimensionFindingComputedRow,
  DimensionFindingsEntry,
  dimensionFindingComputedRow,
  dimensionFindingRow,
  dimensionFindingsEntry,
  getDimensionFindingRows,
  combineDimensionFindings,
  rankDimensionFindingRows,
} from "shared/enterprise";
import { adjustPValuesBenjaminiHochberg } from "shared/experiments";
import { SnapshotMetric } from "shared/types/experiment-snapshot";
import { ExperimentReportResultDimension } from "shared/types/report";

const UNITS = 10000;

// A treatment result with a 95% interval around its lift.
function stat(lift: number, se: number): SnapshotMetric {
  return {
    value: 0,
    cr: 0,
    users: 0,
    expected: lift,
    ci: [lift - 1.96 * se, lift + 1.96 * se],
    effectMoments: { pointEstimate: lift, standardError: se },
  };
}

// One dimension value. Every baseline mean is 1, so a slice's weight is its
// share of units.
function slice(
  name: string,
  share: number,
  ...treatments: Record<string, SnapshotMetric>[]
): ExperimentReportResultDimension {
  const users = share * UNITS;
  const baseline: SnapshotMetric = { value: users, cr: 1, users };
  return {
    name,
    srm: 1,
    variations: [
      {
        users,
        metrics: Object.fromEntries(
          Object.keys(treatments[0]).map((id) => [id, baseline]),
        ),
      },
      ...treatments.map((metrics) => ({
        users,
        metrics: Object.fromEntries(
          Object.entries(metrics).map(([id, metric]) => [
            id,
            { ...metric, value: users, users },
          ]),
        ),
      })),
    ],
  };
}

type FindingRowsArgs = Parameters<typeof getDimensionFindingRows>[0];

// One treatment, `goal` as the only corrected metric, and no gates or row
// filter unless a test sets them.
function findingRows(
  args: Pick<FindingRowsArgs, "results" | "overall" | "metricIds"> &
    Partial<FindingRowsArgs>,
) {
  return getDimensionFindingRows({
    differenceType: "relative",
    variationIds: ["control", "treatment"],
    goalMetricIds: ["goal"],
    guardrailMetricIds: [],
    quantileMetricIds: [],
    minSampleSizes: {},
    srmThreshold: 0,
    fdrSome: 1,
    ...args,
  });
}

const overallOf = (
  ...treatments: Record<string, SnapshotMetric>[]
): ExperimentReportResultDimension => slice("", 1, ...treatments);

function flatten<
  T extends { value: string; sliceVsRest: object; slice: object },
>(row: T) {
  const { sliceVsRest, slice, ...rest } = row as T & {
    sliceVsRest: Record<string, unknown>;
    slice: Record<string, unknown> & {
      variation?: Record<string, unknown>;
      baseline?: Record<string, unknown>;
    };
  };
  const { variation, baseline, ...sliceRest } = slice;
  return {
    ...rest,
    ...sliceVsRest,
    ...sliceRest,
    ...(variation
      ? {
          metricValue: variation.value,
          denominator: variation.denominator,
          cr: variation.cr,
          users: variation.users,
          stats: variation.stats,
        }
      : {}),
    ...(baseline
      ? {
          baselineMetricValue: baseline.value,
          baselineDenominator: baseline.denominator,
          baselineCr: baseline.cr,
          baselineUsers: baseline.users,
          baselineStats: baseline.stats,
        }
      : {}),
  };
}

function rowsByValue<
  T extends { value: string; sliceVsRest: object; slice: object },
>(rows: T[]) {
  return Object.fromEntries(rows.map((row) => [row.value, flatten(row)]));
}

const country = [
  slice("US", 0.5, { goal: stat(9.8, 1.13) }),
  slice("UK", 0.25, { goal: stat(4.6, 1.6) }),
  slice("Germany", 0.15, { goal: stat(-5, 2.07) }),
  slice("Brazil", 0.1, { goal: stat(13.5, 2.53) }),
];
const countryOverall = overallOf({
  goal: { ...stat(6.65, 0.8), ci: [5.08, 8.22] },
});

describe("getDimensionFindingRows", () => {
  it("tests each value against the rest of the dimension", () => {
    const { findings, testsRun, testsByMetric } = findingRows({
      results: country,
      overall: countryOverall,
      metricIds: ["goal"],
    });
    findings.forEach((row) => dimensionFindingRow.parse(row));
    const { US, UK, Germany, Brazil } = rowsByValue(findings);

    expect(testsRun).toBe(4);
    expect(testsByMetric).toEqual({ goal: 4 });

    expect(US.z).toBeCloseTo(3.94, 2);
    expect(UK.z).toBeCloseTo(-1.48, 2);
    expect(Germany.z).toBeCloseTo(-6.11, 2);
    expect(Brazil.z).toBeCloseTo(2.85, 2);

    expect(US.gap).toBe(0);
    expect(UK.gap).toBe(0);
    expect(Germany.gap).toBeCloseTo(6.02, 2);
    expect(Brazil.gap).toBeCloseTo(0.32, 2);

    expect(Germany).toMatchObject({
      metricId: "goal",
      variationId: "treatment",
      lift: -5,
    });
    expect(Germany.unitShare).toBeCloseTo(0.15, 10);
    expect(Germany.ciLower).toBeCloseTo(-9.06, 2);
    expect(Germany.ciUpper).toBeCloseTo(-0.94, 2);
  });

  it("stores an open corrected interval as null bounds", () => {
    const { findings } = findingRows({
      results: [
        slice("US", 0.5, { goal: stat(9.8, 1.13) }),
        slice("UK", 0.25, { goal: stat(4.6, 1.6) }),
        slice("Germany", 0.15, {
          goal: {
            ...stat(-5, 2.07),
            pValueAdjusted: 1,
            ciAdjusted: [-Infinity, Infinity],
          },
        }),
        slice("Brazil", 0.1, { goal: stat(13.5, 2.53) }),
      ],
      overall: countryOverall,
      metricIds: ["goal"],
    });

    findings.forEach((row) => dimensionFindingRow.parse(row));
    expect(rowsByValue(findings).Germany.ciAdjusted).toEqual([null, null]);
  });

  it("stores the totals of both arms that the read path's rules need", () => {
    const withTotals = (
      result: ExperimentReportResultDimension,
    ): ExperimentReportResultDimension => ({
      ...result,
      variations: result.variations.map((variation, i) => ({
        ...variation,
        metrics: {
          goal: {
            ...variation.metrics.goal,
            cr: i === 0 ? 2 : 3,
            users: i === 0 ? 100 : 110,
            stats: {
              users: i === 0 ? 100 : 110,
              count: i === 0 ? 40 : 44,
              stddev: 1,
              mean: i === 0 ? 2 : 3,
            },
          },
        },
      })),
    });

    const { findings } = findingRows({
      results: country.map(withTotals),
      overall: countryOverall,
      metricIds: ["goal"],
    });
    findings.forEach((row) => dimensionFindingRow.parse(row));
    const { US } = rowsByValue(findings);

    // The table reads cr for the minimum- and suspicious-change checks, and
    // stats.count as the sample size of a quantile metric.
    expect(US).toMatchObject({
      cr: 3,
      baselineCr: 2,
      users: 110,
      baselineUsers: 100,
      stats: { count: 44 },
      baselineStats: { count: 40 },
    });
  });

  it.each(["absolute", "scaled"] as const)(
    "throws for the %s analysis",
    (differenceType) => {
      expect(() =>
        findingRows({
          differenceType,
          results: country,
          overall: countryOverall,
          metricIds: ["goal"],
        }),
      ).toThrow("relative analysis");
    },
  );

  it("keeps a row only when a read could show it", () => {
    const { findings, testsRun } = findingRows({
      results: country,
      overall: countryOverall,
      metricIds: ["goal"],
      fdrSome: 0.05,
    });

    // UK has a p-value of 0.14 and no gap, but it is still counted
    expect(findings.map((row) => row.value)).toEqual([
      "US",
      "Germany",
      "Brazil",
    ]);
    expect(testsRun).toBe(4);
  });

  it("handles a slice that dominates the dimension", () => {
    const { findings } = findingRows({
      results: [
        slice("desktop", 0.9, { goal: stat(5, 0.5) }),
        slice("mobile", 0.06, { goal: stat(6, 2) }),
        slice("tablet", 0.04, { goal: stat(4, 2.5) }),
      ],
      overall: overallOf({ goal: stat(5.02, 0.48) }),
      metricIds: ["goal"],
    });
    const { desktop, mobile } = rowsByValue(findings);

    // Rest of desktop: lift 5.2, variance 2.44
    expect(desktop.z).toBeCloseTo(-0.2 / Math.sqrt(0.25 + 2.44), 10);
    expect(desktop.unitShare).toBeCloseTo(0.9, 10);
    // Rest of mobile: lift 4.66 / 0.94, variance 0.2125 / 0.94^2
    expect(mobile.z).toBeCloseTo(
      (6 - 4.66 / 0.94) / Math.sqrt(4 + 0.2125 / 0.94 ** 2),
      10,
    );
  });

  it("treats a null or infinite bound as an open side", () => {
    const openAbove: SnapshotMetric = { ...stat(4, 1), ci: [2, Infinity] };
    const openBelow: SnapshotMetric = {
      ...stat(1, 1),
      // Infinity reaches the browser as null
      ci: [null, 3] as unknown as [number, number],
    };
    const gaps = (overall: SnapshotMetric) =>
      rowsByValue(
        findingRows({
          results: [
            slice("free", 0.5, { goal: openAbove }),
            slice("paid", 0.5, { goal: openBelow }),
          ],
          overall: overallOf({ goal: overall }),
          metricIds: ["goal"],
        }).findings,
      );

    const below = gaps({ ...stat(0, 1), ci: [-Infinity, 1] });
    expect(below.free).toMatchObject({ gap: 1, ciLower: 2, ciUpper: null });
    expect(below.paid).toMatchObject({ gap: 0, ciLower: null, ciUpper: 3 });

    const above = gaps({ ...stat(6, 1), ci: [5, Infinity] });
    expect(above.free.gap).toBe(0);
    expect(above.paid.gap).toBe(2);
  });

  it("runs no test when a slice has no effect moments", () => {
    const withoutMoments: SnapshotMetric = {
      ...stat(-5, 2.07),
      effectMoments: undefined,
    };
    const { findings, testsRun, testsByMetric } = findingRows({
      results: [
        ...country.slice(0, 2),
        slice("Germany", 0.15, { goal: withoutMoments }),
      ],
      overall: countryOverall,
      metricIds: ["goal"],
    });

    expect(testsRun).toBe(0);
    expect(testsByMetric).toEqual({});
    // Only Germany has a gap
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      value: "Germany",
      sliceVsRest: { z: null },
    });
    expect(findings[0].gap).toBeCloseTo(6.02, 2);
  });

  it("runs no test on a dimension with one value", () => {
    const { findings, testsRun } = findingRows({
      results: [country[2]],
      overall: countryOverall,
      metricIds: ["goal"],
    });

    expect(testsRun).toBe(0);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      sliceVsRest: { z: null },
      unitShare: 1,
    });
    expect(findings[0].gap).toBeCloseTo(6.02, 2);
  });

  it("leaves a slice with no baseline total out of the test", () => {
    const empty = slice("Other", 0.1, { goal: stat(50, 1) });
    empty.variations[0].metrics.goal.value = 0;
    const { findings, testsRun } = findingRows({
      results: [...country, empty],
      overall: countryOverall,
      metricIds: ["goal"],
    });
    const rows = rowsByValue(findings);

    expect(testsRun).toBe(4);
    expect(rows.Other.z).toBeNull();
    expect(rows.US.z).toBeCloseTo(3.94, 2);
  });

  it("runs no test when the value or the rest is below the minimum", () => {
    const withMinimum = (minSampleSize: number) => {
      const { findings, testsRun } = findingRows({
        results: [
          slice("desktop", 0.9, { goal: stat(5, 0.5) }),
          slice("mobile", 0.06, { goal: stat(6, 2) }),
          slice("tablet", 0.04, { goal: stat(4, 2.5) }),
        ],
        overall: overallOf({ goal: stat(5.02, 0.48) }),
        metricIds: ["goal"],
        minSampleSizes: { goal: minSampleSize },
      });
      return {
        testsRun,
        zs: findings.map((row) => [row.value, row.sliceVsRest.z]),
      };
    };
    const ungated = withMinimum(0);
    expect(ungated.testsRun).toBe(3);

    // Tablet has 400; it still counts in the rest of the others
    expect(withMinimum(500)).toEqual({
      testsRun: 2,
      zs: ungated.zs.slice(0, 2),
    });
    // The rest of desktop has 1000
    expect(withMinimum(1500)).toEqual({ testsRun: 0, zs: [] });
  });

  it("keeps the row and gap of a value below the minimum", () => {
    const { findings, testsRun } = findingRows({
      results: country,
      overall: countryOverall,
      metricIds: ["goal"],
      minSampleSizes: { goal: 1200 },
    });
    const rows = rowsByValue(findings);

    expect(testsRun).toBe(3);
    expect(rows.Brazil.z).toBeNull();
    expect(rows.Brazil.gap).toBeCloseTo(0.32, 2);
    expect(rows.US.z).toBeCloseTo(3.94, 2);
  });

  it("keeps the row and gap of a quantile metric but runs no test", () => {
    const { findings, testsByMetric } = findingRows({
      results: country.map((result) => ({
        ...result,
        variations: result.variations.map((variation) => ({
          ...variation,
          metrics: { ...variation.metrics, p90: variation.metrics.goal },
        })),
      })),
      overall: overallOf({
        goal: { ...stat(6.65, 0.8), ci: [5.08, 8.22] },
        p90: { ...stat(6.65, 0.8), ci: [5.08, 8.22] },
      }),
      metricIds: ["goal", "p90"],
      goalMetricIds: ["goal", "p90"],
      quantileMetricIds: ["p90"],
    });
    const quantile = findings.filter((row) => row.metricId === "p90");
    const goal = rowsByValue(findings.filter((row) => row.metricId === "goal"));

    expect(testsByMetric).toEqual({ goal: 4 });
    expect(quantile.map((row) => [row.value, row.sliceVsRest.z])).toEqual([
      ["Germany", null],
      ["Brazil", null],
    ]);
    expect(quantile[0].gap).toBeCloseTo(6.02, 2);
    expect(goal.Germany.z).toBeCloseTo(-6.11, 2);
  });

  it("runs no test without metric totals in both arms", () => {
    const results = [
      slice("free", 0.5, { goal: stat(5, 1) }),
      slice("paid", 0.5, { goal: stat(-100, 1) }),
    ];
    results[1].variations[1].metrics.goal.value = 0;
    const { findings, testsRun } = findingRows({
      results,
      overall: overallOf({ goal: stat(0, 1) }),
      metricIds: ["goal"],
    });

    expect(testsRun).toBe(0);
    expect(findings.map((row) => row.sliceVsRest.z)).toEqual([null, null]);
  });

  it("returns no rows for a value with a sample ratio mismatch", () => {
    const results = country.map((result) =>
      result.name === "Germany" ? { ...result, srm: 0.0001 } : result,
    );
    const { findings } = findingRows({
      results,
      overall: countryOverall,
      metricIds: ["goal"],
      srmThreshold: 0.001,
    });

    expect(findings.map((row) => row.value)).toEqual(["US", "UK", "Brazil"]);
    // Germany still counts in the rest of the others
    expect(findings[0].sliceVsRest.z).toBeCloseTo(3.94, 2);
  });

  it("does not count gated tests", () => {
    const results = country.map((result) =>
      result.name === "Germany" ? { ...result, srm: 0.0001 } : result,
    );
    const { testsRun, testsByMetric } = findingRows({
      results,
      overall: countryOverall,
      metricIds: ["goal"],
      minSampleSizes: { goal: 1200 },
      srmThreshold: 0.001,
    });

    // US and UK; Brazil is below the minimum and Germany has a mismatch
    expect(testsRun).toBe(2);
    expect(testsByMetric).toEqual({ goal: 2 });
  });

  it("skips a failed slice and blocks its group's test", () => {
    const failed: SnapshotMetric = {
      value: 0,
      cr: 0,
      users: 0,
      expected: 0,
      ci: [0, 0],
      errorMessage: "variance is zero",
    };
    const { findings, testsRun } = findingRows({
      results: [...country, slice("Other", 0.1, { goal: failed })],
      overall: countryOverall,
      metricIds: ["goal"],
    });

    expect(testsRun).toBe(0);
    // The values with a gap
    expect(findings.map((row) => [row.value, row.sliceVsRest.z])).toEqual([
      ["Germany", null],
      ["Brazil", null],
    ]);
  });

  it("tests a secondary metric but stores it only with a gap", () => {
    const { findings, testsRun, testsByMetric } = findingRows({
      results: country.map((result) => ({
        ...result,
        variations: result.variations.map((variation) => ({
          ...variation,
          metrics: { ...variation.metrics, secondary: variation.metrics.goal },
        })),
      })),
      overall: overallOf({
        goal: { ...stat(6.65, 0.8), ci: [5.08, 8.22] },
        secondary: { ...stat(6.65, 0.8), ci: [5.08, 8.22] },
      }),
      metricIds: ["goal", "secondary"],
      fdrSome: 0.05,
    });
    const secondary = findings.filter((row) => row.metricId === "secondary");

    expect(testsRun).toBe(4);
    expect(testsByMetric).toEqual({ goal: 4 });
    // US has a p-value under 0.001 but no gap
    expect(secondary.map((row) => row.value)).toEqual(["Germany", "Brazil"]);
    expect(secondary[0].sliceVsRest.z).toBeCloseTo(-6.11, 2);
  });

  it("counts tests per metric and names each variation", () => {
    const metrics = (se: number) => ({
      goal: stat(5, se),
      guard: stat(-2, se),
      secondary: stat(1, se),
    });
    const overall = overallOf(metrics(0.5), metrics(0.5));
    const run = (results: ExperimentReportResultDimension[]) =>
      findingRows({
        results,
        overall,
        variationIds: ["control", "a", "b"],
        metricIds: ["goal", "guard", "secondary"],
        guardrailMetricIds: ["guard"],
      });
    const device = [
      slice("desktop", 0.5, metrics(1), metrics(1)),
      slice("mobile", 0.5, metrics(1), metrics(1)),
    ];
    // No test of guard's second variation on device
    device[0].variations[2].metrics.guard.effectMoments = undefined;

    const browser = run([
      slice("chrome", 0.6, metrics(1), metrics(1)),
      slice("safari", 0.3, metrics(1.5), metrics(1.5)),
      slice("firefox", 0.1, metrics(2), metrics(2)),
    ]);
    expect(browser.testsRun).toBe(12);
    expect(browser.testsByMetric).toEqual({ goal: 6, guard: 6 });
    expect(new Set(browser.findings.map((row) => row.variationId))).toEqual(
      new Set(["a", "b"]),
    );

    expect(run([slice("free", 1, metrics(1), metrics(1))])).toMatchObject({
      testsRun: 0,
      testsByMetric: {},
    });
    expect(run(device)).toMatchObject({
      testsRun: 6,
      testsByMetric: { goal: 4, guard: 2 },
    });
  });

  it("stores the value's own result against the baseline", () => {
    const withStats = (
      lift: number,
      se: number,
      extra: Partial<SnapshotMetric>,
    ) => ({ goal: { ...stat(lift, se), ...extra } });

    const { findings } = findingRows({
      results: [
        slice("US", 0.5, withStats(9.8, 1.13, { pValue: 0.004 })),
        slice("UK", 0.25, withStats(4.6, 1.6, { chanceToWin: 0.87 })),
        slice("Germany", 0.15, withStats(-5, 2.07, {})),
        slice("Brazil", 0.1, withStats(13.5, 2.53, { pValue: 0.62 })),
      ],
      overall: countryOverall,
      metricIds: ["goal"],
    });
    findings.forEach((row) => dimensionFindingRow.parse(row));
    const { US, UK, Germany, Brazil } = rowsByValue(findings);

    expect(US).toMatchObject({ pValue: 0.004 });
    expect("chanceToWin" in US).toBe(false);
    expect(UK).toMatchObject({ chanceToWin: 0.87 });
    expect("pValue" in UK).toBe(false);
    expect("pValue" in Germany).toBe(false);
    expect("chanceToWin" in Germany).toBe(false);
    // Stored as given, not re-derived from the slice-against-rest test.
    expect(Brazil.pValue).toBe(0.62);
  });

  it("stores the metric totals a reader needs to size the row", () => {
    const { findings } = findingRows({
      results: country,
      overall: countryOverall,
      metricIds: ["goal"],
    });
    findings.forEach((row) => dimensionFindingRow.parse(row));
    const { US, Germany } = rowsByValue(findings);

    // `slice` gives both arms the value's own unit count.
    expect(US.metricValue).toBe(0.5 * UNITS);
    expect(US.baselineMetricValue).toBe(0.5 * UNITS);
    expect(Germany.metricValue).toBe(0.15 * UNITS);
    expect(Germany.baselineMetricValue).toBe(0.15 * UNITS);
    // Only ratio and denominator-sized metrics carry one.
    expect(US.denominator).toBeUndefined();
    expect(US.baselineDenominator).toBeUndefined();
  });

  it("stores the denominator of a ratio metric", () => {
    const ratio = (lift: number, se: number, denominator: number) => ({
      goal: { ...stat(lift, se), denominator },
    });
    const { findings } = findingRows({
      results: [
        slice("US", 0.5, ratio(9.8, 1.13, 400)),
        slice("UK", 0.25, ratio(4.6, 1.6, 200)),
        slice("Germany", 0.15, ratio(-5, 2.07, 120)),
        slice("Brazil", 0.1, ratio(13.5, 2.53, 80)),
      ],
      overall: countryOverall,
      metricIds: ["goal"],
    });
    const { Germany } = rowsByValue(findings);

    expect(Germany.denominator).toBe(120);
    // The baseline arm of `slice` carries no denominator of its own.
    expect(Germany.baselineDenominator).toBeUndefined();
  });
});

describe("combineDimensionFindings", () => {
  const settings = DEFAULT_DIMENSION_FINDINGS_SETTINGS;
  const succeeded = (
    result: ReturnType<typeof getDimensionFindingRows>,
  ): DimensionFindingsEntry => ({ status: "succeeded", ...result });
  const countryEntry = succeeded(
    findingRows({
      results: country,
      overall: countryOverall,
      metricIds: ["goal"],
      fdrSome: settings.fdrSome,
    }),
  );

  it("defaults to tiers at 0.01 and 0.05", () => {
    expect(settings).toEqual({ fdrHigh: 0.01, fdrSome: 0.05 });
  });

  it("corrects across the whole family and keeps tiers and gaps", () => {
    const dimensions = {
      country: countryEntry,
      // 316 tests with nothing worth storing
      filler: succeeded({
        testsRun: 316,
        testsByMetric: { goal: 316 },
        findings: [],
      }),
    };
    Object.values(dimensions).forEach((entry) =>
      dimensionFindingsEntry.parse(entry),
    );
    const { status, rows, familySize, testsByMetric } =
      combineDimensionFindings({
        dimensions,
        settings,
      });
    rows.forEach((row) => dimensionFindingComputedRow.parse(row));
    const { US, UK, Germany, Brazil } = rowsByValue(rows);

    expect(status).toBe("done");
    expect(familySize).toBe(320);
    expect(testsByMetric).toEqual({ goal: 320 });

    expect(rows).toHaveLength(3);
    expect(UK).toBeUndefined();
    expect(Germany).toMatchObject({ dimensionId: "country", tier: "high" });
    expect(Germany.pValueAdjusted).toBeGreaterThan(3e-7);
    expect(Germany.pValueAdjusted).toBeLessThan(3.5e-7);
    expect(US.tier).toBe("some");
    expect(US.pValueAdjusted).toBeCloseTo(0.013, 3);
    // Kept for its gap; its adjusted p-value is 0.46
    expect(Brazil).toMatchObject({ tier: null, pValueAdjusted: null });
    expect(Brazil.gap).toBeGreaterThan(0);
  });

  it("matches correcting every test when only some rows are stored", () => {
    const metrics = (goal: number, guard: number, se: number) => ({
      goal: stat(goal, se),
      guard: stat(guard, se),
      secondary: stat(goal, se),
    });
    const overall = overallOf(metrics(5, -1, 0.4));
    const fixture: Record<string, ExperimentReportResultDimension[]> = {
      country: [
        slice("US", 0.5, metrics(9.8, -1, 1.13)),
        slice("UK", 0.25, metrics(4.6, -1.5, 1.6)),
        slice("Germany", 0.15, metrics(-5, 4, 2.07)),
        slice("Brazil", 0.1, metrics(13.5, -2, 2.53)),
      ],
      device: [
        slice("desktop", 0.6, metrics(6.5, -1, 0.9)),
        slice("mobile", 0.3, metrics(3.2, -1.2, 1.2)),
        slice("tablet", 0.1, metrics(4, 5.5, 2.2)),
      ],
      browser: [
        slice("chrome", 0.5, metrics(5.1, -0.9, 1)),
        slice("safari", 0.3, metrics(4.8, -1.3, 1.3)),
        slice("firefox", 0.2, metrics(5.3, -0.8, 1.6)),
      ],
      plan: [
        slice("free", 0.7, metrics(3.9, -1, 0.8)),
        slice("paid", 0.3, metrics(7.6, -1, 1.3)),
      ],
    };
    const run = (fdrSome: number) =>
      Object.fromEntries(
        Object.entries(fixture).map(([dimensionId, results]) => [
          dimensionId,
          succeeded(
            findingRows({
              results,
              overall,
              metricIds: ["goal", "guard", "secondary"],
              guardrailMetricIds: ["guard"],
              fdrSome,
            }),
          ),
        ]),
      );
    const key = (
      dimensionId: string,
      row: { metricId: string; value: string },
    ) => [dimensionId, row.metricId, row.value].join("/");

    // Every corrected test, stored with no row filter
    const allTests = Object.entries(run(1)).flatMap(([dimensionId, entry]) =>
      (entry.findings ?? [])
        .filter(
          (row) => row.sliceVsRest.z !== null && row.metricId !== "secondary",
        )
        .map((row) => ({
          key: key(dimensionId, row),
          pValue: 2 * normal.cdf(-Math.abs(row.sliceVsRest.z ?? 0), 0, 1),
        })),
    );
    const expected = Object.fromEntries(
      adjustPValuesBenjaminiHochberg(
        allTests.map(({ pValue }, i) => ({ pValue, index: [i, 0, ""] })),
      )
        .filter(({ pValue }) => pValue <= settings.fdrSome)
        .map(({ pValue, index }) => [allTests[index[0]].key, pValue]),
    );

    const stored = run(settings.fdrSome);
    const { rows, familySize } = combineDimensionFindings({
      dimensions: stored,
      settings,
    });
    const tiered = rows.filter((row) => row.tier !== null);

    expect(familySize).toBe(allTests.length);
    expect(tiered.map((row) => key(row.dimensionId, row)).sort()).toEqual(
      Object.keys(expected).sort(),
    );
    tiered.forEach((row) => {
      const pValue = expected[key(row.dimensionId, row)];
      expect(row.sliceVsRest.pValueAdjusted).toBeCloseTo(pValue, 12);
      expect(row.tier).toBe(pValue <= settings.fdrHigh ? "high" : "some");
    });

    // The fixture has both tiers, tests that were not stored, and stored tests
    // that lose their tier to the correction
    const storedTests = Object.values(stored).flatMap((entry) =>
      (entry.findings ?? []).filter(
        (row) => row.sliceVsRest.z !== null && row.metricId !== "secondary",
      ),
    );
    expect(new Set(tiered.map((row) => row.tier))).toEqual(
      new Set(["high", "some"]),
    );
    expect(storedTests.length).toBeLessThan(allTests.length);
    expect(tiered.length).toBeLessThan(
      allTests.filter(({ pValue }) => pValue <= settings.fdrSome).length,
    );
  });

  it("uses only the dimensions that succeeded", () => {
    const unfinished = {
      testsRun: 50,
      testsByMetric: { goal: 50 },
      findings: countryEntry.findings,
    };
    const failed: DimensionFindingsEntry = {
      ...unfinished,
      status: "failed",
      error: "query failed",
    };
    const alone = combineDimensionFindings({
      dimensions: { country: countryEntry },
      settings,
    });

    expect(
      combineDimensionFindings({
        dimensions: { country: countryEntry, device: failed },
        settings,
      }),
    ).toEqual(alone);
    expect(
      combineDimensionFindings({
        dimensions: {
          country: countryEntry,
          device: failed,
          plan: { ...unfinished, status: "pending" },
        },
        settings,
      }),
    ).toEqual({ ...alone, status: "analyzing" });
    expect(alone).toMatchObject({ status: "done", familySize: 4 });
  });

  it("takes the tier thresholds from the settings", () => {
    const tier = (fdrHigh: number, fdrSome: number) =>
      combineDimensionFindings({
        dimensions: {
          plan: succeeded({
            testsRun: 1,
            testsByMetric: { goal: 1 },
            findings: [
              {
                metricId: "goal",
                variationId: "treatment",
                value: "free",
                unitShare: 0.5,
                gap: 1,
                sliceVsRest: { z: 2.5 },
                slice: { lift: 0, ciLower: -1, ciUpper: 1 },
              },
            ],
          }),
        },
        settings: { fdrHigh, fdrSome },
      }).rows[0];
    // A family of one test is not corrected
    const pValue = 2 * normal.cdf(-2.5, 0, 1);

    expect(tier(pValue, 1)).toMatchObject({
      tier: "high",
      sliceVsRest: { pValueAdjusted: pValue },
    });
    expect(tier(pValue - 1e-6, pValue).tier).toBe("some");
    expect(tier(1e-6, pValue - 1e-6)).toMatchObject({
      tier: null,
      sliceVsRest: { pValueAdjusted: null },
    });
  });

  it("never corrects or tiers a secondary metric", () => {
    const entry = succeeded(
      findingRows({
        results: country.map((result) => ({
          ...result,
          variations: result.variations.map((variation) => ({
            ...variation,
            metrics: { secondary: variation.metrics.goal },
          })),
        })),
        overall: overallOf({
          secondary: { ...stat(6.65, 0.8), ci: [5.08, 8.22] },
        }),
        metricIds: ["secondary"],
        fdrSome: settings.fdrSome,
      }),
    );
    const { rows, familySize, testsByMetric } = combineDimensionFindings({
      dimensions: { country: entry },
      settings,
    });

    expect(familySize).toBe(0);
    expect(testsByMetric).toEqual({});
    // Germany has a z of -6.11
    expect(
      rows.map((row) => [row.value, row.sliceVsRest.pValueAdjusted, row.tier]),
    ).toEqual([
      ["Germany", null, null],
      ["Brazil", null, null],
    ]);
  });

  it("sums the counts of the dimensions", () => {
    const { familySize, testsByMetric } = combineDimensionFindings({
      dimensions: {
        browser: succeeded({
          testsRun: 12,
          testsByMetric: { goal: 6, guard: 6 },
          findings: [],
        }),
        plan: succeeded({ testsRun: 0, testsByMetric: {}, findings: [] }),
        device: succeeded({
          testsRun: 6,
          testsByMetric: { goal: 4, guard: 2 },
          findings: [],
        }),
      },
      settings,
    });

    expect(familySize).toBe(18);
    expect(testsByMetric).toEqual({ goal: 10, guard: 8 });
  });
});

describe("rankDimensionFindingRows", () => {
  // Named flat, nested on the way in: ranking only reads a few of these.
  const row = ({
    z = 3,
    pValueAdjusted = 0.001,
    ...o
  }: Partial<Omit<DimensionFindingComputedRow, "sliceVsRest" | "slice">> & {
    z?: number | null;
    pValueAdjusted?: number | null;
  } = {}): DimensionFindingComputedRow => ({
    metricId: "goal",
    variationId: "1",
    value: "v",
    unitShare: 0.1,
    gap: 0,
    dimensionId: "dim",
    tier: "high",
    ...o,
    sliceVsRest: { z, pValueAdjusted },
    slice: { lift: 0.1, ciLower: 0, ciUpper: 0.2 },
  });
  const roles = { goalMetrics: ["goal"], guardrailMetrics: ["guard"] };
  const ids = (rows: DimensionFindingComputedRow[]) => rows.map((r) => r.value);

  it("puts goal metrics before guardrails, and both before the rest", () => {
    const ranked = rankDimensionFindingRows(
      [
        row({ value: "other", metricId: "secondary" }),
        row({ value: "guard", metricId: "guard" }),
        row({ value: "goal", metricId: "goal" }),
      ],
      { metricRoles: roles },
    );

    expect(ids(ranked)).toEqual(["goal", "guard", "other"]);
  });

  it("keeps only the high tier", () => {
    // Weaker tiers stay stored and still count towards the correction family;
    // they are simply not surfaced for now.
    const ranked = rankDimensionFindingRows(
      [
        row({ value: "gap", tier: null, pValueAdjusted: null, gap: 0.5 }),
        row({ value: "some", tier: "some", pValueAdjusted: 0.03 }),
        row({ value: "high", tier: "high", pValueAdjusted: 0.001 }),
      ],
      { metricRoles: roles },
    );

    expect(ids(ranked)).toEqual(["high"]);
  });

  it("breaks a tie on the adjusted p-value, then the gap, then unit share", () => {
    const ranked = rankDimensionFindingRows(
      [
        row({ value: "wider", pValueAdjusted: 0.002, unitShare: 0.5 }),
        row({ value: "smaller-p", pValueAdjusted: 0.001, unitShare: 0.1 }),
        row({
          value: "bigger-gap",
          pValueAdjusted: 0.002,
          unitShare: 0.5,
          gap: 0.3,
        }),
      ],
      { metricRoles: roles },
    );

    expect(ids(ranked)).toEqual(["smaller-p", "bigger-gap", "wider"]);
  });

  it("keeps the order without roles, ranking every metric equal", () => {
    const ranked = rankDimensionFindingRows([
      row({ value: "later", metricId: "goal", pValueAdjusted: 0.03 }),
      row({ value: "first", metricId: "secondary", pValueAdjusted: 0.001 }),
    ]);

    expect(ids(ranked)).toEqual(["first", "later"]);
  });

  it("keeps the most important when a limit is given, and all of them without one", () => {
    const rows = [
      row({ value: "c", pValueAdjusted: 0.04 }),
      row({ value: "a", pValueAdjusted: 0.0001 }),
      row({ value: "b", pValueAdjusted: 0.002 }),
    ];

    expect(ids(rankDimensionFindingRows(rows, { limit: 2 }))).toEqual([
      "a",
      "b",
    ]);
    expect(rankDimensionFindingRows(rows)).toHaveLength(3);
  });

  it("does not reorder the caller's array", () => {
    const rows = [
      row({ value: "b", pValueAdjusted: 0.5 }),
      row({ value: "a" }),
    ];
    rankDimensionFindingRows(rows, { limit: 1 });

    expect(ids(rows)).toEqual(["b", "a"]);
  });
});
