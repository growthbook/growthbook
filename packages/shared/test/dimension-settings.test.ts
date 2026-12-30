import cloneDeep from "lodash/cloneDeep";
import omit from "lodash/omit";
import {
  ExperimentDimension,
  ExperimentDimensionWithSpecifiedSlices,
} from "shared/types/integrations";
import { DataSourceSettings, ExposureQuery } from "shared/types/datasource";
import {
  applyDerivedExposureDimensionSettings,
  applyDimensionConfigChanges,
  countDimensionLevels,
  deriveExposureDimensionSettings,
  derivePostStratificationDimensions,
  getDimensionsWithSpecifiedSlices,
  getEffectivePrecomputedSqlDimensionIds,
  getPostStratificationOrder,
  getUnreadableExposureDimensionKeys,
  omitUnconfirmedExposureDimensionSettings,
  syncExposureDimensionSettingsWithSavedValues,
  trimPrecomputedDimensionsToMaxCells,
  withUnreadableExposureDimensionSettings,
} from "../src/experiments/dimension-settings";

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

function makeQuery(
  id: string,
  // [column, number of saved values]
  columns: [string, number][],
  extra: Partial<ExposureQuery> = {},
): ExposureQuery {
  return {
    id,
    name: id,
    userIdType: "user_id",
    userIdTypes: ["user_id"],
    query: "SELECT 1",
    dimensions: columns.map(([column]) => column),
    dimensionMetadata: columns.map(([column, n]) => ({
      dimension: column,
      specifiedSlices: Array.from({ length: n }, (_, i) => `${column}${i}`),
    })),
    ...extra,
  };
}

describe("deriving dimension settings", () => {
  // In `tight`, `b` is past the budget: 2 * 21 * 21 = 882, then * 3 = 2,646
  const tight = makeQuery("tight", [
    ["a", 20],
    ["big", 20],
    ["b", 2],
    ["empty", 0],
  ]);
  const roomy = makeQuery("roomy", [["b", 2]]);

  it("lists a query's columns with values that fit the budget", () => {
    expect(derivePostStratificationDimensions(tight)).toEqual([
      "exp:a",
      "exp:big",
    ]);
  });

  it("keeps the order experiments use, so the first save doesn't change it", () => {
    const reordered = makeQuery("reordered", [["a", 2]], {
      dimensions: ["b", "a"],
      dimensionMetadata: [
        { dimension: "a", specifiedSlices: ["a0"] },
        { dimension: "b", specifiedSlices: ["b0"] },
      ],
    });
    expect(derivePostStratificationDimensions(reordered)).toEqual([
      "exp:a",
      "exp:b",
    ]);
    // A dimension being turned off keeps its place
    expect(
      derivePostStratificationDimensions(reordered, new Set(["exp:a"])),
    ).toEqual(["exp:a", "exp:b"]);
  });

  it("follows the saved list once settings are confirmed, skipping what can't be used", () => {
    const query = makeQuery(
      "q",
      [
        ["a", 2],
        ["b", 2],
        ["empty", 0],
      ],
      {
        postStratificationDimensions: [
          "exp:gone",
          "exp:b",
          "exp:empty",
          "exp:a",
        ],
      },
    );
    const order = (exposureDimensionSettingsConfirmed: boolean) =>
      getPostStratificationOrder(
        { exposureDimensionSettingsConfirmed },
        query,
      ).map((d) => d.id);
    expect(order(false)).toEqual(["a", "b"]);
    expect(order(true)).toEqual(["b", "a"]);
  });

  it("turns pre-compute on when a column fits in at least one query", () => {
    expect(deriveExposureDimensionSettings([tight])).toEqual([
      { dimension: "exp:a", precompute: true },
      { dimension: "exp:big", precompute: true },
      { dimension: "exp:b", precompute: false },
      { dimension: "exp:empty", precompute: false },
    ]);
    expect(
      deriveExposureDimensionSettings([tight, roomy]).find(
        (s) => s.dimension === "exp:b",
      ),
    ).toEqual({ dimension: "exp:b", precompute: true });
  });

  it("overwrites stored values until confirmed, then keeps them", () => {
    const stored = (): DataSourceSettings => ({
      exposureDimensionSettings: [{ dimension: "exp:b", precompute: false }],
      queries: {
        exposure: [{ ...roomy, postStratificationDimensions: [] }],
      },
    });

    const unconfirmed = stored();
    applyDerivedExposureDimensionSettings(unconfirmed);
    expect(unconfirmed.exposureDimensionSettings).toEqual([
      { dimension: "exp:b", precompute: true },
    ]);
    expect(
      unconfirmed.queries?.exposure?.[0].postStratificationDimensions,
    ).toEqual(["exp:b"]);

    // Saves compare against the stored copy, so a writer that rebuilds its
    // queries without these fields must derive the same settings.
    const rebuilt: DataSourceSettings = { queries: { exposure: [roomy] } };
    applyDerivedExposureDimensionSettings(rebuilt);
    expect(rebuilt).toEqual(unconfirmed);

    const confirmed = { ...stored(), exposureDimensionSettingsConfirmed: true };
    applyDerivedExposureDimensionSettings(confirmed);
    expect(confirmed).toEqual({
      ...stored(),
      exposureDimensionSettingsConfirmed: true,
    });
  });

  it("stores settings only once confirmed, and reads back the same", () => {
    const query = omit(roomy, "postStratificationDimensions");
    const read: DataSourceSettings = {
      queries: { exposure: [cloneDeep(query)] },
    };
    applyDerivedExposureDimensionSettings(read);

    const saved = omitUnconfirmedExposureDimensionSettings(read);
    expect(saved).toEqual({ queries: { exposure: [query] } });
    const readBack = cloneDeep(saved);
    applyDerivedExposureDimensionSettings(readBack);
    expect(readBack).toEqual(read);

    const confirmed = { ...read, exposureDimensionSettingsConfirmed: true };
    expect(omitUnconfirmedExposureDimensionSettings(confirmed)).toEqual(read);
  });
});

