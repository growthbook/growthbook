import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import {
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import {
  DAYS_PER_YEAR,
  ExperimentImpactRow,
  buildCounterfactual,
  computeExperimentImpacts,
  averageRampShare,
  rampShare,
  summarizeImpact,
  toSeries,
} from "@/enterprise/components/Insights/Impact/impactData";
import { readDateRange } from "@/enterprise/components/Insights/Impact/useImpactUrlState";

const METRIC = "fact_revenue";
const SETTINGS = { differenceType: "relative", dimensions: [] };

function exp(
  id: string,
  results: "won" | "lost" | "inconclusive",
  winner = 1,
): ExperimentInterfaceStringDates {
  return {
    id,
    name: id,
    project: "prj_a",
    status: "stopped",
    results,
    winner,
    phases: [
      {
        name: "Main",
        dateStarted: "2026-01-01T00:00:00Z",
        dateEnded: "2026-01-31T00:00:00Z",
      },
    ],
  } as unknown as ExperimentInterfaceStringDates;
}

// One analysis per difference type; `impacts` and `lifts` are per treatment
function snapshot(
  experiment: string,
  impacts: number[] | null,
  lifts: number[] = impacts?.map(() => 0.05) ?? [],
): ExperimentSnapshotInterface {
  const analysis = (differenceType: string, values: number[]) => ({
    status: "success",
    settings: { ...SETTINGS, differenceType },
    results: [
      {
        variations: [0, ...values].map((expected) => ({
          users: 1000,
          metrics: { [METRIC]: { expected, uplift: { stddev: 10 } } },
        })),
      },
    ],
  });
  return {
    experiment,
    analyses: [
      analysis("relative", lifts),
      ...(impacts ? [analysis("scaled", impacts)] : []),
    ],
  } as unknown as ExperimentSnapshotInterface;
}

describe("computeExperimentImpacts", () => {
  it("uses the winning variation for winners and the worst one for losers", () => {
    const rows = computeExperimentImpacts({
      experiments: [
        exp("won", "won", 2),
        exp("lost", "lost"),
        exp("flat", "inconclusive"),
      ],
      snapshots: [
        snapshot("won", [5, 20], [0.01, 0.04]),
        snapshot("lost", [-3, -8]),
        snapshot("flat", [1]),
      ],
      metricId: METRIC,
      inverse: false,
      debias: false,
    }).rows;
    const [won, lost, flat] = rows;
    expect(won.dailyImpact).toBe(20);
    expect(won.relativeLift).toBe(0.04);
    expect(won.annualValue).toBe(20 * DAYS_PER_YEAR);
    expect(lost.dailyImpact).toBe(-8);
    expect(lost.annualValue).toBe(8 * DAYS_PER_YEAR);
    expect(flat.annualValue).toBeNull();
  });

  it("treats the highest variation as the worst loser for inverse metrics", () => {
    const [lost] = computeExperimentImpacts({
      experiments: [exp("lost", "lost")],
      snapshots: [snapshot("lost", [3, 8])],
      metricId: METRIC,
      inverse: true,
      debias: false,
    }).rows;
    expect(lost.dailyImpact).toBe(8);
    // Rolling back an increase in a lower-is-better metric is a gain
    expect(lost.annualValue).toBe(-8 * -1 * DAYS_PER_YEAR);
  });

  it("flags snapshots that have results but no scaled analysis", () => {
    const [row] = computeExperimentImpacts({
      experiments: [exp("won", "won")],
      snapshots: [snapshot("won", null)],
      metricId: METRIC,
      inverse: false,
      debias: false,
    }).rows;
    expect(row.missingScaledImpact).toBe(true);
    expect(row.dailyImpact).toBeNull();
  });

  it("skips experiments whose snapshot doesn't include the metric", () => {
    const missing = snapshot("lost", [1]);
    const variation = missing.analyses[1].results[0].variations[1];
    variation.metrics = {};
    const [row] = computeExperimentImpacts({
      experiments: [exp("lost", "lost")],
      snapshots: [missing],
      metricId: METRIC,
      inverse: false,
      debias: false,
    }).rows;
    expect(row.annualValue).toBeNull();
  });

  it("treats a failed calculation as missing, not as zero", () => {
    const failed = snapshot("won", [5]);
    const metric = failed.analyses[1].results[0].variations[1].metrics[METRIC];
    Object.assign(metric, { computeFailed: true, errorMessage: "Failed" });
    const [row] = computeExperimentImpacts({
      experiments: [exp("won", "won")],
      snapshots: [failed],
      metricId: METRIC,
      inverse: false,
      debias: false,
    }).rows;
    expect(row.dailyImpact).toBeNull();
    expect(row.failedResult).toBe(true);
  });

  it("only de-biases with enough experiments, shrinking toward zero", () => {
    const ids = ["a", "b", "c", "d", "e"];
    const run = (n: number, debias: boolean) =>
      computeExperimentImpacts({
        experiments: ids.slice(0, n).map((id) => exp(id, "won")),
        snapshots: ids.map((id, i) => snapshot(id, [10 + i])),
        metricId: METRIC,
        inverse: false,
        debias,
      }).rows;
    expect(run(4, true)[0].dailyImpact).toBe(10);
    const shrunk = run(5, true)[0].dailyImpact ?? 0;
    expect(shrunk).toBeLessThan(10);
    expect(shrunk).toBeGreaterThanOrEqual(0);
    expect(run(5, false)[0].dailyImpact).toBe(10);
  });

  it("reports whether de-biasing ran", () => {
    const ids = ["a", "b", "c", "d", "e"];
    const run = (n: number) =>
      computeExperimentImpacts({
        experiments: ids.slice(0, n).map((id) => exp(id, "won")),
        snapshots: ids.map((id, i) => snapshot(id, [10 + i])),
        metricId: METRIC,
        inverse: false,
        debias: true,
      }).debiased;
    expect(run(4)).toBe(false);
    expect(run(5)).toBe(true);
  });

  it("counts only experiments with usable results toward the minimum", () => {
    const [first] = computeExperimentImpacts({
      experiments: ["a", "b", "c", "d", "e"].map((id) => exp(id, "won")),
      // Two of the five have no scaled analysis
      snapshots: ["a", "b", "c"].map((id, i) => snapshot(id, [10 + i])),
      metricId: METRIC,
      inverse: false,
      debias: true,
    }).rows;
    expect(first.dailyImpact).toBe(10);
  });
});

function row(
  result: ExperimentImpactRow["result"],
  annualValue: number | null,
  extra: Partial<ExperimentImpactRow> = {},
): ExperimentImpactRow {
  return {
    id: "x",
    name: "x",
    project: "",
    result,
    startDate: null,
    endDate: null,
    dailyImpact: annualValue === null ? null : annualValue / DAYS_PER_YEAR,
    dailyImpactSE: 0,
    relativeLift: null,
    annualValue,
    missingScaledImpact: false,
    failedResult: false,
    ...extra,
  };
}

describe("summarizeImpact", () => {
  it("totals wins and avoided losses and takes the median win", () => {
    const summary = summarizeImpact([
      row("won", 100),
      row("won", 300),
      row("won", 200),
      row("lost", 50),
      row("other", null),
    ]);
    expect(summary).toMatchObject({
      won: 600,
      wonCount: 3,
      avoidedLoss: 50,
      lostCount: 1,
      total: 650,
      medianWin: 200,
    });
  });
});

describe("rampShare", () => {
  const start = new Date("2026-01-01T00:00:00Z");
  const ship = new Date("2026-01-11T00:00:00Z");
  it("is 0 before the start, linear during the run, 1 after shipping", () => {
    expect(rampShare(new Date("2025-12-31T00:00:00Z"), start, ship)).toBe(0);
    expect(rampShare(new Date("2026-01-06T00:00:00Z"), start, ship)).toBe(0.5);
    expect(rampShare(new Date("2026-02-01T00:00:00Z"), start, ship)).toBe(1);
  });
});

describe("averageRampShare", () => {
  const day = (d: number) => new Date(Date.UTC(2026, 0, d));
  it("averages the ramp over a bucket", () => {
    // Fully ramped for the second half of a 20-day bucket, half ramped on average in the first
    expect(averageRampShare(day(1), day(21), day(1), day(11))).toBeCloseTo(
      0.75,
    );
    expect(averageRampShare(day(1), day(11), day(20), day(25))).toBe(0);
    expect(averageRampShare(day(1), day(11), day(1), day(1))).toBe(1);
  });

  it("counts a ship partway through the bucket", () => {
    // Started and shipped on day 21 of a 30-day bucket: shipped for 10 of 30 days
    expect(averageRampShare(day(1), day(31), day(21), day(21))).toBeCloseTo(
      10 / 30,
    );
  });
});

describe("buildCounterfactual", () => {
  const winner = row("won", 10 * DAYS_PER_YEAR, {
    startDate: new Date("2026-01-01T00:00:00Z"),
    endDate: new Date("2026-01-11T00:00:00Z"),
  });

  it("divides out each shipped winner's share of the daily total", () => {
    const series = [
      { date: new Date("2026-01-01T00:00:00Z"), value: 4, total: 100 },
      { date: new Date("2026-01-20T00:00:00Z"), value: 5, total: 100 },
    ];
    const result = buildCounterfactual(series, [winner, row("lost", 99)]);
    expect(result?.points[0].without).toBe(4);
    // 10 per day on a 100 per day total is a 10% lift once shipped
    expect(result?.points[0].lift).toBe(0);
    expect(result?.points[1].lift).toBeCloseTo(0.1);
    expect(result?.points[1].without).toBeCloseTo(5 / 1.1);
  });

  it("keeps the actual line when the metric has no daily total", () => {
    const series = [{ date: new Date(), value: 1, total: 0 }];
    const result = buildCounterfactual(series, [winner]);
    expect(result?.estimable).toBe(false);
    expect(result?.points[0]).toMatchObject({ actual: 1, without: 1 });
  });

  it("weights each bucket's daily total by the days it covers", () => {
    const day = (d: number) => new Date(Date.UTC(2026, 0, d));
    const series = [
      { date: day(1), end: day(2), value: 1, total: 1000 },
      { date: day(2), end: day(32), value: 1, total: 100 },
    ];
    // 1 day at 1,000 and 30 days at 100
    expect(buildCounterfactual(series, [])?.meanTotal).toBeCloseTo(4000 / 31);
  });
});

describe("toSeries", () => {
  const exploration = (
    dateStart: string,
    dateEnd: string,
    rows: [string, number, number][],
  ) =>
    ({
      dateStart,
      dateEnd,
      result: {
        rows: rows.map(([day, numerator, denominator]) => ({
          dimensions: [day],
          values: [{ numerator, denominator }],
        })),
      },
    }) as unknown as ProductAnalyticsExploration;
  const config = (showAs?: "per_unit") =>
    ({
      dataset: { type: "metric", values: [{ type: "metric", showAs }] },
    }) as unknown as ExplorationConfig;

  it("charts mean metrics per unit, from the value's own setting", () => {
    const [point] = toSeries(
      exploration("2026-01-01T00:00:00Z", "2026-01-31T23:59:59.999Z", [
        ["2026-01-01", 500, 100],
      ]),
      config("per_unit"),
    );
    expect(point.value).toBe(5);
  });

  it("turns monthly totals into daily rates over the days each covers", () => {
    const points = toSeries(
      exploration("2026-01-15T00:00:00Z", "2026-06-15T12:00:00Z", [
        ["2026-01-01", 170, 1],
        ["2026-02-01", 280, 1],
        ["2026-06-01", 145, 1],
      ]),
      config(),
    );
    // January counts from the 15th, and June ends partway through the 15th
    expect(points[0].date).toEqual(new Date("2026-01-15T00:00:00Z"));
    expect(points.map((p) => p.value)).toEqual([10, 10, 10]);
    expect(points.map((p) => p.total)).toEqual([10, 10, 10]);
    expect(points.map((p) => p.complete)).toEqual([true, true, false]);
  });
});

describe("readDateRange", () => {
  it("falls back to the default range for an invalid custom date", () => {
    const range = readDateRange({
      range: "customDateRange",
      start: "invalid",
      end: "2026-12-24",
    });
    expect(range.predefined).toBe("last90Days");
    expect(range.startDate).toBeNull();
  });
});
