import type { ExplorationConfig } from "shared/validators";
import {
  getBigNumberTilesBlockHeight,
  getBigNumberTilesHeightAfterEdit,
} from "@/enterprise/components/Dashboards/DashboardEditor/dashboardLayout";

const fullWidth = (h: number) => ({ w: 24, h });

describe("getBigNumberTilesBlockHeight", () => {
  it("fits one row of up to 4 tiles in the compact height", () => {
    expect(getBigNumberTilesBlockHeight(1, fullWidth(8))).toBe(4);
    expect(getBigNumberTilesBlockHeight(4, fullWidth(8))).toBe(4);
  });

  it("never grows a block of 4 or fewer tiles", () => {
    expect(getBigNumberTilesBlockHeight(3, fullWidth(3))).toBe(3);
  });

  it("keeps a narrower block's height, since its tiles may wrap", () => {
    expect(getBigNumberTilesBlockHeight(4, { w: 12, h: 8 })).toBe(8);
    expect(getBigNumberTilesBlockHeight(4, { w: 8, h: 3 })).toBe(4);
  });

  it("keeps a taller block's height when the tiles wrap", () => {
    expect(getBigNumberTilesBlockHeight(6, fullWidth(10))).toBe(10);
  });

  it("grows a block until each row of wrapped tiles fits", () => {
    expect(getBigNumberTilesBlockHeight(6, fullWidth(4))).toBe(6);
    expect(getBigNumberTilesBlockHeight(9, fullWidth(4))).toBe(8);
  });
});

describe("getBigNumberTilesHeightAfterEdit", () => {
  const config = (
    chartType: ExplorationConfig["chartType"],
    valueCount: number,
    bigNumberStyle?: "cards" | "tiles",
  ) =>
    ({
      chartType,
      ...(bigNumberStyle ? { chartSettings: { bigNumberStyle } } : {}),
      dataset: {
        type: "metric",
        values: Array.from({ length: valueCount }, () => ({})),
      },
    }) as unknown as ExplorationConfig;

  it("sizes a Big Numbers block that switches from Cards to Tiles", () => {
    expect(
      getBigNumberTilesHeightAfterEdit(
        config("bigNumber", 3),
        config("bigNumber", 3, "tiles"),
        fullWidth(8),
      ),
    ).toBe(4);
  });

  it("grows a Big Numbers tiles block when a metric adds a row of tiles", () => {
    expect(
      getBigNumberTilesHeightAfterEdit(
        config("bigNumber", 4, "tiles"),
        config("bigNumber", 5, "tiles"),
        fullWidth(4),
      ),
    ).toBe(6);
  });

  it("keeps a taller tiles block's height when a metric is added or removed", () => {
    expect(
      getBigNumberTilesHeightAfterEdit(
        config("bigNumber", 2, "tiles"),
        config("bigNumber", 3, "tiles"),
        fullWidth(10),
      ),
    ).toBe(10);
    expect(
      getBigNumberTilesHeightAfterEdit(
        config("bigNumber", 3, "tiles"),
        config("bigNumber", 2, "tiles"),
        fullWidth(10),
      ),
    ).toBe(10);
  });

  it("leaves the height alone when the tile count doesn't change", () => {
    expect(
      getBigNumberTilesHeightAfterEdit(
        config("bigNumber", 5, "tiles"),
        config("bigNumber", 5, "tiles"),
        fullWidth(10),
      ),
    ).toBeNull();
  });

  it("leaves Big Numbers cards alone", () => {
    expect(
      getBigNumberTilesHeightAfterEdit(
        config("bigNumber", 3, "cards"),
        config("bigNumber", 5, "cards"),
        fullWidth(8),
      ),
    ).toBeNull();
  });

  it("ignores a Tiles style on other chart types", () => {
    expect(
      getBigNumberTilesHeightAfterEdit(
        config("bar", 3),
        config("bar", 5, "tiles"),
        fullWidth(8),
      ),
    ).toBeNull();
  });
});
