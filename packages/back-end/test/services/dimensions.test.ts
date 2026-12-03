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
            dimensions: ["country", "browser", "device", "os"],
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

  type Case = {
    runnerKind: SnapshotQueryRunnerKind;
    snapshotType?: SnapshotType;
    dimension?: string;
    disabledByOrg?: boolean;
    experiment?: Partial<ExperimentInterface>;
    postStratifies: boolean;
    // `dimensions` when it is not just the requested dimension
    dimensions?: typeof precomputed;
  };
  const enabled = { disabledByOrg: false };

  it.each<Case>([
    {
      runnerKind: "results",
      ...enabled,
      postStratifies: true,
      dimensions: precomputed,
    },
    {
      runnerKind: "results",
      ...enabled,
      snapshotType: "exploratory",
      postStratifies: false,
    },
    {
      runnerKind: "results",
      ...enabled,
      snapshotType: "exploratory",
      dimension: "exp:country",
      postStratifies: false,
    },
    {
      runnerKind: "results",
      ...enabled,
      experiment: { type: "multi-armed-bandit" },
      postStratifies: false,
    },
    { runnerKind: "results", postStratifies: false },
    { runnerKind: "results", disabledByOrg: true, postStratifies: false },
    {
      runnerKind: "results",
      ...enabled,
      experiment: {
        isClusterExperiment: true,
        clusterSubUnitIdentifier: "user_id",
      },
      postStratifies: true,
      dimensions: precomputed.slice(0, 3),
    },
    // The Incremental Pipeline differs: any Overall Results run, and an unset
    // organization setting counts as enabled. Neither adds to `dimensions`.
    {
      runnerKind: "incremental-update",
      ...enabled,
      snapshotType: "exploratory",
      postStratifies: true,
    },
    { runnerKind: "incremental-update", postStratifies: true },
    {
      runnerKind: "incremental-full",
      ...enabled,
      postStratifies: true,
      dimensions: precomputed,
    },
    {
      runnerKind: "incremental-full",
      disabledByOrg: true,
      postStratifies: false,
    },
    {
      runnerKind: "incremental-exploratory",
      ...enabled,
      snapshotType: "exploratory",
      dimension: "exp:country",
      postStratifies: false,
    },
  ])(
    "plans the dimension settings of a run: %o",
    async ({
      runnerKind,
      snapshotType = "standard",
      dimension = null,
      disabledByOrg,
      experiment,
      postStratifies,
      dimensions = dimension ? [{ id: dimension }] : [],
    }) => {
      const planned = await planSnapshotDimensions({
        context: {
          org: {
            id: "org_1",
            settings: { disablePrecomputedDimensions: disabledByOrg },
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
        unitsTableDimensions: null,
      });

      expect(planned.dimensions).toEqual(dimensions);
      expect(planned.postStratificationDimensions).toEqual(
        postStratifies ? sliced : [],
      );
      // The health query is not limited by any of this
      expect(planned.healthQueryDimensions).toEqual(sliced);
    },
  );
});
