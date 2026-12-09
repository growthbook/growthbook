import {
  ColumnInterface,
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import { getRecommendedFactMetrics } from "./recommendedFactMetrics";

function column(
  name: string,
  datatype: ColumnInterface["datatype"],
  extra: Partial<ColumnInterface> = {},
): ColumnInterface {
  return { column: name, name, datatype, ...extra } as ColumnInterface;
}

function inlineColumn(name: string, topValues: string[]): ColumnInterface {
  return column(name, "string", { alwaysInlineFilter: true, topValues });
}

function table(
  columns: ColumnInterface[],
  extra: Partial<FactTableInterface> = {},
): FactTableInterface {
  return {
    id: "ft_target",
    name: "Target",
    datasource: "ds_1",
    userIdTypes: ["user_id"],
    userIdColumns: {},
    columns,
    ...extra,
  } as FactTableInterface;
}

function metric(
  factTableId: string,
  metricType: FactMetricInterface["metricType"],
  numerator: Partial<NonNullable<FactMetricInterface["numerator"]>>,
  extra: Partial<FactMetricInterface> = {},
): FactMetricInterface {
  return {
    id: `fact__${Math.random()}`,
    datasource: "ds_1",
    metricType,
    numerator: { factTableId, column: "$$count", rowFilters: [], ...numerator },
    denominator: null,
    ...extra,
  } as FactMetricInterface;
}

function names(
  factTable: FactTableInterface,
  existing: FactMetricInterface[] = [],
) {
  return getRecommendedFactMetrics(factTable, existing).map((m) => m.name);
}

it("suggests top values from every inline filter column, at most 5 each", () => {
  const result = names(
    table([
      inlineColumn("country", ["US", "UK", "CA"]),
      inlineColumn("browser", [
        "chrome",
        "safari",
        "firefox",
        "edge",
        "opera",
        "brave",
        "ie",
      ]),
    ]),
  );
  expect(result).toContain("CA - Proportion of Users");
  expect(result).toContain("CA - Count per User");
  expect(result).toContain("opera - Proportion of Users");
  expect(result).not.toContain("brave - Proportion of Users");
  expect(result).not.toContain("ie - Count per User");
  expect(result).toHaveLength(2 + (3 + 5) * 2);
});

it("caps the list at 20 suggestions", () => {
  const values = ["a", "b", "c", "d", "e"];
  const result = names(
    table([
      inlineColumn("one", values),
      inlineColumn("two", values),
      inlineColumn("three", values),
    ]),
  );
  expect(result).toHaveLength(20);
  expect(result.slice(0, 2)).toEqual(["Proportion of Users", "Count per User"]);
});

it("hides only suggestions that exactly match an existing Fact Metric", () => {
  const result = names(table([inlineColumn("country", ["US", "UK"])]), [
    metric("ft_target", "proportion", {
      column: "$$distinctUsers",
      rowFilters: [{ column: "country", operator: "=", values: ["US"] }],
    }),
    metric("ft_target", "mean", { column: "$$count" }),
  ]);
  expect(result).not.toContain("US - Proportion of Users");
  expect(result).not.toContain("Count per User");
  expect(result).toContain("US - Count per User");
  expect(result).toContain("Proportion of Users");
});
