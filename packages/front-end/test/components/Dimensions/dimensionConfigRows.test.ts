import { DataSourceSettings, ExposureQuery } from "shared/types/datasource";
import {
  getDimensionConfigRows,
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
      source: "exposureQuery",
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
      source: "sql",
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
