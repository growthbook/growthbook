import { DataSourceSettings, ExposureQuery } from "shared/types/datasource";
import {
  addsSeparateQueries,
  getDimensionConfigRows,
  getListAfterValuesSave,
  getPostStratificationBudget,
  getPrecomputeCoverage,
} from "@/components/Dimensions/DimensionConfig/dimensionConfigRows";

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

describe("getListAfterValuesSave", () => {
  it("adds a dimension that fits once another has fewer values, until settings are saved", () => {
    const previous = makeQuery("q1", [
      ["country", 20],
      ["browser", 24],
    ]);
    const updated = makeQuery("q1", [
      ["country", 3],
      ["browser", 24],
    ]);
    const after = (editedList: string[] | null) =>
      getListAfterValuesSave({ settings: {}, previous, updated, editedList });

    expect(after(null)).toEqual(["exp:country", "exp:browser"]);
    expect(after(["exp:country"])).toEqual(["exp:country"]);
  });

  it("keeps a listed dimension's place when it gets its first values", () => {
    const list = {
      postStratificationDimensions: ["exp:a", "exp:b", "exp:c"],
    };
    const [previous, updated] = [0, 10].map((n) =>
      makeQuery(
        "q1",
        [
          ["a", 10],
          ["b", n],
          ["c", 10],
        ],
        list,
      ),
    );
    expect(
      getListAfterValuesSave({
        settings: { exposureDimensionSettingsConfirmed: true },
        previous,
        updated,
        editedList: null,
      }),
    ).toEqual(["exp:a", "exp:b", "exp:c"]);
  });

  it("adds first values to the end of an edited list, unless pre-compute was turned off", () => {
    const [previous, updated] = [0, 1].map((n) =>
      makeQuery("q1", [
        ["new", n],
        ["off", n],
        ["listed", 1],
      ]),
    );
    const after = (confirmed: boolean) =>
      getListAfterValuesSave({
        settings: {
          exposureDimensionSettingsConfirmed: confirmed,
          exposureDimensionSettings: [
            { dimension: "exp:listed", precompute: true },
            { dimension: "exp:off", precompute: false },
          ],
        },
        previous,
        updated,
        editedList: ["exp:listed"],
      });

    expect(after(true)).toEqual(["exp:listed", "exp:new"]);
    expect(after(false)).toEqual(["exp:listed", "exp:new", "exp:off"]);
  });
});

describe("getDimensionConfigRows", () => {
  it("reports flagged post-stratified columns that fall off the end of the list", () => {
    const settings: DataSourceSettings = {
      exposureDimensionSettingsConfirmed: true,
      exposureDimensionSettings: [
        { dimension: "exp:a", precompute: true },
        { dimension: "exp:big", precompute: true },
        { dimension: "exp:c", precompute: true },
        { dimension: "exp:unlisted", precompute: true },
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
              ["unlisted", 20],
              ["off", 20],
            ],
            {
              // 21 * 21 * 2 cells fit; a third column doesn't
              postStratificationDimensions: [
                "exp:c",
                "exp:a",
                "exp:big",
                "exp:off",
              ],
            },
          ),
          makeQuery("q2", [["c", 0]], {
            userIdTypes: ["anonymous_id"],
            postStratificationDimensions: ["exp:c"],
          }),
        ],
      },
    };
    const rows = getDimensionConfigRows({
      settings,
      dimensions: [
        { id: "dim_1", name: "Plan", userIdType: "user_id", precompute: true },
      ],
    });
    const overBudget = (dimension: string) =>
      rows.find((r) => r.dimension === dimension)?.overBudgetExposureQueryIds;

    expect(overBudget("exp:big")).toEqual(["q1"]);
    expect(overBudget("exp:a")).toEqual([]);
    expect(overBudget("exp:c")).toEqual([]);
    expect(overBudget("exp:unlisted")).toEqual([]);
    expect(overBudget("exp:off")).toEqual([]);
    expect(rows.find((r) => r.dimension === "exp:c")).toMatchObject({
      type: "exposure",
      exposureQueryIds: ["q1", "q2"],
      identifierTypes: ["user_id", "anonymous_id"],
      // q2 lists it without values, so experiments there skip it
      postStratifiedExposureQueryIds: ["q1"],
    });
    expect(
      rows.find((r) => r.dimension === "exp:big")
        ?.postStratifiedExposureQueryIds,
    ).toEqual([]);
    expect(rows.find((r) => r.dimension === "dim_1")).toMatchObject({
      type: "sql",
      identifierTypes: ["user_id"],
      precompute: true,
    });
  });
});

