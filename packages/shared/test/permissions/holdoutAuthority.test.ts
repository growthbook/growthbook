import { canChangeHoldoutServing } from "../../src/permissions/holdoutAuthority";
import { Permissions } from "../../src/permissions/permissionsClass";

const runsIn = (environments: string[]) => ({
  permissions: { createAnalyses: true, runExperiments: true },
  limitAccessByEnvironment: true,
  environments,
});
const noAccess = {
  permissions: {},
  limitAccessByEnvironment: false,
  environments: [],
};

describe("canChangeHoldoutServing", () => {
  const holdout = {
    projects: ["prj_a"],
    environmentSettings: { staging: { enabled: true } },
  };
  const orgEnvironmentIds = ["staging", "production"];
  const scheduled = {
    ...holdout,
    nextScheduledStatusUpdate: { type: "start", date: "2100-01-01T00:00:00Z" },
  };
  const permissions = new Permissions({
    global: noAccess,
    projects: {
      prj_a: runsIn(["staging"]),
      prj_b: runsIn(["staging"]),
      prj_c: runsIn(["production"]),
    },
  });
  const canChange = (
    change: Partial<Parameters<typeof canChangeHoldoutServing>[1]>,
  ) =>
    canChangeHoldoutServing(permissions, {
      holdout,
      orgEnvironmentIds,
      isRunning: true,
      ...change,
    });
  const inProduction = {
    ...holdout,
    environmentSettings: { production: { enabled: true } },
  };

  it("needs run permission where a running or scheduled Holdout serves", () => {
    expect(canChange({})).toBe(true);
    expect(canChange({ holdout: inProduction })).toBe(false);
    expect(
      canChange({
        holdout: { ...scheduled, ...inProduction },
        isRunning: false,
      }),
    ).toBe(false);
    expect(canChange({ holdout: inProduction, isRunning: false })).toBe(true);
  });

  it("covers the environments and Projects a change adds", () => {
    expect(canChange({ updatedEnvironments: ["production"] })).toBe(false);
    expect(canChange({ updatedProjects: ["prj_b"] })).toBe(true);
    expect(canChange({ updatedProjects: ["prj_c"] })).toBe(false);
    expect(canChange({ updatedProjects: [] })).toBe(false);
  });

  it("ignores environments the organization no longer has", () => {
    expect(
      canChange({ holdout: inProduction, orgEnvironmentIds: ["staging"] }),
    ).toBe(true);
  });
});
