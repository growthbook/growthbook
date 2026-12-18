import { SnapshotMetric } from "shared/types/experiment-snapshot";
import { MetricDefaults } from "shared/types/organization";
import { ExperimentMetricDefinition } from "shared/experiments";
import { FunnelFactMetricInterface } from "shared/types/fact-table";
import { sortExperimentTableRows } from "@/hooks/useTableSorting";
import { ExperimentTableRow } from "@/services/experiments";

const metricDefaults: MetricDefaults = { minimumSampleSize: 0 };

const FUNNEL_METRIC_ID = "fact__funnel";
const funnelMetric = {
  id: FUNNEL_METRIC_ID,
  name: "Signup Funnel",
  metricType: "funnel",
  numerator: null,
  denominator: null,
  inverse: false,
  funnelSettings: {
    steps: [
      { name: "View", factTableId: "ft", rowFilters: [], optional: false },
      { name: "Signup", factTableId: "ft", rowFilters: [], optional: false },
      { name: "Purchase", factTableId: "ft", rowFilters: [], optional: false },
    ],
  },
} as unknown as FunnelFactMetricInterface;
const realMetric = { ...funnelMetric, id: "fact__real_metric" };

// A baseline plus one treatment variation; `expected` drives the change sort.
function variations(expected: number): SnapshotMetric[] {
  const baseline = { users: 1000, value: 500, cr: 0.5 } as SnapshotMetric;
  const treatment = {
    users: 1000,
    value: 500,
    cr: 0.5,
    expected,
  } as SnapshotMetric;
  return [baseline, treatment];
}

function parentRow(metric: ExperimentMetricDefinition): ExperimentTableRow {
  return {
    label: metric.name,
    metric,
    metricOverrideFields: [],
    variations: variations(0),
    resultGroup: "goal",
  };
}

function childRow(
  parentId: string,
  childRowType: "slice" | "funnelStep",
  expected: number,
  extra: Partial<ExperimentTableRow>,
): ExperimentTableRow {
  return {
    label: "child",
    metric: realMetric,
    metricOverrideFields: [],
    variations: variations(expected),
    resultGroup: "goal",
    parentRowId: parentId,
    isChildRow: true,
    childRowType,
    ...extra,
  };
}

describe("sortExperimentTableRows", () => {
  // Insertion order deliberately does NOT match the `expected` sort order.
  const funnelChildren = [
    childRow(FUNNEL_METRIC_ID, "funnelStep", 10, { funnelStepIndex: 0 }),
    childRow(FUNNEL_METRIC_ID, "funnelStep", 30, { funnelStepIndex: 1 }),
    childRow(FUNNEL_METRIC_ID, "funnelStep", 20, { funnelStepIndex: 2 }),
  ];
  const sliceChildren = [
    childRow("fact__real_metric", "slice", 10, {}),
    childRow("fact__real_metric", "slice", 30, {}),
    childRow("fact__real_metric", "slice", 20, {}),
  ];
  const rows: ExperimentTableRow[] = [
    parentRow(funnelMetric),
    ...funnelChildren,
    parentRow(realMetric),
    ...sliceChildren,
  ];

  const sorted = sortExperimentTableRows({
    rows,
    sortBy: "change",
    statsEngine: "frequentist",
    sortDirection: "desc",
    metricDefaults,
  });

  it("keeps funnel step children in funnel order regardless of the sort", () => {
    const funnelSteps = sorted.filter(
      (r) => r.parentRowId === FUNNEL_METRIC_ID,
    );
    expect(funnelSteps.map((r) => r.funnelStepIndex)).toEqual([0, 1, 2]);
  });

  it("sorts slice children by the compare metric within their group", () => {
    const slices = sorted.filter((r) => r.parentRowId === "fact__real_metric");
    const expectedSequence = slices.map((r) => r.variations[1]?.expected);
    // Reordered away from the [10, 30, 20] insertion order into a sorted run.
    expect(expectedSequence).not.toEqual([10, 30, 20]);
    const ascending = [...expectedSequence].sort((a, b) => (a ?? 0) - (b ?? 0));
    const descending = [...ascending].reverse();
    expect(
      expectedSequence.every((v, i) => v === ascending[i]) ||
        expectedSequence.every((v, i) => v === descending[i]),
    ).toBe(true);
  });

  it("returns rows unchanged when no sort is active", () => {
    const unsorted = sortExperimentTableRows({
      rows,
      sortBy: "change",
      sortDirection: null,
      statsEngine: "frequentist",
      metricDefaults,
    });
    expect(unsorted).toBe(rows);
  });
});

describe("result sorting with a selected baseline", () => {
  const options = {
    sortBy: "significance",
    sortDirection: "asc",
    statsEngine: "frequentist",
    baselineRow: 1,
    metricDefaults: { minimumSampleSize: 150 },
  } as const;

  function row(label: string, ...variations: SnapshotMetric[]) {
    return {
      ...parentRow({ ...realMetric, id: label, name: label }),
      variations,
    };
  }

  function result(value: number, pValue?: number): SnapshotMetric {
    return { users: 1000, value, cr: value / 1000, pValue };
  }

  const a = row("A", result(510, 0.658), result(500), result(550, 0.033));
  const b = row("B", result(147, 0.608), result(155), result(145, 0.517));

  it("checks the minimum against the selected baseline for each visible comparison", () => {
    for (const rows of [
      [a, b],
      [b, a],
    ]) {
      expect(
        sortExperimentTableRows({ ...options, rows }).map((r) => r.label),
      ).toEqual(["A", "B"]);
      expect(
        sortExperimentTableRows({
          ...options,
          rows,
          sortDirection: "desc",
        }).map((r) => r.label),
      ).toEqual(["B", "A"]);
    }
  });

  it("sorts by the first variation when the other treatment is hidden", () => {
    const sorted = sortExperimentTableRows({
      ...options,
      rows: [a, b],
      variationFilter: [2],
    });
    expect(sorted.map((r) => r.label)).toEqual(["B", "A"]);
  });

  it("sorts change against the selected baseline in a two-variation experiment", () => {
    const high = row("High", ...variations(0.1).reverse());
    const low = row("Low", ...variations(-0.1).reverse());
    const sorted = sortExperimentTableRows({
      ...options,
      sortBy: "change",
      rows: [low, high],
    });
    expect(sorted.map((r) => r.label)).toEqual(["High", "Low"]);
  });

  it("sorts chance to win against the selected baseline", () => {
    const low = row("Low", { ...result(480), chanceToWin: 0.2 }, result(500));
    const high = row("High", { ...result(520), chanceToWin: 0.8 }, result(500));
    const sorted = sortExperimentTableRows({
      ...options,
      statsEngine: "bayesian",
      rows: [low, high],
    });
    expect(sorted.map((r) => r.label)).toEqual(["High", "Low"]);
  });

  it("treats a missing p-value as 1 regardless of input order and keeps no-data rows last", () => {
    const known = row("Known", result(500), result(480, 0.05));
    const missing = row("Missing", result(500), result(480));
    const empty = row("Empty", result(500), result(0));
    for (const rows of [
      [known, missing, empty],
      [missing, known, empty],
    ]) {
      const params = { ...options, baselineRow: 0, rows };
      expect(sortExperimentTableRows(params).map((r) => r.label)).toEqual([
        "Known",
        "Missing",
        "Empty",
      ]);
      expect(
        sortExperimentTableRows({ ...params, sortDirection: "desc" }).map(
          (r) => r.label,
        ),
      ).toEqual(["Missing", "Known", "Empty"]);
    }
  });
});
