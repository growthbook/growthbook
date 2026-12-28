import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Permissions } from "shared/permissions";
import { HoldoutInterfaceStringDates } from "shared/validators";
import useCanChangeHoldoutServing from "@/hooks/useCanChangeHoldoutServing";

const mocks = vi.hoisted(() => ({ permissions: null as unknown }));
vi.mock("@/hooks/usePermissionsUtils", () => ({
  default: () => mocks.permissions,
}));
vi.mock("@/services/features", () => ({
  useEnvironments: () => [{ id: "staging" }, { id: "production" }],
}));

const canChange = ({
  runsIn,
  status,
  ...fields
}: {
  runsIn: string[];
  status: "draft" | "running" | "stopped";
} & Partial<HoldoutInterfaceStringDates>) => {
  mocks.permissions = new Permissions({
    global: {
      permissions: { createAnalyses: true, runExperiments: true },
      limitAccessByEnvironment: true,
      environments: runsIn,
    },
    projects: {},
  });
  const holdout = {
    projects: [],
    environmentSettings: { production: { enabled: true } },
    ...fields,
  } as unknown as HoldoutInterfaceStringDates;
  return renderHook(() => useCanChangeHoldoutServing({ status }, holdout))
    .result.current;
};

describe("useCanChangeHoldoutServing", () => {
  const scheduled = {
    nextScheduledStatusUpdate: {
      type: "start" as const,
      date: "2100-01-01T00:00:00Z",
    },
  };

  it("needs run permission once the Holdout is running or scheduled", () => {
    const runsIn = ["staging"];
    expect(canChange({ runsIn, status: "running" })).toBe(false);
    expect(canChange({ runsIn, status: "draft", ...scheduled })).toBe(false);
    expect(canChange({ runsIn, status: "draft" })).toBe(true);
    expect(canChange({ runsIn: ["production"], status: "running" })).toBe(true);
  });

  it("ignores environments the organization no longer has", () => {
    expect(
      canChange({
        runsIn: ["staging"],
        status: "running",
        environmentSettings: { deleted: { enabled: true } },
      }),
    ).toBe(true);
  });
});
