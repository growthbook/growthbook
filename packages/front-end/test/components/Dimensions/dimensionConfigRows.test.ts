import omit from "lodash/omit";
import { DataSourceSettings, ExposureQuery } from "shared/types/datasource";
import { getDimensionConfigRows } from "@/components/Dimensions/DimensionConfig/dimensionConfigRows";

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
      postStratificationExposureQueryIds: ["q1", "q2"],
    });
    expect(rows.find((r) => r.dimension === "dim_1")).toMatchObject({
      source: "sql",
      identifierTypes: ["user_id"],
      precompute: true,
    });
  });

  it("returns no rows for queries without a dimensions list", () => {
    const query = omit(makeQuery("q", []), "dimensions") as ExposureQuery;
    expect(
      getDimensionConfigRows({
        settings: { queries: { exposure: [query] } },
        dimensions: [],
      }),
    ).toEqual([]);
  });
});
