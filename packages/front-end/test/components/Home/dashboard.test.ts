import {
  filterDashboards,
  moveActive,
  resolveHomeDashboard,
} from "@/components/Home/dashboard";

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

describe("filterDashboards", () => {
  const owners: Record<string, string> = {
    u_ana: "Ana Lima",
    u_raj: "Raj Patel",
  };
  const ownerName = (id: string) => owners[id] ?? "";
  const funnel = dashboard("dash_funnel", {
    title: "checkout funnel",
    userId: "u_raj",
  });
  const kpis = dashboard("dash_kpis", {
    title: "Weekly KPIs",
    userId: "u_ana",
  });
  const activation = dashboard("dash_activation", {
    title: "Activation",
    userId: "u_ana",
  });
  const project = { id: "prj_a", defaultDashboardId: "dash_kpis" };

  const projects = [
    { id: "prj_a", name: "Growth", defaultDashboardId: "dash_kpis" },
    { id: "prj_b", name: "Billing", defaultDashboardId: "dash_funnel" },
  ];
  const list = (
    overrides: Partial<Parameters<typeof filterDashboards>[0]> = {},
  ) =>
    filterDashboards({
      dashboards: [kpis, funnel, activation],
      project,
      projects,
      selectedId: null,
      query: "",
      ownerName,
      ...overrides,
    }).map((o) => [o.dashboard.id, o.defaultLabel]);

  it("puts the Project default first, labeled, then the rest A-Z", () => {
    expect(list()).toEqual([
      ["dash_kpis", "Project default"],
      ["dash_activation", null],
      ["dash_funnel", null],
    ]);
  });

  it("puts the selected dashboard above the Project default", () => {
    expect(list({ selectedId: "dash_funnel" })).toEqual([
      ["dash_funnel", null],
      ["dash_kpis", "Project default"],
      ["dash_activation", null],
    ]);
  });

  it("matches the owner's name as well as the title", () => {
    expect(list({ query: " raj " })).toEqual([["dash_funnel", null]]);
  });

  it("labels each Project's default by name for All Projects", () => {
    expect(list({ project: null, selectedId: "dash_activation" })).toEqual([
      ["dash_activation", null],
      ["dash_funnel", "Billing default"],
      ["dash_kpis", "Growth default"],
    ]);
  });
});

describe("moveActive", () => {
  it("wraps past the last option to the first, and back", () => {
    expect(moveActive(2, 3, 1)).toBe(0);
    expect(moveActive(0, 3, -1)).toBe(2);
    expect(moveActive(1, 3, 1)).toBe(2);
  });

  it("starts from the first or last option when none is active", () => {
    expect(moveActive(-1, 3, 1)).toBe(0);
    expect(moveActive(-1, 3, -1)).toBe(2);
  });

  it("has no active option when the list is empty", () => {
    expect(moveActive(-1, 0, 1)).toBe(-1);
    expect(moveActive(0, 0, -1)).toBe(-1);
  });
});
