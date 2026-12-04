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
  it("reports flagged columns past the budget, skipping queries without values", () => {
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
    });
    expect(rows.find((r) => r.dimension === "exp:c")).toMatchObject({
      exposureQueryIds: ["q1", "q2"],
      identifierTypes: ["user_id", "anonymous_id"],
      overBudgetExposureQueryIds: ["q1"],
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
