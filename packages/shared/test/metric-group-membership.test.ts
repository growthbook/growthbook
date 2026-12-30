import { canAddMetricToGroup } from "../src/metricGroupMembership";

const group = {
  datasource: "warehouse",
  archived: false,
  projects: ["billing", "growth"],
};
const metric = {
  datasource: "warehouse",
  archived: false,
  projects: ["growth", "billing", "reporting"],
};

describe("Adding a metric from the metric list to a Metric Group", () => {
  it("accepts a metric visible in all of the group's projects", () => {
    expect(canAddMetricToGroup(metric, group)).toBe(true);
  });

  it("accepts an organization-wide metric", () => {
    expect(canAddMetricToGroup({ datasource: "warehouse" }, group)).toBe(true);
  });

  it("does not accept a metric available in only some of the group's projects", () => {
    expect(
      canAddMetricToGroup({ ...metric, projects: ["growth"] }, group),
    ).toBe(false);
  });

  it("does not put a project-scoped metric in an organization-wide group", () => {
    expect(canAddMetricToGroup(metric, { ...group, projects: [] })).toBe(false);
  });

  it("does not mix metrics and groups across data sources", () => {
    expect(canAddMetricToGroup(metric, { ...group, datasource: "other" })).toBe(
      false,
    );
  });

  it("excludes archived metrics and archived groups", () => {
    expect(canAddMetricToGroup({ ...metric, archived: true }, group)).toBe(
      false,
    );
    expect(canAddMetricToGroup(metric, { ...group, archived: true })).toBe(
      false,
    );
  });
});
