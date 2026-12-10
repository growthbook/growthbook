import { normalizeLayouts } from "back-end/src/enterprise/services/dashboardBlocks";

describe("normalizeLayouts", () => {
  it("gives a new Big Numbers tiles block the compact default height", () => {
    const [block] = normalizeLayouts([
      {
        type: "metric-exploration",
        config: {
          chartType: "bigNumber",
          chartSettings: { bigNumberStyle: "tiles" },
        },
      },
    ] as unknown as Parameters<typeof normalizeLayouts>[0]);
    expect(block.layout).toEqual({ x: 0, y: 0, w: 24, h: 4 });
  });
});
