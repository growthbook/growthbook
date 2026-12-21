import { renderHook } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import {
  DimensionFindingArm,
  DimensionFindingComputedRow,
} from "shared/enterprise";
import {
  ExperimentReportResultDimension,
  ExperimentReportVariation,
} from "shared/types/report";
import { SnapshotMetric } from "shared/types/experiment-snapshot";
import { ExperimentMetricDefinition } from "shared/experiments";
import { ExperimentTableRow } from "@/services/experiments";
import useFindingsRows from "@/components/Experiment/Findings/useFindingsRows";

const VARIATIONS: ExperimentReportVariation[] = [
  { id: "v0", index: 0, name: "Control", weight: 0.34 },
  { id: "v1", index: 1, name: "Dev", weight: 0.33 },
  { id: "v2", index: 2, name: "Dev B", weight: 0.33 },
];

const metric = (id: string, name: string) =>
  ({ id, name }) as unknown as ExperimentMetricDefinition;

const METRICS: Record<string, ExperimentMetricDefinition> = {
  purchases: metric("purchases", "Purchases"),
  orders: metric("orders", "Orders"),
  latency: metric("latency", "Page Load Time"),
};

type FindingOverrides = Pick<
  DimensionFindingComputedRow,
  "metricId" | "variationId" | "value"
> &
  Partial<{
    dimensionId: string;
    unitShare: number;
    gap: number;
    z: number | null;
    pValueAdjusted: number | null;
    tier: DimensionFindingComputedRow["tier"];
    lift: number | null;
    ciLower: number | null;
    ciUpper: number | null;
    ciAdjusted: [number | null, number | null];
    pValue: number;
    chanceToWin: number;
    variation: DimensionFindingArm;
    baseline: DimensionFindingArm;
  }>;

function finding(over: FindingOverrides): DimensionFindingComputedRow {
  const {
    dimensionId = "exp:browser",
    unitShare = 0.2,
    gap = 0,
    z = 3,
    pValueAdjusted = 0.004,
    tier = "high",
    lift = 0.069,
    ciLower = 0.02,
    ciUpper = 0.11,
    ciAdjusted,
    pValue = 0.013,
    chanceToWin,
    variation = { value: 500 },
    baseline = { value: 480 },
    ...rest
  } = over;
  return {
    ...rest,
    dimensionId,
    unitShare,
    gap,
    tier,
    sliceVsRest: { z, pValueAdjusted },
    slice: {
      lift,
      ciLower,
      ciUpper,
      ...(ciAdjusted ? { ciAdjusted } : {}),
      ...(chanceToWin === undefined ? { pValue } : { chanceToWin }),
      variation,
      baseline,
    },
  };
}

const stat = (value: number): SnapshotMetric => ({
  value,
  cr: 0.5,
  users: 100,
});

const overallResult = (): ExperimentReportResultDimension => ({
  name: "",
  srm: 1,
  variations: VARIATIONS.map(() => ({
    users: 1000,
    metrics: {
      purchases: stat(900),
      orders: stat(800),
      latency: stat(700),
    },
  })),
});

function rows(
  findings: DimensionFindingComputedRow[],
  overall: ExperimentReportResultDimension | undefined = overallResult(),
) {
  return renderHook(() =>
    useFindingsRows({
      findings,
      overallResult: overall,
      variations: VARIATIONS,
      baselineRow: 0,
      goalMetrics: ["purchases", "orders"],
      secondaryMetrics: [],
      guardrailMetrics: ["latency"],
      getExperimentMetricById: (id) => METRICS[id] ?? null,
    }),
  ).result.current;
}

function rowsWithBreakdown(
  findings: DimensionFindingComputedRow[],
  breakdown: Record<string, ExperimentReportResultDimension[]>,
  options: { allDimensionIds?: string[]; dimensionFilter?: string } = {},
) {
  return renderHook(() =>
    useFindingsRows({
      findings,
      overallResult: overallResult(),
      variations: VARIATIONS,
      baselineRow: 0,
      goalMetrics: ["purchases", "orders"],
      secondaryMetrics: [],
      guardrailMetrics: ["latency"],
      getExperimentMetricById: (id) => METRICS[id] ?? null,
      getBreakdownResults: (dimensionId) => breakdown[dimensionId],
      ...options,
    }),
  ).result.current;
}

function breakdownValue(
  name: string,
  stats: Record<string, SnapshotMetric>,
): ExperimentReportResultDimension {
  return {
    name,
    srm: 1,
    variations: VARIATIONS.map(() => ({ users: 100, metrics: stats })),
  };
}

