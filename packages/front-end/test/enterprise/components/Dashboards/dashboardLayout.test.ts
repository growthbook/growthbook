import { getKpiTilesBlockHeight } from "@/enterprise/components/Dashboards/DashboardEditor/dashboardLayout";

const fullWidth = (h: number) => ({ w: 24, h });

describe("getKpiTilesBlockHeight", () => {
  it("fits one row of up to 4 tiles in the compact height", () => {
    expect(getKpiTilesBlockHeight(1, fullWidth(8))).toBe(4);
    expect(getKpiTilesBlockHeight(4, fullWidth(8))).toBe(4);
  });

  it("never grows a block of 4 or fewer tiles", () => {
    expect(getKpiTilesBlockHeight(3, fullWidth(3))).toBe(3);
  });

  it("keeps a narrower block's height, since its tiles may wrap", () => {
    expect(getKpiTilesBlockHeight(4, { w: 12, h: 8 })).toBe(8);
    expect(getKpiTilesBlockHeight(4, { w: 8, h: 3 })).toBe(4);
  });

  it("keeps a taller block's height when the tiles wrap", () => {
    expect(getKpiTilesBlockHeight(6, fullWidth(10))).toBe(10);
  });

  it("grows a block until each row of wrapped tiles fits", () => {
    expect(getKpiTilesBlockHeight(6, fullWidth(4))).toBe(6);
    expect(getKpiTilesBlockHeight(9, fullWidth(4))).toBe(8);
  });
});
