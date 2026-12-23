import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import {
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import { ExperimentInterface } from "shared/types/experiment";
import { DimensionInterface } from "shared/types/dimension";
import {
  toPublicDimension,
  toPublicExperiment,
  toPublicFactTable,
  toPublicMetric,
  toPublicSnapshot,
} from "back-end/src/util/publicShare";

// Every private value in the fixtures carries this marker, so one check covers
// any field that slips through.
const SECRET = "SECRET";
const leaks = (value: unknown) => JSON.stringify(value).includes(SECRET);

describe("public share projections", () => {
  it("drops SQL, query ids and error text from a snapshot", () => {
    const snapshot = {
      id: "snp_1",
      organization: SECRET,
      error: `syntax error near ${SECRET}`,
      queries: [{ name: "results", status: "failed", query: SECRET }],
      analyses: [
        { analysisKey: "a", status: "error", error: SECRET, results: [] },
      ],
      health: {
        traffic: {
          overall: { name: "All", srm: 1 },
          dimension: { country: [{ name: SECRET, srm: 1 }] },
          error: SECRET,
        },
        clusterUnits: {
          clusters: [
            { id: "big", variation: 0, units: 9, pct: 0.9 },
            { id: SECRET, variation: 1, units: 1, pct: 0.1 },
          ],
          error: "TOO_MANY_ROWS",
        },
      },
      settings: {
        queryFilter: SECRET,
        segment: SECRET,
        datasourceId: SECRET,
        exposureQueryId: SECRET,
        goalMetrics: ["met_1"],
        dimensions: [{ id: "dim_1", settings: { sql: SECRET } }],
        metricSettings: [
          {
            id: "met_1",
            settings: { sql: SECRET },
            computedSettings: { properPrior: true, extra: SECRET },
          },
        ],
      },
    } as unknown as ExperimentSnapshotInterface;

    const result = toPublicSnapshot(snapshot);
    expect(leaks(result)).toBe(false);
    expect(result).toMatchObject({
      id: "snp_1",
      error: "Snapshot failed",
      queries: [{ name: "results", status: "failed" }],
      analyses: [{ analysisKey: "a", status: "error", error: "Failed" }],
      health: {
        traffic: { overall: { srm: 1 }, dimension: {}, error: "Failed" },
        clusterUnits: { clusters: [{ id: "big" }], error: "TOO_MANY_ROWS" },
      },
      settings: {
        goalMetrics: ["met_1"],
        dimensions: [{ id: "dim_1" }],
        metricSettings: [
          { id: "met_1", computedSettings: { properPrior: true } },
        ],
      },
    });
  });

  it("says a data source is set without naming it", () => {
    const experiment = { variations: [], phases: [] };
    const publicDatasource = (datasource: string) =>
      toPublicExperiment({
        ...experiment,
        datasource,
      } as unknown as ExperimentInterface).datasource;

    expect(publicDatasource(SECRET)).toBe("hidden");
    expect(publicDatasource("")).toBe("");
  });

  it("keeps only the fact table columns the shared metrics slice on", () => {
    const factTable = {
      id: "ftb_1",
      userIdTypes: ["user_id"],
      userIdColumns: { user_id: "SECRET_uid" },
      sql: SECRET,
      eventName: SECRET,
      datasource: SECRET,
      filters: [{ id: "flt_1", value: SECRET }],
      columns: [
        {
          column: "SECRET_amount",
          datatype: "number",
          numberFormat: "currency",
          topValues: [SECRET],
          sql: SECRET,
        },
        { column: "country", datatype: "string", autoSlices: ["US"] },
        { column: "plan", datatype: "string", autoSlices: [SECRET] },
        { column: "SECRET_unused", datatype: "string" },
        { column: "SECRET_uid", datatype: "string" },
      ],
    } as unknown as FactTableInterface;
    const metric = {
      id: "fact__1",
      metricType: "mean",
      numerator: {
        factTableId: "ftb_1",
        column: "SECRET_amount",
        aggregation: "sum",
        aggregateFilterColumn: "SECRET_amount",
      },
      denominator: { factTableId: "ftb_1", column: "$$count" },
      metricAutoSlices: ["country"],
    } as unknown as FactMetricInterface;

    const result = toPublicFactTable(
      factTable,
      [metric],
      [
        { slices: [{ column: "plan", levels: ["pro"] }] },
        { slices: [{ column: "SECRET_uid", levels: ["1"] }] },
      ],
    );
    expect(leaks(result)).toBe(false);
    expect(result).toEqual({
      id: "ftb_1",
      userIdTypes: ["user_id"],
      columns: [
        { column: "country", datatype: "string", autoSlices: ["US"] },
        { column: "plan", datatype: "string" },
      ],
    });

    const publicMetric = toPublicMetric(metric, () => factTable);
    expect(leaks(publicMetric)).toBe(false);
    expect(publicMetric).toMatchObject({
      numerator: { column: "", aggregation: "sum", numberFormat: "currency" },
      denominator: { column: "$$count", numberFormat: "" },
    });
  });

  it("drops a same-named column on a fact table no shared metric slices on", () => {
    const factTable = {
      id: "ftb_2",
      userIdTypes: [],
      columns: [
        { column: "country", datatype: "string", autoSlices: [SECRET] },
      ],
    } as unknown as FactTableInterface;
    const metrics = [
      {
        metricType: "mean",
        numerator: { factTableId: "ftb_1", column: "amount" },
        metricAutoSlices: ["country"],
      },
      {
        metricType: "mean",
        numerator: { factTableId: "ftb_2", column: "country" },
      },
    ] as unknown as FactMetricInterface[];

    expect(toPublicFactTable(factTable, metrics).columns).toEqual([]);
  });

  it("drops dimension SQL", () => {
    const dimension = {
      id: "dim_1",
      name: "Country",
      sql: SECRET,
    } as unknown as DimensionInterface;
    expect(toPublicDimension(dimension)).toEqual({
      id: "dim_1",
      name: "Country",
    });
  });
});
