import {
  dashboardDetail,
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
  const project = {
    id: "prj_a",
    name: "Growth",
    defaultDashboardId: "dash_kpis",
  };

  const projects = [
    project,
    { id: "prj_b", name: "Billing", defaultDashboardId: "dash_funnel" },
  ];
  const groups = (
    overrides: Partial<Parameters<typeof filterDashboards>[0]> = {},
  ) => {
    const { defaults, all } = filterDashboards({
      dashboards: [kpis, funnel, activation],
      project,
      projects,
      selectedId: null,
      query: "",
      ownerName,
      ...overrides,
    });
    return {
      defaults: defaults.map((o) => [o.dashboard.id, o.label, o.projectName]),
      all: all.map((d) => d.id),
    };
  };

  it("lists only the Project's default under Defaults, and the rest A-Z", () => {
    expect(groups()).toEqual({
      defaults: [["dash_kpis", "Project default", "Growth"]],
      all: ["dash_activation", "dash_funnel"],
    });
  });

  it("lists the selected dashboard first in All dashboards", () => {
    expect(groups({ selectedId: "dash_funnel" }).all).toEqual([
      "dash_funnel",
      "dash_activation",
    ]);
  });

  it("keeps a selected Project default in Defaults only", () => {
    expect(groups({ selectedId: "dash_kpis" })).toEqual({
      defaults: [["dash_kpis", "Project default", "Growth"]],
      all: ["dash_activation", "dash_funnel"],
    });
  });

  it("lists each Project's default by name for All Projects", () => {
    expect(groups({ project: null, selectedId: "dash_activation" })).toEqual({
      defaults: [
        ["dash_kpis", "Growth default", "Growth"],
        ["dash_funnel", "Billing default", "Billing"],
      ],
      all: ["dash_activation"],
    });
  });

  it("filters both groups by title or owner", () => {
    expect(groups({ query: " raj " })).toEqual({
      defaults: [],
      all: ["dash_funnel"],
    });
    expect(groups({ project: null, query: "ana" })).toEqual({
      defaults: [["dash_kpis", "Growth default", "Growth"]],
      all: ["dash_activation"],
    });
  });
});

describe("dashboardDetail", () => {
  it("says who sees a Project default and who owns it", () => {
    expect(
      dashboardDetail({
        shareLevel: "published",
        owner: "Ana Lima",
        defaultFor: "Growth",
        projectName: "Growth",
      }),
    ).toBe("Everyone in Growth · Ana Lima");
  });

  it("names the owner and first Project for other dashboards", () => {
    expect(
      dashboardDetail({
        shareLevel: "published",
        owner: "Ana Lima",
        defaultFor: null,
        projectName: "Billing",
      }),
    ).toBe("Ana Lima · Billing");
    expect(
      dashboardDetail({
        shareLevel: "published",
        owner: "Ana Lima",
        defaultFor: null,
        projectName: null,
      }),
    ).toBe("Ana Lima");
  });

  it("says a private dashboard is only visible to you", () => {
    expect(
      dashboardDetail({
        shareLevel: "private",
        owner: "Ana Lima",
        defaultFor: null,
        projectName: "Billing",
      }),
    ).toBe("Only you see this · Billing");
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
