import type { ReqContext } from "back-end/types/request";
import type { ConversationBuffer } from "back-end/src/enterprise/services/conversation-buffer";
import {
  dashboardBuilderAgentConfig,
  editsOutsideAssistant,
  needsEditMode,
} from "back-end/src/enterprise/services/dashboard-builder-agent";
import { isReadOnlyAgentCall } from "back-end/src/agent/general-agent";

const tools = (dashboardId?: string, mode?: string) =>
  Object.keys(
    dashboardBuilderAgentConfig.buildTools(
      {} as ReqContext,
      {} as ConversationBuffer,
      dashboardBuilderAgentConfig.parseParams({ dashboardId, mode }),
    ),
  );

describe("dashboard builder agent", () => {
  it("gives a dashboard's chat the skill, API and plan tools", () => {
    expect(tools("d")).toEqual(
      expect.arrayContaining(["loadSkill", "callApi", "planDashboard"]),
    );
    expect(tools("d")).not.toContain("buildDashboard");
  });

  it("leaves planDashboard, which sets the title, out of ask mode", () => {
    expect(tools("d", "ask")).toContain("callApi");
    expect(tools("d", "ask")).not.toContain("planDashboard");
  });

  it("keeps planning read-only: no dashboard means only the build tool", () => {
    expect(tools()).toEqual(
      expect.arrayContaining(["callApi", "buildDashboard"]),
    );
    expect(tools()).not.toContain("planDashboard");
  });
});

describe("editsOutsideAssistant", () => {
  const change = (
    type: "block-added" | "block-edited" | "block-removed" | "settings",
    blockId: string | undefined,
    extra: { byAI?: boolean; moved?: boolean } = {},
  ) => ({ type, blockId, userId: "u", date: new Date(), ...extra });

  it("lists people's edits after the assistant's last change, once per block, without moves", () => {
    expect(
      editsOutsideAssistant([
        change("block-edited", "a"),
        change("block-added", "b", { byAI: true }),
        change("block-edited", "b"),
        change("block-edited", "b"),
        change("block-edited", "c", { moved: true }),
        change("block-removed", "d"),
        change("settings", undefined),
      ]).map((c) => `${c.type}:${c.blockId ?? ""}`),
    ).toEqual(["block-edited:b", "block-removed:d", "settings:"]);
  });

  it("lists every edit when the assistant has not changed the draft", () => {
    expect(editsOutsideAssistant([change("block-edited", "a")])).toHaveLength(
      1,
    );
    expect(
      editsOutsideAssistant([change("block-edited", "a", { byAI: true })]),
    ).toEqual([]);
  });
});

describe("isReadOnlyAgentCall", () => {
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", path: string) =>
    isReadOnlyAgentCall({ method, path });

  it("allows reads and query runs", () => {
    expect(call("GET", "/api/v2/dashboards/dash_1/draft")).toBe(true);
    expect(call("POST", "/api/v1/product-analytics/metric-exploration")).toBe(
      true,
    );
  });

  it("refuses draft edits, publishing and other writes", () => {
    expect(call("POST", "/api/v2/dashboards/dash_1/draft/blocks")).toBe(false);
    expect(call("PUT", "/api/v2/dashboards/dash_1/draft")).toBe(false);
    expect(call("DELETE", "/api/v2/dashboards/dash_1/draft/blocks/b")).toBe(
      false,
    );
    expect(call("POST", "/api/v2/dashboards/dash_1/draft/publish")).toBe(false);
    expect(call("POST", "/api/v2/dashboards")).toBe(false);
  });
});

describe("needsEditMode", () => {
  const call = (
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ) => needsEditMode({ method, path, body });

  it("lets a viewer read and change the date range, filters or comparison", () => {
    expect(call("GET", "/api/v2/dashboards/dash_1/draft")).toBe(false);
    expect(
      call("PUT", "/api/v2/dashboards/dash_1/draft", {
        globalControls: { dateRange: "last30Days" },
      }),
    ).toBe(false);
    expect(
      call("PUT", "/v2/dashboards/dash_1/draft", {
        comparison: { enabled: false },
      }),
    ).toBe(false);
  });

  it("holds block changes, renames and publishing for edit mode", () => {
    expect(call("POST", "/api/v2/dashboards/dash_1/draft/blocks", {})).toBe(
      true,
    );
    expect(
      call("PUT", "/api/v2/dashboards/dash_1/draft", {
        globalControls: {},
        title: "New name",
      }),
    ).toBe(true);
    expect(call("PUT", "/api/v2/dashboards/dash_1/draft", { blocks: [] })).toBe(
      true,
    );
    expect(call("DELETE", "/api/v2/dashboards/dash_1/draft/blocks/b")).toBe(
      true,
    );
    expect(call("POST", "/api/v2/dashboards/dash_1/draft/publish")).toBe(true);
  });
});
