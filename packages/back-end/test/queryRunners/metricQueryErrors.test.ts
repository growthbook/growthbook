import type { ExperimentMetricInterface } from "shared/experiments";
import type { QueryInterface } from "shared/types/query";
import {
  getDependenciesFailedError,
  getMetricQueryErrors,
  getResultMetricIds,
} from "back-end/src/queryRunners/metricQueryErrors";
import { getUnitDimQueryName } from "back-end/src/queryRunners/unitDimensionQueryNaming";
import { factMetricFactory } from "../factories/FactMetric.factory";
import { createMockQuery } from "./queryMocks";

const query = (
  id: string,
  overrides: Partial<QueryInterface>,
): QueryInterface => ({
  ...createMockQuery(id, overrides.status ?? "succeeded"),
  ...overrides,
});

describe("getResultMetricIds", () => {
  it("includes the steps of a funnel, which have results of their own", () => {
    const step = (name: string) => ({
      name,
      factTableId: "ft_1",
      rowFilters: [],
    });
    const funnel = {
      id: "fact__funnel",
      name: "Funnel",
      metricType: "funnel",
      numerator: null,
      denominator: null,
      funnelSettings: { steps: [step("View"), step("Signup")] },
    } as unknown as ExperimentMetricInterface;

    expect(
      getResultMetricIds([factMetricFactory.build({ id: "fact__a" }), funnel]),
    ).toEqual([
      "fact__a",
      "fact__funnel",
      "fact__funnel?step=0",
      "fact__funnel?step=1",
    ]);
  });
});

describe("getMetricQueryErrors", () => {
  it("gives every metric of a failed query its error and leaves the rest alone", () => {
    const queries = new Map([
      [
        "group_0",
        query("qry_0", {
          status: "failed",
          error: "column not found",
          metricIds: ["a", "b"],
        }),
      ],
      ["group_1", query("qry_1", { metricIds: ["c"] })],
    ]);

    expect(getMetricQueryErrors(queries, queries)).toEqual(
      new Map([
        ["a", "column not found"],
        ["b", "column not found"],
      ]),
    );
  });

  it("reports the root cause when the metric query never ran", () => {
    const metricQuery = query("qry_metric", {
      status: "failed",
      error: getDependenciesFailedError(["qry_middle"]),
      dependencies: ["qry_ok", "qry_middle"],
      metricIds: ["a"],
    });
    const allQueries = new Map([
      ["ok", query("qry_ok", {})],
      [
        "units",
        query("qry_units", { status: "failed", error: "permission denied" }),
      ],
      [
        "middle",
        query("qry_middle", {
          status: "failed",
          error: getDependenciesFailedError(["qry_units"]),
          dependencies: ["qry_units"],
        }),
      ],
      ["a", metricQuery],
    ]);

    expect(
      getMetricQueryErrors(new Map([["a", metricQuery]]), allQueries),
    ).toEqual(new Map([["a", "permission denied"]]));
  });

  it("does not blame the overall result for a failed breakdown query", () => {
    const queries = new Map([
      ["a", query("qry_a", { metricIds: ["a"] })],
      [
        getUnitDimQueryName("country", "a"),
        query("qry_dim", {
          status: "failed",
          error: "out of memory",
          metricIds: ["a"],
        }),
      ],
    ]);

    expect(getMetricQueryErrors(queries, queries)).toEqual(new Map());
  });
});
