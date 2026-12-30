import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { FactTableInterface } from "shared/types/fact-table";
import { DimensionInterface } from "shared/types/dimension";
import {
  toPublicDimension,
  toPublicFactTable,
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
        {
          analysisKey: "b",
          status: "success",
          results: [
            {
              name: "All",
              srm: 1,
              variations: [
                {
                  users: 1,
                  metrics: {
                    ok: { value: 1, cr: 1, users: 1 },
                    query: {
                      computeFailed: true,
                      queryFailed: true,
                      errorMessage: SECRET,
                    },
                    stats: { computeFailed: true, errorMessage: SECRET },
                  },
                },
              ],
            },
          ],
        },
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
      analyses: [
        { analysisKey: "a", status: "error", error: "Failed" },
        {
          analysisKey: "b",
          results: [
            {
              variations: [
                {
                  metrics: {
                    ok: { value: 1, cr: 1, users: 1 },
                    query: { errorMessage: "Query failed" },
                    stats: { errorMessage: "Analysis failed" },
                  },
                },
              ],
            },
          ],
        },
      ],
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

  it("drops fact table and dimension SQL and sampled column values", () => {
    const factTable = {
      id: "ftb_1",
      userIdTypes: ["user_id"],
      sql: SECRET,
      eventName: SECRET,
      datasource: SECRET,
      filters: [{ id: "flt_1", value: SECRET }],
      columns: [
        {
          column: "country",
          datatype: "string",
          topValues: [SECRET],
          sql: SECRET,
          autoSlices: ["US"],
        },
        { column: "plan", datatype: "string", autoSlices: [SECRET] },
      ],
    } as unknown as FactTableInterface;
    const result = toPublicFactTable(factTable, ["country"]);
    expect(leaks(result)).toBe(false);
    expect(result.columns).toEqual([
      { column: "country", datatype: "string", autoSlices: ["US"] },
      { column: "plan", datatype: "string" },
    ]);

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
