import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { FactTableInterface } from "shared/types/fact-table";
import { DimensionInterface } from "shared/types/dimension";
import {
  toPublicDimension,
  toPublicFactTable,
  toPublicReport,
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

describe("toPublicReport phase metadata", () => {
  const report = {
    id: "rep_1",
    type: "experiment-snapshot",
    title: "A report",
    description: "",
    dateCreated: new Date(),
    experimentId: "exp_1",
    experimentAnalysisSettings: {},
    experimentMetadata: {
      type: "standard",
      phaseIndex: 0,
      variations: [
        { id: "var_a", key: "0", name: "Control" },
        { id: "var_b", key: "1", name: "Variation 1" },
      ],
      phases: [
        {
          dateStarted: new Date(),
          variationWeights: [0.2, 0.8],
          variations: [{ id: "var_a" }, { id: "var_b" }],
        },
      ],
    },
  } as unknown as Parameters<typeof toPublicReport>[0];

  // Without these the public page can only pair weights by position, so it
  // disagrees with the private page once variations are reordered.
  it("carries the analyzed phase and each phase's variation ids", () => {
    const pub = toPublicReport(report);

    expect(pub.experimentMetadata.phaseIndex).toBe(0);
    expect(pub.experimentMetadata.phases[0].variations).toEqual([
      { id: "var_a" },
      { id: "var_b" },
    ]);
    expect(pub.experimentMetadata.phases[0].variationWeights).toEqual([
      0.2, 0.8,
    ]);
  });
});
