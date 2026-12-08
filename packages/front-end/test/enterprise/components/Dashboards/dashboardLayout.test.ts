import { getKpiTilesBlockHeight } from "@/enterprise/components/Dashboards/DashboardEditor/dashboardLayout";

describe("getKpiTilesBlockHeight", () => {
  it("fits one row of up to 4 tiles in the compact height", () => {
    expect(getKpiTilesBlockHeight(1, 8)).toBe(4);
    expect(getKpiTilesBlockHeight(4, 8)).toBe(4);
  });

  it("never grows a block of 4 or fewer tiles", () => {
    expect(getKpiTilesBlockHeight(3, 3)).toBe(3);
  });

  it("keeps a taller block's height when the tiles wrap", () => {
    expect(getKpiTilesBlockHeight(6, 10)).toBe(10);
  });

  it("grows a block until each row of wrapped tiles fits", () => {
    expect(getKpiTilesBlockHeight(6, 4)).toBe(6);
    expect(getKpiTilesBlockHeight(9, 4)).toBe(8);
  });
});
