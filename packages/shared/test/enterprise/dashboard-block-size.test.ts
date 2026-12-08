import {
  DEFAULT_BLOCK_SIZE_BY_TYPE,
  getBlockSizeBounds,
  getBlockSizeBoundsForBlock,
} from "../../src/enterprise/validators/dashboard-block";

const tiles = { bigNumberStyle: "tiles" } as const;

describe("getBlockSizeBounds", () => {
  it("gives Big Numbers tiles a compact height but keeps the block type's width", () => {
    expect(
      getBlockSizeBounds("metric-exploration", {
        chartType: "bigNumber",
        chartSettings: tiles,
      }),
    ).toEqual({ w: 24, h: 4, minW: 8, minH: 3 });
  });

  it("keeps the block type's defaults for Cards and other chart types", () => {
    const defaults = DEFAULT_BLOCK_SIZE_BY_TYPE["metric-exploration"];
    expect(
      getBlockSizeBounds("metric-exploration", { chartType: "bigNumber" }),
    ).toEqual(defaults);
    expect(
      getBlockSizeBounds("metric-exploration", {
        chartType: "bigNumber",
        chartSettings: { bigNumberStyle: "cards" },
      }),
    ).toEqual(defaults);
    expect(
      getBlockSizeBounds("metric-exploration", {
        chartType: "bar",
        chartSettings: tiles,
      }),
    ).toEqual(defaults);
    expect(getBlockSizeBounds("metric-exploration")).toEqual(defaults);
  });
});

describe("getBlockSizeBoundsForBlock", () => {
  it("reads the chart type and style from the block's config", () => {
    expect(
      getBlockSizeBoundsForBlock({
        type: "sql-exploration",
        config: { chartType: "bigNumber", chartSettings: tiles },
      }),
    ).toMatchObject({ h: 4, minH: 3 });
    expect(getBlockSizeBoundsForBlock({ type: "markdown" })).toEqual(
      DEFAULT_BLOCK_SIZE_BY_TYPE.markdown,
    );
  });
});
