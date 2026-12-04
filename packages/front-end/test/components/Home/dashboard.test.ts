import { resolveHomeDashboard } from "@/components/Home/dashboard";

type Fixture = Parameters<typeof resolveHomeDashboard>[0]["dashboards"][number];

function dashboard(id: string, overrides: Partial<Fixture> = {}): Fixture {
  return {
    id,
    title: id,
    userId: "u_owner",
    experimentId: "",
    shareLevel: "published",
    isDraft: false,
    projects: [],
    ...overrides,
  };
}

const revenue = dashboard("dash_revenue");
const growth = dashboard("dash_growth");
const privateOne = dashboard("dash_private", { shareLevel: "private" });

describe("resolveHomeDashboard", () => {
  it("shows the Dashboard Pick when it is still in the list", () => {
    expect(
      resolveHomeDashboard({
        dashboards: [revenue, growth],
        project: { id: "prj_a", defaultDashboardId: "dash_revenue" },
        pickId: "dash_growth",
      }),
    ).toBe(growth);
  });

  it("falls back to the Project default when the pick was deleted", () => {
    expect(
      resolveHomeDashboard({
        dashboards: [revenue, growth],
        project: { id: "prj_a", defaultDashboardId: "dash_revenue" },
        pickId: "dash_deleted",
      }),
    ).toBe(revenue);
  });

  it("shows nothing when the Project default is no longer eligible", () => {
    expect(
      resolveHomeDashboard({
        dashboards: [revenue, privateOne],
        project: { id: "prj_a", defaultDashboardId: "dash_private" },
        pickId: null,
      }),
    ).toBeNull();
  });

  it("shows nothing for All Projects without a pick", () => {
    expect(
      resolveHomeDashboard({
        dashboards: [revenue, growth],
        project: null,
        pickId: null,
      }),
    ).toBeNull();
  });

  it("shows the pick for All Projects", () => {
    expect(
      resolveHomeDashboard({
        dashboards: [revenue, growth],
        project: null,
        pickId: "dash_revenue",
      }),
    ).toBe(revenue);
  });

  it("shows nothing when the Project has no default", () => {
    expect(
      resolveHomeDashboard({
        dashboards: [revenue],
        project: { id: "prj_a", defaultDashboardId: undefined },
        pickId: null,
      }),
    ).toBeNull();
  });
});
