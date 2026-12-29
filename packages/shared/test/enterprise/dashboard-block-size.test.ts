import type { ExplorationConfig } from "../../src/validators/product-analytics";
import {
  DEFAULT_BLOCK_SIZE_BY_TYPE,
  getBlockSizeBoundsForBlock,
} from "../../src/enterprise/validators/dashboard-block";

describe("getBlockSizeBoundsForBlock", () => {
  it("gives Big Numbers a compact height but keeps the block type's width", () => {
    expect(
      getBlockSizeBoundsForBlock({
        type: "metric-exploration",
        config: { chartType: "bigNumber" },
      }),
    ).toEqual({ w: 24, h: 4, minW: 8, minH: 3 });
  });

  it("keeps the block type's defaults for other chart types", () => {
    const defaults = DEFAULT_BLOCK_SIZE_BY_TYPE["metric-exploration"];
    expect(
      getBlockSizeBoundsForBlock({
        type: "metric-exploration",
        config: { chartType: "bar" },
      }),
    ).toEqual(defaults);
    expect(getBlockSizeBoundsForBlock({ type: "metric-exploration" })).toEqual(
      defaults,
    );
  });
});

describe("getBlockSizeBoundsForBlock for Big Numbers tiles", () => {
  const withValues = (count: number) =>
    ({
      chartType: "bigNumber",
      dataset: {
        type: "metric",
        values: Array.from({ length: count }, () => ({})),
      },
    }) as unknown as ExplorationConfig;

  it("fits up to 4 tiles, one row, in the compact height", () => {
    expect(
      getBlockSizeBoundsForBlock({
        type: "metric-exploration",
        config: withValues(4),
      }),
    ).toMatchObject({ h: 4, minH: 3 });
  });

  it("makes a new block tall enough for every row of wrapped tiles", () => {
    expect(
      getBlockSizeBoundsForBlock({
        type: "metric-exploration",
        config: withValues(5),
      }),
    ).toMatchObject({ h: 6, minH: 3 });
    expect(
      getBlockSizeBoundsForBlock({
        type: "metric-exploration",
        config: withValues(9),
      }),
    ).toMatchObject({ h: 8, minH: 3 });
  });
});

describe("getBlockSizeBoundsForBlock", () => {
  it("reads the chart type from the block's config", () => {
    expect(
      getBlockSizeBoundsForBlock({
        type: "sql-exploration",
        config: { chartType: "bigNumber" },
      }),
    ).toMatchObject({ h: 4, minH: 3 });
    expect(getBlockSizeBoundsForBlock({ type: "markdown" })).toEqual(
      DEFAULT_BLOCK_SIZE_BY_TYPE.markdown,
    );
  });
});
