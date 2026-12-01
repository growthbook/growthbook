import {
  ExperimentSignalRow,
  experimentSignalRow,
  getDimensionSignalRows,
  getExperimentSignals,
} from "shared/enterprise";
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

type SignalRowsArgs = Parameters<typeof getDimensionSignalRows>[0];

// Without gates unless a test sets them.
function signalRows(
  args: Omit<
    SignalRowsArgs,
    "quantileMetricIds" | "minSampleSizes" | "srmThreshold"
  > &
    Partial<SignalRowsArgs>,
) {
  return getDimensionSignalRows({
    quantileMetricIds: [],
    minSampleSizes: {},
    srmThreshold: 0,
    ...args,
  });
}

const overallOf = (
  ...treatments: Record<string, SnapshotMetric>[]
): ExperimentReportResultDimension => slice("", 1, ...treatments);

function rowsByValue(rows: ExperimentSignalRow[]) {
  return Object.fromEntries(rows.map((row) => [row.dimensionValue, row]));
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

describe("getDimensionSignalRows", () => {
  it("tests each value against the rest of the dimension", () => {
    const rows = signalRows({
      dimension: "country",
      results: country,
      overall: countryOverall,
      metricIds: ["goal"],
    });
    rows.forEach((row) => experimentSignalRow.parse(row));
    const { US, UK, Germany, Brazil } = rowsByValue(rows);

    expect(US.z).toBeCloseTo(3.94, 2);
    expect(UK.z).toBeCloseTo(-1.48, 2);
    expect(Germany.z).toBeCloseTo(-6.11, 2);
    expect(Brazil.z).toBeCloseTo(2.85, 2);

    expect(US.gap).toBe(0);
    expect(UK.gap).toBe(0);
    expect(Germany.gap).toBeCloseTo(6.02, 2);
    expect(Brazil.gap).toBeCloseTo(0.32, 2);

    expect(Germany).toMatchObject({
      dimension: "country",
      metricId: "goal",
      variationIndex: 1,
      lift: -5,
      pValueAdjusted: null,
      tier: null,
    });
    expect(Germany.unitShare).toBeCloseTo(0.15, 10);
    expect(Germany.ciLower).toBeCloseTo(-9.06, 2);
    expect(Germany.ciUpper).toBeCloseTo(-0.94, 2);
  });

  it("handles a slice that dominates the dimension", () => {
    const rows = signalRows({
      dimension: "device",
      results: [
        slice("desktop", 0.9, { goal: stat(5, 0.5) }),
        slice("mobile", 0.06, { goal: stat(6, 2) }),
        slice("tablet", 0.04, { goal: stat(4, 2.5) }),
      ],
      overall: overallOf({ goal: stat(5.02, 0.48) }),
      metricIds: ["goal"],
    });
    const { desktop, mobile } = rowsByValue(rows);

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
        signalRows({
          dimension: "plan",
          results: [
            slice("free", 0.5, { goal: openAbove }),
            slice("paid", 0.5, { goal: openBelow }),
          ],
          overall: overallOf({ goal: overall }),
          metricIds: ["goal"],
        }),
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
    const rows = signalRows({
      dimension: "country",
      results: [
        ...country.slice(0, 2),
        slice("Germany", 0.15, { goal: withoutMoments }),
      ],
      overall: countryOverall,
      metricIds: ["goal"],
    });

    expect(rows.map((row) => row.z)).toEqual([null, null, null]);
    expect(rows.map((row) => row.pValue)).toEqual([null, null, null]);
    expect(rowsByValue(rows).Germany.gap).toBeCloseTo(6.02, 2);
  });

  it("runs no test on a dimension with one value", () => {
    const rows = signalRows({
      dimension: "country",
      results: [country[2]],
      overall: countryOverall,
      metricIds: ["goal"],
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ z: null, pValue: null, unitShare: 1 });
    expect(rows[0].gap).toBeCloseTo(6.02, 2);
  });

  it("leaves a slice with no baseline total out of the test", () => {
    const empty = slice("Other", 0.1, { goal: stat(50, 1) });
    empty.variations[0].metrics.goal.value = 0;
    const rows = rowsByValue(
      signalRows({
        dimension: "country",
        results: [...country, empty],
        overall: countryOverall,
        metricIds: ["goal"],
      }),
    );

    expect(rows.Other.z).toBeNull();
    expect(rows.US.z).toBeCloseTo(3.94, 2);
  });

  it("runs no test when the value or the rest is below the minimum", () => {
    const zs = (minSampleSize: number) => {
      const rows = rowsByValue(
        signalRows({
          dimension: "device",
          results: [
            slice("desktop", 0.9, { goal: stat(5, 0.5) }),
            slice("mobile", 0.06, { goal: stat(6, 2) }),
            slice("tablet", 0.04, { goal: stat(4, 2.5) }),
          ],
          overall: overallOf({ goal: stat(5.02, 0.48) }),
          metricIds: ["goal"],
          minSampleSizes: { goal: minSampleSize },
        }),
      );
      return [rows.desktop.z, rows.mobile.z, rows.tablet.z];
    };
    const ungated = zs(0);

    // Tablet has 400; it still counts in the rest of the others
    expect(zs(500)).toEqual([ungated[0], ungated[1], null]);
    // The rest of desktop has 1000
    expect(zs(1500)).toEqual([null, null, null]);
  });

  it("keeps the row and gap of a value below the minimum", () => {
    const rows = rowsByValue(
      signalRows({
        dimension: "country",
        results: country,
        overall: countryOverall,
        metricIds: ["goal"],
        minSampleSizes: { goal: 1200 },
      }),
    );

    expect(rows.Brazil.z).toBeNull();
    expect(rows.Brazil.gap).toBeCloseTo(0.32, 2);
    expect(rows.US.z).toBeCloseTo(3.94, 2);
  });

  it("keeps the row and gap of a quantile metric but runs no test", () => {
    const rows = signalRows({
      dimension: "country",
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
      quantileMetricIds: ["p90"],
    });
    const quantile = rowsByValue(rows.filter((row) => row.metricId === "p90"));
    const goal = rowsByValue(rows.filter((row) => row.metricId === "goal"));

    expect(Object.values(quantile).map((row) => row.z)).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(quantile.Germany.pValue).toBeNull();
    expect(quantile.Germany.gap).toBeCloseTo(6.02, 2);
    expect(goal.Germany.z).toBeCloseTo(-6.11, 2);
  });

  it("runs no test without metric totals in both arms", () => {
    const results = [
      slice("free", 0.5, { goal: stat(5, 1) }),
      slice("paid", 0.5, { goal: stat(-100, 1) }),
    ];
    results[1].variations[1].metrics.goal.value = 0;
    const rows = signalRows({
      dimension: "plan",
      results,
      overall: overallOf({ goal: stat(0, 1) }),
      metricIds: ["goal"],
    });

    expect(rows.map((row) => row.z)).toEqual([null, null]);
  });

  it("returns no rows for a value with a sample ratio mismatch", () => {
    const results = country.map((result) =>
      result.name === "Germany" ? { ...result, srm: 0.0001 } : result,
    );
    const rows = signalRows({
      dimension: "country",
      results,
      overall: countryOverall,
      metricIds: ["goal"],
      srmThreshold: 0.001,
    });

    expect(rows.map((row) => row.dimensionValue)).toEqual([
      "US",
      "UK",
      "Brazil",
    ]);
    // Germany still counts in the rest of the others
    expect(rows[0].z).toBeCloseTo(3.94, 2);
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
    const rows = signalRows({
      dimension: "country",
      results: [...country, slice("Other", 0.1, { goal: failed })],
      overall: countryOverall,
      metricIds: ["goal"],
    });

    expect(rows.map((row) => row.dimensionValue)).toEqual([
      "US",
      "UK",
      "Germany",
      "Brazil",
    ]);
    expect(rows.every((row) => row.z === null)).toBe(true);
  });
});

describe("getExperimentSignals", () => {
  const row = (
    overrides: Partial<ExperimentSignalRow>,
  ): ExperimentSignalRow => ({
    dimension: "filler",
    dimensionValue: "",
    metricId: "goal",
    variationIndex: 1,
    lift: 0,
    ciLower: -1,
    ciUpper: 1,
    unitShare: 0,
    z: 0,
    pValue: 1,
    pValueAdjusted: null,
    gap: 0,
    tier: null,
    ...overrides,
  });

  it("corrects across the whole family and keeps tiers and gaps", () => {
    const filler = Array.from({ length: 316 }, (_, i) =>
      row({ dimensionValue: `${i}` }),
    );
    const { rows, familySize, testsByMetric, testsRun } = getExperimentSignals({
      rows: [
        ...signalRows({
          dimension: "country",
          results: country,
          overall: countryOverall,
          metricIds: ["goal"],
        }),
        ...filler,
      ],
      goalMetricIds: ["goal"],
      guardrailMetricIds: [],
    });
    const { US, UK, Germany, Brazil } = rowsByValue(rows);

    expect(familySize).toBe(320);
    expect(testsByMetric).toEqual({ goal: 320 });
    expect(testsRun).toEqual({ country: 4, filler: 316 });

    expect(rows).toHaveLength(3);
    expect(UK).toBeUndefined();
    expect(Germany.tier).toBe("high");
    expect(Germany.pValueAdjusted).toBeGreaterThan(3e-7);
    expect(Germany.pValueAdjusted).toBeLessThan(3.5e-7);
    expect(US.tier).toBe("some");
    expect(US.pValueAdjusted).toBeCloseTo(0.013, 3);
    expect(Brazil.tier).toBeNull();
    expect(Brazil.pValueAdjusted).toBeCloseTo(0.46, 2);
    expect(Brazil.gap).toBeGreaterThan(0);
  });

  it("does not count gated tests", () => {
    const results = country.map((result) =>
      result.name === "Germany" ? { ...result, srm: 0.0001 } : result,
    );
    const { familySize, testsByMetric, testsRun } = getExperimentSignals({
      rows: signalRows({
        dimension: "country",
        results,
        overall: countryOverall,
        metricIds: ["goal"],
        minSampleSizes: { goal: 1200 },
        srmThreshold: 0.001,
      }),
      goalMetricIds: ["goal"],
      guardrailMetricIds: [],
    });

    // US and UK; Brazil is below the minimum and Germany has a mismatch
    expect(familySize).toBe(2);
    expect(testsByMetric).toEqual({ goal: 2 });
    expect(testsRun).toEqual({ country: 2 });
  });

  it("uses 0.01 and 0.05 as inclusive tier thresholds", () => {
    const tier = (pValue: number) =>
      getExperimentSignals({
        rows: [row({ pValue, gap: 1 })],
        goalMetricIds: ["goal"],
        guardrailMetricIds: [],
      }).rows[0].tier;

    expect(tier(0.01)).toBe("high");
    expect(tier(0.011)).toBe("some");
    expect(tier(0.05)).toBe("some");
    expect(tier(0.051)).toBeNull();
  });

  it("never corrects, tiers or counts a secondary metric", () => {
    const { rows, familySize, testsByMetric, testsRun } = getExperimentSignals({
      rows: [
        row({ dimensionValue: "a", metricId: "secondary", pValue: 1e-9 }),
        row({
          dimensionValue: "b",
          metricId: "secondary",
          pValue: 1e-9,
          gap: 2,
        }),
      ],
      goalMetricIds: ["goal"],
      guardrailMetricIds: ["guard"],
    });

    expect(familySize).toBe(0);
    expect(testsByMetric).toEqual({});
    expect(testsRun).toEqual({ filler: 0 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      dimensionValue: "b",
      pValueAdjusted: null,
      tier: null,
    });
  });

  it("counts tests so the family, metrics and dimensions add up", () => {
    const metrics = (se: number) => ({
      goal: stat(5, se),
      guard: stat(-2, se),
      secondary: stat(1, se),
    });
    const metricIds = ["goal", "guard", "secondary"];
    const overall = overallOf(metrics(0.5), metrics(0.5));
    const browser = [
      slice("chrome", 0.6, metrics(1), metrics(1)),
      slice("safari", 0.3, metrics(1.5), metrics(1.5)),
      slice("firefox", 0.1, metrics(2), metrics(2)),
    ];
    const plan = [slice("free", 1, metrics(1), metrics(1))];
    const device = [
      slice("desktop", 0.5, metrics(1), metrics(1)),
      slice("mobile", 0.5, metrics(1), metrics(1)),
    ];
    // No test of guard's second variation on device
    device[0].variations[2].metrics.guard.effectMoments = undefined;

    const { familySize, testsByMetric, testsRun } = getExperimentSignals({
      rows: [
        ...signalRows({
          dimension: "browser",
          results: browser,
          overall,
          metricIds,
        }),
        ...signalRows({
          dimension: "plan",
          results: plan,
          overall,
          metricIds,
        }),
        ...signalRows({
          dimension: "device",
          results: device,
          overall,
          metricIds,
        }),
      ],
      goalMetricIds: ["goal"],
      guardrailMetricIds: ["guard"],
    });

    expect(testsRun).toEqual({ browser: 12, plan: 0, device: 6 });
    expect(testsByMetric).toEqual({ goal: 10, guard: 8 });
    expect(familySize).toBe(18);
  });
});