// Rows are built per comparison, so an assertion names the one it is about.
const labelsFor = (rows: ExperimentTableRow[], variationIndex: number) =>
  rows
    .filter(
      (r) => !r.variationIndexes || r.variationIndexes.includes(variationIndex),
    )
    .map((r) => r.label);

// A default parameter would swallow an explicit undefined.
function rowsWithoutOverall(findings: DimensionFindingComputedRow[]) {
  return renderHook(() =>
    useFindingsRows({
      findings,
      overallResult: undefined,
      variations: VARIATIONS,
      baselineRow: 0,
      goalMetrics: ["purchases", "orders"],
      secondaryMetrics: [],
      guardrailMetrics: ["latency"],
      getExperimentMetricById: (id) => METRICS[id] ?? null,
    }),
  ).result.current;
}

describe("useFindingsRows", () => {
  it("groups by metric and puts an Overall row above each variation's findings", () => {
    const { tables } = rows([
      finding({ metricId: "purchases", variationId: "v1", value: "Firefox" }),
      finding({ metricId: "purchases", variationId: "v1", value: "Brazil" }),
      finding({ metricId: "purchases", variationId: "v2", value: "Safari" }),
    ]);

    expect(tables).toHaveLength(1);
    expect(tables[0].rows.map((r) => r.label)).toEqual([
      "Purchases",
      "Overall",
      "Firefox",
      "Brazil",
      "Overall",
      "Safari",
    ]);
    expect(tables[0].rows[0].labelOnly).toBe(true);
  });

  it("scopes every row to the variation it was found for", () => {
    const { tables } = rows([
      finding({ metricId: "purchases", variationId: "v1", value: "Firefox" }),
      finding({ metricId: "purchases", variationId: "v2", value: "Safari" }),
    ]);
    const byLabel = Object.fromEntries(
      tables[0].rows.map((r) => [`${r.label}:${r.variationIndexes}`, r]),
    );

    expect(byLabel["Firefox:1"]).toBeDefined();
    expect(byLabel["Safari:2"]).toBeDefined();
    // The metric name row spans every variation.
    expect(tables[0].rows[0].variationIndexes).toBeUndefined();
  });

  it("places the finding's stats at its own variation index", () => {
    const { tables } = rows([
      finding({
        metricId: "purchases",
        variationId: "v2",
        value: "Safari",
        lift: 0.094,
        ciLower: 0.04,
        ciUpper: 0.15,
        pValue: 0.0004,
        variation: { value: 620 },
        baseline: { value: 590 },
      }),
    ]);
    const safari = tables[0].rows.find((r) => r.label === "Safari");

    expect(safari?.variations[2]).toMatchObject({
      value: 620,
      expected: 0.094,
      ci: [0.04, 0.15],
      pValue: 0.0004,
    });
    expect(safari?.variations[0].value).toBe(590);
    // The variation that was not found keeps an empty arm.
    expect(safari?.variations[1]).toMatchObject({ value: 0 });
  });

  it("counts findings without counting Overall or metric rows", () => {
    const { findingCount } = rows([
      finding({ metricId: "purchases", variationId: "v1", value: "Firefox" }),
      finding({ metricId: "purchases", variationId: "v2", value: "Safari" }),
      finding({ metricId: "orders", variationId: "v1", value: "Brazil" }),
    ]);
    expect(findingCount).toBe(3);
  });

  it("orders metrics as the experiment lists them", () => {
    const { tables } = rows([
      finding({ metricId: "orders", variationId: "v1", value: "Brazil" }),
      finding({ metricId: "purchases", variationId: "v1", value: "Firefox" }),
    ]);
    expect(tables.map((t) => t.metric.id)).toEqual(["purchases", "orders"]);
  });

  it("treats a metric outside goal and secondary as a guardrail", () => {
    const { tables } = rows([
      finding({ metricId: "latency", variationId: "v1", value: "Safari" }),
    ]);
    expect(tables[0].resultGroup).toBe("guardrail");
  });

  it("omits the Overall row when the snapshot has no result for the metric", () => {
    const { tables } = rowsWithoutOverall([
      finding({ metricId: "purchases", variationId: "v1", value: "Firefox" }),
    ]);
    expect(tables[0].rows.map((r) => r.label)).toEqual([
      "Purchases",
      "Firefox",
    ]);
  });

  it("lists the dimension's other values after the finding", () => {
    const { tables } = rowsWithBreakdown(
      [
        finding({
          metricId: "purchases",
          variationId: "v1",
          value: "Firefox",
          dimensionId: "exp:browser",
        }),
      ],
      {
        "exp:browser": [
          breakdownValue("Firefox", { purchases: stat(500) }),
          breakdownValue("Chrome", { purchases: stat(900) }),
          breakdownValue("Safari", { purchases: stat(300) }),
        ],
      },
    );

    expect(labelsFor(tables[0].rows, 1)).toEqual([
      "Purchases",
      "Overall",
      "Firefox",
      "Chrome",
      "Safari",
    ]);

    const [, , firefox, chrome] = tables[0].rows;
    // The finding itself is not repeated among the other values.
    expect(firefox.isChildRow).toBeUndefined();
    expect(chrome.isChildRow).toBe(true);
    // Every row says which dimension it came from, findings or not.
    expect(firefox.dimensionId).toBe("exp:browser");
    expect(chrome.dimensionId).toBe("exp:browser");
    // A non-finding's stats come from the breakdown, not the document.
    expect(chrome.variations[1].value).toBe(900);
  });

  it("does not repeat a sibling that is a finding in its own right", () => {
    const { tables } = rowsWithBreakdown(
      [
        finding({ metricId: "purchases", variationId: "v1", value: "Firefox" }),
        finding({ metricId: "purchases", variationId: "v1", value: "Chrome" }),
      ],
      {
        "exp:browser": [
          breakdownValue("Firefox", { purchases: stat(500) }),
          breakdownValue("Chrome", { purchases: stat(900) }),
          breakdownValue("Safari", { purchases: stat(300) }),
        ],
      },
    );

    const labels = labelsFor(tables[0].rows, 1);
    // Chrome has its own finding row, so it is not also listed as another value.
    expect(labels.filter((l) => l === "Chrome")).toHaveLength(1);
    // And a dimension's other values are listed once, not once per finding.
    expect(labels.filter((l) => l === "Safari")).toHaveLength(1);
    expect(labels).toEqual([
      "Purchases",
      "Overall",
      "Firefox",
      "Chrome",
      "Safari",
    ]);
  });

  it("lists a dimension that found nothing when all are asked for", () => {
    const { tables } = rowsWithBreakdown(
      [
        finding({
          metricId: "purchases",
          variationId: "v1",
          value: "Firefox",
          dimensionId: "exp:browser",
        }),
      ],
      {
        "exp:browser": [breakdownValue("Firefox", { purchases: stat(500) })],
        "exp:country": [breakdownValue("Brazil", { purchases: stat(700) })],
      },
      { allDimensionIds: ["exp:browser", "exp:country"] },
    );

    const labels = tables[0].rows.map((r) => r.label);
    // Brazil is in no finding, so only an all-dimensions pass reaches it.
    expect(labels).toContain("Brazil");
    expect(tables[0].rows.find((r) => r.label === "Brazil")?.dimensionId).toBe(
      "exp:country",
    );
  });

  it("shows one dimension only when filtered to it", () => {
    const { tables } = rowsWithBreakdown(
      [
        finding({
          metricId: "purchases",
          variationId: "v1",
          value: "Firefox",
          dimensionId: "exp:browser",
        }),
      ],
      {
        "exp:browser": [
          breakdownValue("Firefox", { purchases: stat(500) }),
          breakdownValue("Chrome", { purchases: stat(900) }),
        ],
        "exp:country": [breakdownValue("Brazil", { purchases: stat(700) })],
      },
      {
        allDimensionIds: ["exp:browser", "exp:country"],
        dimensionFilter: "exp:browser",
      },
    );

    const labels = tables[0].rows.map((r) => r.label);
    expect(labels).toContain("Chrome");
    expect(labels).not.toContain("Brazil");
  });

  it("keeps an interval with one open side", () => {
    const { tables } = rows([
      finding({
        metricId: "purchases",
        variationId: "v1",
        value: "Firefox",
        ciLower: null,
        ciUpper: 0.5,
      }),
    ]);
    const firefox = tables[0].rows.find((r) => r.label === "Firefox");
    expect(firefox?.variations[1].ci).toEqual([-Infinity, 0.5]);
  });

  it("reopens a corrected interval stored with null bounds", () => {
    const { tables } = rows([
      finding({
        metricId: "purchases",
        variationId: "v1",
        value: "Firefox",
        ciAdjusted: [null, null],
      }),
    ]);
    const firefox = tables[0].rows.find((r) => r.label === "Firefox");
    expect(firefox?.variations[1].ciAdjusted).toEqual([-Infinity, Infinity]);
  });

  it("drops the interval only when neither bound is given", () => {
    const { tables } = rows([
      finding({
        metricId: "purchases",
        variationId: "v1",
        value: "Firefox",
        ciLower: null,
        ciUpper: null,
      }),
    ]);
    const firefox = tables[0].rows.find((r) => r.label === "Firefox");
    expect(firefox?.variations[1].ci).toBeUndefined();
  });

  it("adds no siblings until the breakdown is loaded", () => {
    const { tables } = rowsWithBreakdown(
      [finding({ metricId: "purchases", variationId: "v1", value: "Firefox" })],
      {},
    );
    expect(labelsFor(tables[0].rows, 1)).toEqual([
      "Purchases",
      "Overall",
      "Firefox",
    ]);
  });

  it("lists the checked values under a comparison that found nothing", () => {
    const { tables } = rowsWithBreakdown(
      [finding({ metricId: "purchases", variationId: "v1", value: "Firefox" })],
      {
        "exp:browser": [
          breakdownValue("Firefox", { purchases: stat(500) }),
          breakdownValue("Chrome", { purchases: stat(900) }),
        ],
      },
    );

    // Dev B has no finding for this metric, so without its own rows the
    // table would leave the metric blank under that comparison.
    expect(labelsFor(tables[0].rows, 2)).toEqual([
      "Purchases",
      "Overall",
      "Firefox",
      "Chrome",
    ]);
  });

  it("drops a finding whose variation is not in the experiment", () => {
    const { tables, findingCount } = rows([
      finding({ metricId: "purchases", variationId: "v1", value: "Firefox" }),
      finding({ metricId: "purchases", variationId: "gone", value: "Edge" }),
    ]);
    const labels = tables[0].rows.map((r) => r.label);
    expect(labels).toContain("Firefox");
    expect(labels).not.toContain("Edge");
    // A row with no column to sit in is not counted either. The tab badge
    // counts what the run produced, so the two can differ for a variation
    // that has since been removed from the experiment.
    expect(findingCount).toBe(1);
  });

  it("drops a metric whose findings all fall away", () => {
    const { tables, findingCount } = rows([
      finding({ metricId: "purchases", variationId: "gone", value: "Edge" }),
      finding({ metricId: "orders", variationId: "v1", value: "Brazil" }),
    ]);
    // Only a name row would be left for Purchases, so it is not rendered.
    expect(tables.map((t) => t.metric.id)).toEqual(["orders"]);
    expect(findingCount).toBe(1);
  });

  it("orders guardrails after goals, by the experiment's own order", () => {
    const { tables } = rows([
      finding({ metricId: "latency", variationId: "v1", value: "Safari" }),
      finding({ metricId: "orders", variationId: "v1", value: "Brazil" }),
      finding({ metricId: "purchases", variationId: "v1", value: "Firefox" }),
    ]);
    expect(tables.map((t) => t.metric.id)).toEqual([
      "purchases",
      "orders",
      "latency",
    ]);
    expect(tables.map((t) => t.resultGroup)).toEqual([
      "goal",
      "goal",
      "guardrail",
    ]);
  });

  it("carries the stored cr and users onto both arms", () => {
    const { tables } = rows([
      finding({
        metricId: "purchases",
        variationId: "v1",
        value: "Firefox",
        variation: { value: 500, cr: 0.31, users: 820 },
        baseline: { value: 480, cr: 0.27, users: 790 },
      }),
    ]);
    const firefox = tables[0].rows.find((r) => r.label === "Firefox");

    // Zero cr short-circuits the minimum- and suspicious-change checks, so a
    // finding would always read as a win.
    expect(firefox?.variations[1]).toMatchObject({ cr: 0.31, users: 820 });
    expect(firefox?.variations[0]).toMatchObject({ cr: 0.27, users: 790 });
  });

  it("carries the stored sample size a quantile metric is judged by", () => {
    const quantileStats = (count: number) => ({
      users: count,
      count,
      stddev: 1,
      mean: 2,
    });
    const { tables } = rows([
      finding({
        metricId: "purchases",
        variationId: "v1",
        value: "Firefox",
        variation: { value: 500, stats: quantileStats(430) },
        baseline: { value: 480, stats: quantileStats(410) },
      }),
    ]);
    const firefox = tables[0].rows.find((r) => r.label === "Firefox");

    // hasEnoughData reads stats.count for quantile metrics; without it the
    // row renders with no lift, chance to win or interval.
    expect(firefox?.variations[1].stats?.count).toBe(430);
    expect(firefox?.variations[0].stats?.count).toBe(410);
  });

  it("renders a row with no stored totals as having no data", () => {
    const { tables } = rows([
      finding({
        metricId: "purchases",
        variationId: "v1",
        value: "Firefox",
        variation: {},
        baseline: {},
      }),
    ]);
    const firefox = tables[0].rows.find((r) => r.label === "Firefox");
    // Zero totals are what the table's minimum-sample-size rule suppresses.
    expect(firefox?.variations[1].value).toBe(0);
    expect(firefox?.variations[0].value).toBe(0);
  });
});