describe("getPrecomputeCoverage", () => {
  // q2 can't fit country after browser: 41 * 31 * 2 cells
  const queries = () => [
    makeQuery("q1", [["country", 30]], {
      postStratificationDimensions: ["exp:country"],
    }),
    makeQuery(
      "q2",
      [
        ["browser", 40],
        ["country", 30],
        ["os", 0],
      ],
      { postStratificationDimensions: ["exp:browser"] },
    ),
  ];
  const coverage = (
    settings: DataSourceSettings,
    hasIncrementalRefresh: boolean,
    dimension: string,
  ) => {
    const row = getDimensionConfigRows({ settings, dimensions: [] }).find(
      (r) => r.dimension === dimension,
    );
    if (!row) throw new Error(`No row for ${dimension}`);
    return getPrecomputeCoverage({ row, settings, hasIncrementalRefresh });
  };

  it("counts only the queries that post-stratify a column until settings are confirmed", () => {
    const settings: DataSourceSettings = {
      exposureDimensionSettings: [
        { dimension: "exp:browser", precompute: true },
        { dimension: "exp:country", precompute: true },
        { dimension: "exp:os", precompute: false },
      ],
      queries: { exposure: queries() },
    };
    expect(coverage(settings, true, "exp:country")).toEqual({
      precomputed: ["q1"],
      withoutValues: [],
      overBudget: ["q2"],
      notPostStratified: [],
    });
  });

  it("counts every query once confirmed settings are on incremental refresh", () => {
    const settings: DataSourceSettings = {
      exposureDimensionSettingsConfirmed: true,
      exposureDimensionSettings: [
        { dimension: "exp:country", precompute: true },
        { dimension: "exp:os", precompute: true },
      ],
      queries: { exposure: queries() },
    };
    expect(coverage(settings, true, "exp:country").precomputed).toEqual([
      "q1",
      "q2",
    ]);
    expect(coverage(settings, false, "exp:country")).toEqual({
      precomputed: ["q1"],
      withoutValues: [],
      overBudget: [],
      notPostStratified: ["q2"],
    });
    expect(coverage(settings, false, "exp:os").withoutValues).toEqual(["q2"]);
  });
});

describe("addsSeparateQueries", () => {
  it("counts a query added for a dimension that already runs separately elsewhere", () => {
    const makeSettings = (q2List: string[]): DataSourceSettings => ({
      exposureDimensionSettingsConfirmed: true,
      exposureDimensionSettings: [{ dimension: "exp:a", precompute: true }],
      queries: {
        exposure: [
          makeQuery("q1", [["a", 2]]),
          makeQuery("q2", [["a", 2]], {
            postStratificationDimensions: q2List,
          }),
        ],
      },
    });
    const listed = makeSettings(["exp:a"]);
    const unlisted = makeSettings([]);

    expect(addsSeparateQueries(listed, unlisted)).toBe(true);
    expect(addsSeparateQueries(unlisted, listed)).toBe(false);
  });
});

describe("getPostStratificationBudget", () => {
  const query = makeQuery("q", [
    ["a", 19],
    ["empty", 0],
    ["b", 19],
    ["c", 1],
  ]);
  const list = ["exp:a", "exp:empty", "exp:b", "exp:c"];

  it("counts cells in list order and marks the rows past the budget", () => {
    expect(getPostStratificationBudget(query, list, 2)).toEqual({
      rows: [
        {
          dimension: "exp:a",
          column: "a",
          values: 19,
          cumulativeCells: 40,
          fits: true,
        },
        {
          dimension: "exp:b",
          column: "b",
          values: 19,
          cumulativeCells: 800,
          fits: true,
        },
        {
          dimension: "exp:c",
          column: "c",
          values: 1,
          cumulativeCells: 1600,
          fits: false,
        },
      ],
      cells: 1600,
    });
  });

  it("fits fewer dimensions with more variations", () => {
    expect(
      getPostStratificationBudget(query, list, 3).rows.map((r) => r.fits),
    ).toEqual([true, false, false]);
  });
});
