import { ExperimentTableRow } from "@/services/experiments";
import { limitDimensionValueRows } from "@/hooks/useExperimentDimensionRows";

const METRIC_ID = "fact__revenue";

function valueRow(name: string): ExperimentTableRow {
  return {
    label: name,
    dimensionValue: name,
    metric: { id: METRIC_ID } as ExperimentTableRow["metric"],
    metricOverrideFields: [],
    variations: [],
    resultGroup: "goal",
  };
}

function childRow(parentValue: string, label: string): ExperimentTableRow {
  return {
    ...valueRow(parentValue),
    label,
    isChildRow: true,
    childRowType: "slice",
    parentRowId: `${METRIC_ID}:${parentValue}`,
  };
}

const labels = (rows: ExperimentTableRow[]) => rows.map((r) => r.label);

describe("limitDimensionValueRows", () => {
  it("keeps every row when the values fit under the limit", () => {
    const rows = [valueRow("US"), valueRow("UK")];
    const result = limitDimensionValueRows(rows, 6);
    expect(result.hiddenCount).toBe(0);
    expect(result.rows).toEqual(rows);
  });

  it("keeps the first N values and counts the rest", () => {
    const rows = ["a", "b", "c", "d"].map(valueRow);
    const result = limitDimensionValueRows(rows, 2);
    expect(labels(result.rows)).toEqual(["a", "b"]);
    expect(result.hiddenCount).toBe(2);
  });

  it("keeps the child rows of values that survive the cut", () => {
    const rows = [
      valueRow("a"),
      childRow("a", "a: shoes"),
      valueRow("b"),
      childRow("b", "b: shoes"),
    ];
    const result = limitDimensionValueRows(rows, 1);
    expect(labels(result.rows)).toEqual(["a", "a: shoes"]);
    expect(result.hiddenCount).toBe(1);
  });

  it("drops the child rows of values that are cut, and does not count them", () => {
    const rows = [
      valueRow("a"),
      valueRow("b"),
      childRow("b", "b: shoes"),
      childRow("b", "b: hats"),
      valueRow("c"),
    ];
    const result = limitDimensionValueRows(rows, 1);
    expect(labels(result.rows)).toEqual(["a"]);
    // Two values held back, not four rows.
    expect(result.hiddenCount).toBe(2);
  });

  it("resumes keeping children after a cut value is followed by a kept one", () => {
    // Only reachable with a limit high enough to re-admit a later value;
    // guards the dropping flag against leaking across values.
    const rows = [valueRow("a"), childRow("a", "a: shoes"), valueRow("b")];
    const result = limitDimensionValueRows(rows, 2);
    expect(labels(result.rows)).toEqual(["a", "a: shoes", "b"]);
    expect(result.hiddenCount).toBe(0);
  });
});
