import cloneDeep from "lodash/cloneDeep";
import omit from "lodash/omit";
import {
  ExperimentDimension,
  ExperimentDimensionWithSpecifiedSlices,
} from "shared/types/integrations";
import { DataSourceSettings, ExposureQuery } from "shared/types/datasource";
import {
  applyDerivedDimensionSettings,
  applyDimensionConfigChanges,
  countDimensionLevels,
  deriveDimensionSettings,
  derivePostStratificationDimensions,
  getDimensionConfigRows,
  getDimensionsWithSpecifiedSlices,
  getExposureQueryDimensions,
  getExposureQueryEligibleDimensions,
  omitUnconfirmedDimensionSettings,
  syncDimensionSettingsWithSavedValues,
  trimPrecomputedDimensionsToMaxCells,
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

function ids(dimensions: { id: string }[]): string[] {
  return dimensions.map((d) => d.id);
}

describe("getExposureQueryEligibleDimensions", () => {
  // Today's selection, written out from the primitives so a change to the
  // function under test can't move the expectation with it.
  function selectFromSavedValues(
    exposureQuery: ExposureQuery,
    unitsTableDimensions: string[] | null,
    nVariations: number,
  ) {
    const all = getExposureQueryDimensions({ exposureQuery });
    const eligibleDimensions = unitsTableDimensions
      ? all.filter((d) => unitsTableDimensions.includes(d.id))
      : all;
    const eligibleDimensionsWithSlices = getDimensionsWithSpecifiedSlices({
      dimensions: eligibleDimensions,
      exposureQuery,
    });
    return {
      eligibleDimensions,
      eligibleDimensionsWithSlices,
      eligibleDimensionsWithSlicesUnderMaxCells:
        trimPrecomputedDimensionsToMaxCells(
          eligibleDimensionsWithSlices,
          nVariations,
        ),
    };
  }

  // Deterministic, so a failure reproduces
  function makeRandom(seed: number) {
    let state = seed;
    return (max: number) => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state % max;
    };
  }

  it("ignores derived and stored settings until they are confirmed", () => {
    const random = makeRandom(7);
    const columnNames = ["a", "b", "c", "d", "e", "f"];
    for (let i = 0; i < 300; i++) {
      // Columns are shared between queries with different value counts
      const queries = Array.from({ length: 1 + random(3) }, (_, q) =>
        makeQuery(
          `q${q}`,
          columnNames
            .filter(() => random(3) > 0)
            .map((column): [string, number] => [column, random(21)]),
        ),
      );
      const settings: DataSourceSettings = { queries: { exposure: queries } };
      // Half the time leave stored values that disagree with saved values
      if (random(2) === 0) {
        applyDerivedDimensionSettings(settings);
      } else {
        settings.dimensionSettings = columnNames.map((column) => ({
          dimension: `exp:${column}`,
          precompute: random(2) === 0,
        }));
        queries.forEach((q) => {
          q.postStratificationDimensions = [...q.dimensions]
            .reverse()
            .filter(() => random(2) === 0)
            .map((column) => `exp:${column}`);
        });
      }

      queries.forEach((exposureQuery) => {
        // An incremental units table can be missing any of the columns
        const unitsTableDimensions =
          random(2) === 0
            ? null
            : exposureQuery.dimensions.filter(() => random(3) > 0);
        const nVariations = 2 + random(4);
        expect(
          getExposureQueryEligibleDimensions({
            exposureQuery,
            datasourceSettings: settings,
            unitsTableDimensions,
            nVariations,
          }),
        ).toEqual(
          selectFromSavedValues(
            exposureQuery,
            unitsTableDimensions,
            nVariations,
          ),
        );
      });
    }
  });

  it("reads the explicit settings once confirmed", () => {
    // 2 * 10 * 10 = 200 cells for two of these, 2,000 for three
    const exposureQuery = makeQuery(
      "q",
      [
        ["a", 9],
        ["b", 9],
        ["c", 9],
        ["off", 9],
        ["empty", 0],
      ],
      // A repeated key must not take budget twice
      {
        postStratificationDimensions: [
          "exp:c",
          "exp:c",
          "exp:missing",
          "exp:off",
        ],
      },
    );
    const result = getExposureQueryEligibleDimensions({
      exposureQuery,
      datasourceSettings: {
        dimensionSettingsConfirmed: true,
        dimensionSettings: [
          { dimension: "exp:a", precompute: true },
          { dimension: "exp:b", precompute: true },
          { dimension: "exp:c", precompute: true },
          { dimension: "exp:off", precompute: false },
          { dimension: "exp:empty", precompute: true },
        ],
      },
      unitsTableDimensions: null,
      nVariations: 2,
    });

    // Listed dimensions first, then other flagged ones, cut at the budget
    expect(ids(result.eligibleDimensionsWithSlicesUnderMaxCells)).toEqual([
      "c",
      "a",
    ]);
    // The traffic query still gets every column with saved values
    expect(ids(result.eligibleDimensionsWithSlices)).toEqual([
      "a",
      "b",
      "c",
      "off",
    ]);
  });

  it("pre-computes nothing for a confirmed data source with no flags", () => {
    const result = getExposureQueryEligibleDimensions({
      exposureQuery: makeQuery("q", [["a", 2]]),
      datasourceSettings: {
        dimensionSettingsConfirmed: true,
        dimensionSettings: [],
      },
      unitsTableDimensions: null,
      nVariations: 2,
    });
    expect(result.eligibleDimensionsWithSlicesUnderMaxCells).toEqual([]);
  });
});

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

  it("turns pre-compute on when a column fits in at least one query", () => {
    expect(deriveDimensionSettings([tight])).toEqual([
      { dimension: "exp:a", precompute: true },
      { dimension: "exp:big", precompute: true },
      { dimension: "exp:b", precompute: false },
      { dimension: "exp:empty", precompute: false },
    ]);
    expect(
      deriveDimensionSettings([tight, roomy]).find(
        (s) => s.dimension === "exp:b",
      ),
    ).toEqual({ dimension: "exp:b", precompute: true });
  });

  it("overwrites stored values until confirmed, then keeps them", () => {
    const stored = (): DataSourceSettings => ({
      dimensionSettings: [{ dimension: "exp:b", precompute: false }],
      queries: {
        exposure: [{ ...roomy, postStratificationDimensions: [] }],
      },
    });

    const unconfirmed = stored();
    applyDerivedDimensionSettings(unconfirmed);
    expect(unconfirmed.dimensionSettings).toEqual([
      { dimension: "exp:b", precompute: true },
    ]);
    expect(
      unconfirmed.queries?.exposure?.[0].postStratificationDimensions,
    ).toEqual(["exp:b"]);

    // Saves compare against the stored copy, so a writer that rebuilds its
    // queries without these fields must derive the same settings.
    const rebuilt: DataSourceSettings = { queries: { exposure: [roomy] } };
    applyDerivedDimensionSettings(rebuilt);
    expect(rebuilt).toEqual(unconfirmed);

    const confirmed = { ...stored(), dimensionSettingsConfirmed: true };
    applyDerivedDimensionSettings(confirmed);
    expect(confirmed).toEqual({
      ...stored(),
      dimensionSettingsConfirmed: true,
    });
  });

  it("stores settings only once confirmed, and reads back the same", () => {
    const query = omit(roomy, "postStratificationDimensions");
    const read: DataSourceSettings = {
      queries: { exposure: [cloneDeep(query)] },
    };
    applyDerivedDimensionSettings(read);

    const saved = omitUnconfirmedDimensionSettings(read);
    expect(saved).toEqual({ queries: { exposure: [query] } });
    const readBack = cloneDeep(saved);
    applyDerivedDimensionSettings(readBack);
    expect(readBack).toEqual(read);

    const confirmed = { ...read, dimensionSettingsConfirmed: true };
    expect(omitUnconfirmedDimensionSettings(confirmed)).toBe(confirmed);
  });
});