describe("syncExposureDimensionSettingsWithSavedValues", () => {
  it("post-stratifies first values without overriding an exposure dimension turned off", () => {
    const previous = makeQuery(
      "q",
      [
        ["kept", 2],
        ["fresh", 0],
        ["off", 0],
      ],
      { postStratificationDimensions: [] },
    );
    const updated = makeQuery(
      "q",
      [
        ["kept", 5],
        ["fresh", 3],
        ["off", 3],
        ["added", 1],
      ],
      { postStratificationDimensions: [] },
    );
    expect(
      syncExposureDimensionSettingsWithSavedValues({
        settings: {
          exposureDimensionSettings: [
            { dimension: "exp:kept", precompute: false },
            { dimension: "exp:fresh", precompute: true },
            { dimension: "exp:off", precompute: false },
          ],
        },
        previous,
        updated,
      }),
    ).toEqual({
      exposureDimensionSettings: [
        { dimension: "exp:kept", precompute: false },
        { dimension: "exp:fresh", precompute: true },
        { dimension: "exp:off", precompute: false },
        { dimension: "exp:added", precompute: true },
      ],
      postStratificationDimensions: ["exp:fresh", "exp:added"],
    });
  });

  it("keeps the stored post-stratification order and adds new values at the end", () => {
    const previous = makeQuery(
      "q",
      [
        ["a", 2],
        ["b", 2],
        ["c", 0],
      ],
      { postStratificationDimensions: ["exp:b", "exp:a"] },
    );
    const updated = makeQuery(
      "q",
      [
        ["a", 2],
        ["b", 2],
        ["c", 2],
      ],
      { postStratificationDimensions: ["exp:b", "exp:a"] },
    );
    expect(
      syncExposureDimensionSettingsWithSavedValues({
        settings: { exposureDimensionSettings: [] },
        previous,
        updated,
      }).postStratificationDimensions,
    ).toEqual(["exp:b", "exp:a", "exp:c"]);
  });
});

describe("queries without a dimensions list", () => {
  it("derive no settings instead of throwing", () => {
    const query = omit(makeQuery("q", []), "dimensions") as ExposureQuery;
    const settings: DataSourceSettings = { queries: { exposure: [query] } };
    applyDerivedExposureDimensionSettings(settings);
    expect(settings.exposureDimensionSettings).toEqual([]);
    expect(query.postStratificationDimensions).toEqual([]);
  });
});

