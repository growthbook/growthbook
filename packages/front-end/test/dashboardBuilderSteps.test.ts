import { describe, expect, it } from "vitest";
import type { AIChatMessage } from "shared/ai-chat";
import {
  addingBlockTitle,
  builderChanges,
  builderSteps,
  isBuilderWrite,
  pendingBuildCall,
} from "@/enterprise/components/Dashboards/dashboardBuilderSteps";
import {
  AssistantToolCall,
  toolCallsFromMessages,
} from "@/enterprise/components/AIChat/assistantSteps";

const DRAFT = "/api/v2/dashboards/dash_1/draft";
const api = (
  id: string,
  method: string,
  path: string,
  body?: unknown,
  status: AssistantToolCall["status"] = "done",
): AssistantToolCall => ({
  id,
  toolName: "callApi",
  status,
  args: { method, path, body },
});
const plan: AssistantToolCall = {
  id: "p",
  toolName: "planDashboard",
  status: "done",
  args: {
    title: "T",
    blocks: [
      { title: "A", kind: "line chart" },
      { title: "B", kind: "table" },
      { title: "C", kind: "funnel" },
    ],
  },
};
const add = (title: string, status: AssistantToolCall["status"] = "done") =>
  api(title, "POST", `${DRAFT}/blocks`, { title }, status);

describe("builderSteps", () => {
  it("names API calls, then lists planned blocks not started", () => {
    const steps = builderSteps([
      {
        id: "s",
        toolName: "loadSkill",
        status: "done",
        args: { name: "analytics" },
      },
      api("f", "GET", "/api/v1/fact-tables?limit=5"),
      plan,
      api("g", "PUT", DRAFT, { globalControls: {} }),
      add("A"),
      add("B", "running"),
    ]);
    expect(steps.map((s) => [s.label, s.detail, s.state])).toEqual([
      ["load_skill", "analytics", "done"],
      ["read_schema", "", "done"],
      ["plan", "3 blocks", "done"],
      ["add_filters", "Date range", "done"],
      ["add_block", "line chart · A", "done"],
      ["add_block", "table · B", "running"],
      ["add_block", "funnel · C", "pending"],
    ]);
  });

  it("reads a body sent as a JSON string", () => {
    const call = api("x", "POST", `${DRAFT}/blocks`, '{"title":"Z"}');
    expect(addingBlockTitle(call)).toBe("Z");
  });

  it("has no pending steps without a plan", () => {
    expect(builderSteps([add("A")])).toHaveLength(1);
  });
});

describe("isBuilderWrite", () => {
  it("is true for draft writes and false for reads and queries", () => {
    expect(isBuilderWrite(add("A"))).toBe(true);
    expect(isBuilderWrite(api("d", "DELETE", `${DRAFT}/blocks/b1`))).toBe(true);
    expect(isBuilderWrite(api("r", "GET", DRAFT))).toBe(false);
    expect(
      isBuilderWrite(
        api("q", "POST", "/api/v1/product-analytics/metric-exploration"),
      ),
    ).toBe(false);
  });
});

describe("builderChanges", () => {
  it("counts only successful writes and collapses many adds", () => {
    expect(builderChanges([add("A"), add("B", "error")])).toEqual([
      { kind: "added", text: "Added A" },
    ]);
    expect(builderChanges(["A", "B", "C", "D"].map((t) => add(t)))).toEqual([
      { kind: "added", text: "Added 4 blocks" },
    ]);
    expect(
      builderChanges([
        api("d", "DELETE", `${DRAFT}/blocks/b1`),
        api("n", "PUT", DRAFT, { title: "New" }),
      ]),
    ).toEqual([
      { kind: "removed", text: "Removed 1 block" },
      { kind: "renamed", text: "Renamed to New" },
    ]);
  });
});

describe("toolCallsFromMessages", () => {
  it("pairs calls with results and marks failed HTTP calls", () => {
    const calls = toolCallsFromMessages([
      {
        role: "assistant",
        id: "1",
        ts: 0,
        content: [
          { type: "tool-call", toolCallId: "a", toolName: "callApi", args: {} },
          { type: "tool-call", toolCallId: "b", toolName: "callApi", args: {} },
        ],
      },
      {
        role: "tool",
        id: "2",
        ts: 0,
        content: [
          {
            type: "tool-result",
            toolCallId: "a",
            toolName: "callApi",
            result: '{"status":200,"body":{}}',
          },
          {
            type: "tool-result",
            toolCallId: "b",
            toolName: "callApi",
            result: '{"status":400,"body":{"message":"x"}}',
          },
        ],
      },
    ]);
    expect(calls.map((c) => c.status)).toEqual(["done", "error"]);
  });

  it("marks a change the user declined as not done", () => {
    const calls = toolCallsFromMessages([
      {
        role: "assistant",
        id: "1",
        ts: 0,
        content: [
          { type: "tool-call", toolCallId: "a", toolName: "callApi", args: {} },
        ],
      },
      {
        role: "tool",
        id: "2",
        ts: 0,
        content: [
          {
            type: "tool-result",
            toolCallId: "a",
            toolName: "callApi",
            result: '{"status":"rejected","message":"x"}',
          },
        ],
      },
    ]);
    expect(calls.map((c) => c.status)).toEqual(["error"]);
  });
});

describe("pendingBuildCall", () => {
  const ask = (id: string): AIChatMessage => ({
    role: "user",
    id,
    ts: 0,
    content: [{ type: "text", text: "Build it" }],
  });
  const build = (id: string): AIChatMessage[] => [
    {
      role: "assistant",
      id: `${id}-call`,
      ts: 0,
      content: [
        {
          type: "tool-call",
          toolCallId: id,
          toolName: "buildDashboard",
          args: { title: "T" },
        },
      ],
    },
    {
      role: "tool",
      id: `${id}-result`,
      ts: 0,
      content: [
        {
          type: "tool-result",
          toolCallId: id,
          toolName: "buildDashboard",
          result: '{"status":"ok"}',
        },
      ],
    },
  ];
  const sent = { sentIn: "c1", conversationId: "c1", loading: false };

  it("builds from the reply to the message sent here", () => {
    expect(pendingBuildCall([ask("u"), ...build("b")], sent)?.id).toBe("b");
  });

  it("does not build while the reply is still streaming", () => {
    const msgs = [ask("u"), ...build("b")];
    expect(pendingBuildCall(msgs, { ...sent, loading: true })).toBeUndefined();
  });

  it("does not build in a chat reopened from history, or after Stop", () => {
    const msgs = [ask("u"), ...build("b")];
    expect(pendingBuildCall(msgs, { ...sent, sentIn: "c0" })).toBeUndefined();
    expect(pendingBuildCall(msgs, { ...sent, sentIn: null })).toBeUndefined();
  });

  it("does not build from an earlier turn", () => {
    const msgs = [ask("u1"), ...build("b"), ask("u2")];
    expect(pendingBuildCall(msgs, sent)).toBeUndefined();
  });
});