describe("syncDimensionSettingsWithSavedValues", () => {
  it("turns on only columns that get their first values", () => {
    const previous = makeQuery(
      "q",
      [
        ["kept", 2],
        ["fresh", 0],
      ],
      { postStratificationDimensions: [] },
    );
    const updated = makeQuery(
      "q",
      [
        ["kept", 5],
        ["fresh", 3],
        ["added", 1],
      ],
      { postStratificationDimensions: [] },
    );
    expect(
      syncDimensionSettingsWithSavedValues({
        settings: {
          dimensionSettings: [
            { dimension: "exp:kept", precompute: false },
            { dimension: "exp:fresh", precompute: false },
          ],
        },
        previous,
        updated,
      }),
    ).toEqual({
      dimensionSettings: [
        { dimension: "exp:kept", precompute: false },
        { dimension: "exp:fresh", precompute: true },
        { dimension: "exp:added", precompute: true },
      ],
      postStratificationDimensions: ["exp:fresh", "exp:added"],
    });
  });
});

describe("queries without a dimensions list", () => {
  it("derive no settings instead of throwing", () => {
    const query = omit(makeQuery("q", []), "dimensions") as ExposureQuery;
    const settings: DataSourceSettings = { queries: { exposure: [query] } };
    applyDerivedDimensionSettings(settings);
    expect(settings.dimensionSettings).toEqual([]);
    expect(query.postStratificationDimensions).toEqual([]);
    expect(getDimensionConfigRows({ settings, dimensions: [] })).toEqual([]);
  });
});