describe("dimension settings for unreadable assignment queries", () => {
  const canRead = (projects: string[]) => projects.includes("prj_a");
  const queries = [
    { dimensions: ["country", "browser"], projects: ["prj_a"] },
    { dimensions: ["country", "secret"], projects: ["prj_b"] },
    // Falls back to the data source's projects
    { dimensions: ["other"] },
  ];

  it("finds columns only unreadable queries declare", () => {
    expect(
      getUnreadableExposureDimensionKeys(queries, ["prj_b"], canRead),
    ).toEqual(new Set(["exp:secret", "exp:other"]));
    expect(
      getUnreadableExposureDimensionKeys(queries, ["prj_a"], canRead),
    ).toEqual(new Set(["exp:secret"]));
  });

  const saved = [
    { dimension: "exp:secret", precompute: true },
    { dimension: "exp:country", precompute: false },
    { dimension: "exp:other", precompute: false },
    { dimension: "exp:browser", precompute: true },
  ];
  const hidden = new Set(["exp:secret", "exp:other"]);

  it("puts hidden settings back where they were", () => {
    const shown = saved.filter((s) => !hidden.has(s.dimension));
    expect(
      withUnreadableExposureDimensionSettings(saved, shown, hidden),
    ).toEqual(saved);
    // After the closest visible one that's still there
    expect(
      withUnreadableExposureDimensionSettings(
        saved,
        [{ dimension: "exp:browser", precompute: false }],
        hidden,
      ),
    ).toEqual([
      { dimension: "exp:secret", precompute: true },
      { dimension: "exp:other", precompute: false },
      { dimension: "exp:browser", precompute: false },
    ]);
  });

  it("ignores submitted settings for hidden columns", () => {
    expect(
      withUnreadableExposureDimensionSettings(
        saved,
        [
          { dimension: "exp:secret", precompute: false },
          { dimension: "exp:country", precompute: false },
          { dimension: "exp:browser", precompute: true },
        ],
        hidden,
      ),
    ).toEqual(saved);
  });

  it("returns what was sent when nothing is hidden", () => {
    const submitted = [{ dimension: "exp:country", precompute: true }];
    expect(
      withUnreadableExposureDimensionSettings(saved, submitted, new Set()),
    ).toBe(submitted);
  });
});

describe("applyDimensionConfigChanges", () => {
  const current: DataSourceSettings = {
    exposureDimensionSettings: [
      { dimension: "exp:on", precompute: true },
      { dimension: "exp:off", precompute: false },
    ],
    queries: {
      exposure: [
        makeQuery(
          "q1",
          [
            ["on", 2],
            ["off", 2],
          ],
          { postStratificationDimensions: ["exp:on"] },
        ),
        makeQuery(
          "q2",
          [
            ["on", 2],
            ["off", 0],
          ],
          { postStratificationDimensions: ["exp:on"] },
        ),
      ],
    },
  };

  it("moves post-stratification with the flag and confirms the settings", () => {
    const before = cloneDeep(current);
    const { settings, changes } = applyDimensionConfigChanges(current, [
      { dimension: "exp:on", precompute: false },
      { dimension: "exp:off", precompute: true },
    ]);

    expect(current).toEqual(before);
    expect(settings.exposureDimensionSettingsConfirmed).toBe(true);
    expect(settings.exposureDimensionSettings).toEqual([
      { dimension: "exp:on", precompute: false },
      { dimension: "exp:off", precompute: true },
    ]);
    expect(
      settings.queries?.exposure?.map((q) => q.postStratificationDimensions),
    ).toEqual([["exp:off"], []]);
    expect(changes).toEqual([
      {
        dimension: "exp:on",
        precompute: false,
        postStratificationExposureQueryIds: ["q1", "q2"],
      },
      {
        dimension: "exp:off",
        precompute: true,
        postStratificationExposureQueryIds: ["q1"],
      },
    ]);
  });

  it("stores derived flags that are off only once settings are confirmed", () => {
    const changeOn = [{ dimension: "exp:on", precompute: false }];
    expect(
      applyDimensionConfigChanges(current, changeOn).settings
        .exposureDimensionSettings,
    ).toEqual([{ dimension: "exp:on", precompute: false }]);
    expect(
      applyDimensionConfigChanges(
        { ...current, exposureDimensionSettingsConfirmed: true },
        changeOn,
      ).settings.exposureDimensionSettings,
    ).toEqual([
      { dimension: "exp:on", precompute: false },
      { dimension: "exp:off", precompute: false },
    ]);
  });

  it("stores an explicit off flag for an exposure dimension with no stored setting", () => {
    const { settings, changes } = applyDimensionConfigChanges(
      { ...current, exposureDimensionSettings: [] },
      [{ dimension: "exp:off", precompute: false }],
    );
    expect(settings.exposureDimensionSettings).toEqual([
      { dimension: "exp:off", precompute: false },
    ]);
    expect(changes).toEqual([
      {
        dimension: "exp:off",
        precompute: false,
        postStratificationExposureQueryIds: [],
      },
    ]);
  });

  it("drops unchanged flags and rejects unknown dimensions", () => {
    expect(
      applyDimensionConfigChanges(current, [
        { dimension: "exp:on", precompute: true },
      ]).changes,
    ).toEqual([]);
    expect(() =>
      applyDimensionConfigChanges(current, [
        { dimension: "exp:missing", precompute: true },
      ]),
    ).toThrow("Unknown dimension: exp:missing");
  });
});

