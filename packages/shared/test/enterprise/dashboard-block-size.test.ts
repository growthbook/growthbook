import {
  DEFAULT_BLOCK_SIZE_BY_TYPE,
  getBlockSizeBounds,
  getBlockSizeBoundsForBlock,
} from "../../src/enterprise/validators/dashboard-block";

describe("getBlockSizeBounds", () => {
  it("gives Big Numbers tiles a compact height but keeps the block type's width", () => {
    expect(getBlockSizeBounds("metric-exploration", "kpiTiles")).toEqual({
      w: 24,
      h: 4,
      minW: 8,
      minH: 3,
    });
  });

  it("keeps the block type's defaults for other chart types", () => {
    expect(getBlockSizeBounds("metric-exploration", "bigNumber")).toEqual(
      DEFAULT_BLOCK_SIZE_BY_TYPE["metric-exploration"],
    );
    expect(getBlockSizeBounds("metric-exploration")).toEqual(
      DEFAULT_BLOCK_SIZE_BY_TYPE["metric-exploration"],
    );
  });
});

describe("getBlockSizeBoundsForBlock", () => {
  it("reads the chart type from the block's config", () => {
    expect(
      getBlockSizeBoundsForBlock({
        type: "sql-exploration",
        config: { chartType: "kpiTiles" },
      }),
    ).toMatchObject({ h: 4, minH: 3 });
    expect(getBlockSizeBoundsForBlock({ type: "markdown" })).toEqual(
      DEFAULT_BLOCK_SIZE_BY_TYPE.markdown,
    );
  });
});