describe("getDimensionConfigRows", () => {
  it("reports flagged columns past the budget or outside post-stratification, skipping queries without values", () => {
    const settings: DataSourceSettings = {
      dimensionSettingsConfirmed: true,
      dimensionSettings: [
        { dimension: "exp:a", precompute: true },
        { dimension: "exp:big", precompute: true },
        { dimension: "exp:c", precompute: true },
        { dimension: "exp:off", precompute: false },
      ],
      queries: {
        exposure: [
          makeQuery(
            "q1",
            [
              ["a", 20],
              ["big", 20],
              ["c", 20],
              ["off", 0],
            ],
            { postStratificationDimensions: ["exp:a"] },
          ),
          makeQuery("q2", [["c", 0]], { userIdTypes: ["anonymous_id"] }),
        ],
      },
    };
    const rows = getDimensionConfigRows({
      settings,
      dimensions: [
        { id: "dim_1", name: "Plan", userIdType: "user_id", precompute: true },
      ],
    });

    expect(rows.find((r) => r.dimension === "exp:a")).toMatchObject({
      source: "exposureQuery",
      precompute: true,
      postStratificationExposureQueryIds: ["q1"],
      overBudgetExposureQueryIds: [],
      exploratoryExposureQueryIds: [],
    });
    expect(rows.find((r) => r.dimension === "exp:c")).toMatchObject({
      exposureQueryIds: ["q1", "q2"],
      identifierTypes: ["user_id", "anonymous_id"],
      overBudgetExposureQueryIds: ["q1"],
      exploratoryExposureQueryIds: ["q1"],
    });
    expect(
      rows.find((r) => r.dimension === "exp:off")?.overBudgetExposureQueryIds,
    ).toEqual([]);
    expect(rows.find((r) => r.dimension === "dim_1")).toMatchObject({
      source: "sql",
      identifierTypes: ["user_id"],
      precompute: true,
    });
  });
});

describe("applyDimensionConfigChanges", () => {
  const current: DataSourceSettings = {
    dimensionSettings: [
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
      { dimension: "exp:off", precompute: true },
    ]);

    expect(current).toEqual(before);
    expect(settings.dimensionSettingsConfirmed).toBe(true);
    expect(settings.dimensionSettings).toEqual([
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