describe("getEffectivePrecomputedSqlDimensionIds", () => {
  const datasource = {
    id: "ds_1",
    settings: {
      queries: {
        exposure: [
          {
            id: "exposure",
            userIdType: "user_id",
            userIdTypes: ["user_id", "anonymous_id"],
          },
          { id: "anonymous_id", userIdType: "anonymous_id" },
        ] as ExposureQuery[],
      },
    },
  };
  const dimension = (
    id: string,
    overrides: Partial<{
      datasource: string;
      userIdType: string;
      precompute: boolean;
      projects: string[];
    }> = {},
  ) => ({
    id,
    datasource: "ds_1",
    userIdType: "user_id",
    precompute: true,
    projects: [] as string[],
    ...overrides,
  });
  const dimensions = [
    dimension("dim_flagged"),
    dimension("dim_off", { precompute: false }),
    dimension("dim_other_ds", { datasource: "ds_2" }),
    dimension("dim_anon", { userIdType: "anonymous_id" }),
    dimension("dim_prj_a", { projects: ["prj_a"] }),
    dimension("dim_prj_b", { projects: ["prj_b"] }),
  ];
  const ids = (
    experiment: Record<string, unknown>,
    orgSettings: { disablePrecomputedDimensions?: boolean } = {
      disablePrecomputedDimensions: false,
    },
  ) =>
    getEffectivePrecomputedSqlDimensionIds(
      { exposureQueryId: "exposure", project: "prj_a", ...experiment },
      datasource,
      dimensions,
      orgSettings,
    );

  it("uses none of the Data Source's while the org has pre-compute off", () => {
    expect(ids({}, { disablePrecomputedDimensions: true })).toEqual([]);
    expect(
      ids(
        {
          overridePrecomputedUnitDimensions: true,
          precomputedUnitDimensionIds: ["dim_x"],
        },
        { disablePrecomputedDimensions: true },
      ),
    ).toEqual(["dim_x"]);
  });

  it("uses the Data Source's of the experiment's identifier type and Project", () => {
    expect(ids({})).toEqual(["dim_flagged", "dim_prj_a"]);
    expect(ids({ exposureQueryIdentifierType: "anonymous_id" })).toEqual([
      "dim_anon",
    ]);
  });

  it("gives an experiment without a Project none scoped to Projects", () => {
    expect(ids({ project: "" })).toEqual(["dim_flagged"]);
  });

  it("reads a legacy experiment's empty assignment query as the default", () => {
    expect(ids({ exposureQueryId: "" })).toEqual(["dim_anon"]);
  });

  it("gives a Bandit none, as the planner never pre-computes one", () => {
    expect(ids({ type: "multi-armed-bandit" })).toEqual([]);
  });

  it("follows the override over whether the experiment lists dimensions", () => {
    expect(
      ids({
        precomputedUnitDimensionIds: ["dim_x", "dim_x"],
        overridePrecomputedUnitDimensions: true,
      }),
    ).toEqual(["dim_x"]);
    expect(ids({ overridePrecomputedUnitDimensions: true })).toEqual([]);
    expect(
      ids({
        precomputedUnitDimensionIds: ["dim_x"],
        overridePrecomputedUnitDimensions: false,
      }),
    ).toEqual(["dim_flagged", "dim_prj_a"]);
  });
});
