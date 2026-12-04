import {
  ExperimentDimension,
  ExperimentDimensionWithSpecifiedSlices,
} from "shared/types/integrations";
import { DataSourceInterface, ExposureQuery } from "shared/types/datasource";
import { ExperimentInterface } from "shared/validators";
import {
  SnapshotQueryRunnerKind,
  SnapshotType,
} from "shared/types/experiment-snapshot";
import { ReqContext } from "back-end/types/request";
import {
  assertResultsRunnerPostStratification,
  countDimensionLevels,
  getDimensionsWithSpecifiedSlices,
  planSnapshotDimensions,
  trimPrecomputedDimensionsToMaxCells,
} from "back-end/src/services/dimensions";

describe("trimPrecomputedDimensionsToMaxCells", () => {
  it("returns correct number of slices", () => {
    const dimensions: ExperimentDimensionWithSpecifiedSlices[] = [
      {
        type: "experiment" as const,
        id: "dim1",
        specifiedSlices: ["a", "b", "c"],
      },
      {
        type: "experiment" as const,
        id: "dim2",
        specifiedSlices: ["d", "e", "f"],
      },
    ];
    // with 2 variations, we should return all dimensions (2 * 4 * 4 = 32 < 1000)
    expect(trimPrecomputedDimensionsToMaxCells(dimensions, 2)).toEqual(
      dimensions,
    );
    // with 100 variations (just as an example) (100 * 4 * 4 = 1600 > 1000), so we only get the
    // first dimension
    expect(trimPrecomputedDimensionsToMaxCells(dimensions, 100)).toEqual([
      dimensions[0],
    ]);
    // with 1000 variations (just as an example) (1000 * 4 * 4 = 16000 > 1000), so we get no dimensions
    expect(trimPrecomputedDimensionsToMaxCells(dimensions, 1000)).toEqual([]);
  });

  it("computes dimension levels correctly", () => {
    const specifiedSlices = [
      {
        type: "experiment" as const,
        id: "dim1",
        specifiedSlices: ["a", "b", "c"],
      },
      {
        type: "experiment" as const,
        id: "dim2",
        specifiedSlices: ["d", "e", "f"],
      },
    ];

    expect(countDimensionLevels(specifiedSlices, 2)).toEqual(32);
    expect(countDimensionLevels(specifiedSlices, 100)).toEqual(1600);
    expect(countDimensionLevels(specifiedSlices, 1000)).toEqual(16000);
  });
});

describe("getDimensionsWithSpecifiedSlices", () => {
  const dimensions: ExperimentDimension[] = [
    { type: "experiment", id: "country" },
    { type: "experiment", id: "release_channel" },
    { type: "experiment", id: "browser" },
  ];

  const baseExposureQuery: ExposureQuery = {
    id: "exposure",
    name: "Exposure",
    userIdType: "user_id",
    query: "SELECT user_id, timestamp, experiment_id, variation_id",
    dimensions: ["country", "release_channel", "browser"],
  };

  // The traffic query and the precomputation pipeline both require dimensions
  // with actual slice *values*. Dimensions whose `specifiedSlices` is an empty
  // array are treated as "not configured" and must be filtered out here —
  // otherwise downstream SQL generation emits `IN ()`, which is a syntax
  // error on every standard SQL engine, and the precomputation path bypasses
  // its own `maxCells = 1000` cell-cardinality guard.
  it("excludes dimensions whose specifiedSlices is an empty array", () => {
    const result = getDimensionsWithSpecifiedSlices({
      dimensions,
      exposureQuery: {
        ...baseExposureQuery,
        dimensionMetadata: [
          { dimension: "country", specifiedSlices: ["US", "CA"] },
          { dimension: "release_channel", specifiedSlices: [] },
          { dimension: "browser", specifiedSlices: ["Chrome"] },
        ],
      },
    });

    expect(result).toEqual<ExperimentDimensionWithSpecifiedSlices[]>([
      { type: "experiment", id: "country", specifiedSlices: ["US", "CA"] },
      { type: "experiment", id: "browser", specifiedSlices: ["Chrome"] },
    ]);
  });

  it("returns an empty array when dimensionMetadata is missing", () => {
    expect(
      getDimensionsWithSpecifiedSlices({
        dimensions,
        exposureQuery: baseExposureQuery,
      }),
    ).toEqual([]);
  });

  it("excludes dimensions not present in the provided dimension list", () => {
    const result = getDimensionsWithSpecifiedSlices({
      dimensions: [{ type: "experiment", id: "country" }],
      exposureQuery: {
        ...baseExposureQuery,
        dimensionMetadata: [
          { dimension: "country", specifiedSlices: ["US"] },
          { dimension: "release_channel", specifiedSlices: ["stable"] },
        ],
      },
    });

    expect(result).toEqual<ExperimentDimensionWithSpecifiedSlices[]>([
      { type: "experiment", id: "country", specifiedSlices: ["US"] },
    ]);
  });
});

describe("assertResultsRunnerPostStratification", () => {
  const country: ExperimentDimensionWithSpecifiedSlices = {
    type: "experiment",
    id: "country",
    specifiedSlices: ["US"],
  };
  const planned = [{ id: "country", slices: ["US"] }];

  it("accepts the dimensions the metric queries run with", () => {
    expect(() =>
      assertResultsRunnerPostStratification(planned, [country]),
    ).not.toThrow();
    expect(() => assertResultsRunnerPostStratification([], [])).not.toThrow();
  });

  it("does not check a snapshot stored without planned dimensions", () => {
    expect(() =>
      assertResultsRunnerPostStratification(undefined, [country]),
    ).not.toThrow();
  });

  it.each([
    { name: "a dimension the queries lack", planned, queried: [] },
    {
      name: "a dimension that was not planned",
      planned: [],
      queried: [country],
    },
    {
      name: "other slices",
      planned: [{ id: "country", slices: ["CA"] }],
      queried: [country],
    },
  ])("refuses $name", ({ planned, queried }) => {
    expect(() =>
      assertResultsRunnerPostStratification(planned, queried),
    ).toThrow("post-stratification dimensions do not match");
  });
});

describe("planSnapshotDimensions", () => {
  const datasource = {
    id: "ds_1",
    settings: {
      queries: {
        exposure: [
          {
            id: "eq_1",
            name: "Exposure",
            userIdType: "user_id",
            query: "SELECT 1",
            dimensions: ["country", "browser", "device", "os", "plan"],
            dimensionMetadata: [
              { dimension: "country", specifiedSlices: ["US"] },
              { dimension: "browser", specifiedSlices: ["chrome"] },
              { dimension: "device", specifiedSlices: ["phone"] },
              { dimension: "os", specifiedSlices: ["ios"] },
            ],
          },
        ],
      },
    },
  } as unknown as DataSourceInterface;
  const sliced = [
    { id: "country", slices: ["US"] },
    { id: "browser", slices: ["chrome"] },
    { id: "device", slices: ["phone"] },
    { id: "os", slices: ["ios"] },
  ];
  const precomputed = sliced.map((d) => ({ ...d, id: "precomputed:" + d.id }));
  // The Incremental Pipeline's units table holds every column, unsliced
  const columns = ["country", "browser", "device", "os", "plan"].map((id) => ({
    id,
    slices: null,
  }));

  type Case = {
    runnerKind: SnapshotQueryRunnerKind;
    snapshotType?: SnapshotType;
    dimension?: string;
    disabledByOrg?: boolean;
    healthQueryOff?: true;
    experiment?: Partial<ExperimentInterface>;
    unitsTableDimensions?: string[];
    // `dimensions` when it is not just the requested dimension
    dimensions?: typeof precomputed;
    units: typeof sliced | typeof columns;
    health: typeof sliced | null;
    postStratification: typeof sliced;
  };
  const enabled = { disabledByOrg: false };
  const cluster = {
    experiment: { isClusterExperiment: true, clusterSubUnitIdentifier: "u" },
  };

  it.each<Case>([
    // The results runner writes either the snapshot's own dimensions or the
    // sliced columns to its units query.
    {
      runnerKind: "results",
      ...enabled,
      dimensions: precomputed,
      units: [],
      health: sliced,
      postStratification: sliced,
    },
    {
      runnerKind: "results",
      ...enabled,
      healthQueryOff: true,
      dimensions: precomputed,
      units: [],
      health: null,
      postStratification: sliced,
    },
    {
      runnerKind: "results",
      ...enabled,
      ...cluster,
      dimensions: precomputed.slice(0, 3),
      units: [],
      health: sliced.slice(0, 3),
      postStratification: [],
    },
    {
      runnerKind: "results",
      ...enabled,
      snapshotType: "exploratory",
      units: sliced,
      health: sliced,
      postStratification: [],
    },
    {
      runnerKind: "results",
      ...enabled,
      snapshotType: "exploratory",
      dimension: "exp:country",
      units: [],
      health: null,
      postStratification: [],
    },
    {
      runnerKind: "results",
      ...enabled,
      experiment: { type: "multi-armed-bandit" },
      units: sliced,
      health: sliced,
      postStratification: [],
    },
    {
      runnerKind: "results",
      units: sliced,
      health: sliced,
      postStratification: [],
    },
    {
      runnerKind: "results",
      healthQueryOff: true,
      units: sliced,
      health: null,
      postStratification: [],
    },
    {
      runnerKind: "results",
      disabledByOrg: true,
      units: sliced,
      health: sliced,
      postStratification: [],
    },
    // The Incremental Pipeline post-stratifies any Overall Results run, and
    // an unset organization setting counts as enabled.
    {
      runnerKind: "incremental-update",
      ...enabled,
      snapshotType: "exploratory",
      units: columns,
      health: sliced,
      postStratification: sliced,
    },
    {
      runnerKind: "incremental-update",
      units: columns,
      health: sliced,
      postStratification: sliced,
    },
    {
      runnerKind: "incremental-update",
      unitsTableDimensions: ["country", "plan"],
      units: [columns[0], columns[4]],
      health: [sliced[0]],
      postStratification: [sliced[0]],
    },
    {
      runnerKind: "incremental-full",
      unitsTableDimensions: ["country", "plan"],
      ...enabled,
      dimensions: precomputed,
      units: columns,
      health: sliced,
      postStratification: sliced,
    },
    {
      runnerKind: "incremental-full",
      ...enabled,
      ...cluster,
      dimensions: precomputed.slice(0, 3),
      units: columns,
      health: sliced,
      postStratification: [],
    },
    {
      runnerKind: "incremental-full",
      disabledByOrg: true,
      healthQueryOff: true,
      units: columns,
      health: null,
      postStratification: [],
    },
    {
      runnerKind: "incremental-exploratory",
      ...enabled,
      snapshotType: "exploratory",
      dimension: "exp:country",
      units: [],
      health: null,
      postStratification: [],
    },
  ])(
    "plans the dimension settings of a run: %o",
    async ({
      runnerKind,
      snapshotType = "standard",
      dimension = null,
      disabledByOrg,
      healthQueryOff,
      experiment,
      unitsTableDimensions = null,
      dimensions = dimension ? [{ id: dimension }] : [],
      units,
      health,
      postStratification,
    }) => {
      const planned = await planSnapshotDimensions({
        context: {
          org: {
            id: "org_1",
            settings: {
              disablePrecomputedDimensions: disabledByOrg,
              runHealthTrafficQuery: !healthQueryOff,
            },
          },
        } as unknown as ReqContext,
        experiment: {
          id: "exp_1",
          type: "standard",
          exposureQueryId: "eq_1",
          variations: [{ name: "Control" }, { name: "Treatment" }],
          phases: [{}],
          ...experiment,
        } as unknown as ExperimentInterface,
        datasource,
        runnerKind,
        snapshotType,
        dimension,
        unitsTableDimensions,
      });

      expect(planned).toMatchObject({
        dimensions,
        precomputedUnitDimensionIds: [],
        exposureDimensions: {
          unitsQuery: units,
          healthQuery: health,
          postStratification,
        },
      });
    },
  );
});
