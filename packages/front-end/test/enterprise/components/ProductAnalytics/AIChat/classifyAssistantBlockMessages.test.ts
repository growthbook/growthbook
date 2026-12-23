import { describe, expect, it } from "vitest";
import type { AIChatMessage } from "shared/ai-chat";
import { classifyAssistantBlockMessages } from "@/enterprise/components/ProductAnalytics/AIChat/classifyAssistantBlockMessages";

const text = (id: string, t: string): AIChatMessage => ({
  role: "assistant",
  id,
  ts: 0,
  content: [{ type: "text", text: t }],
});
const call = (id: string): AIChatMessage => ({
  role: "assistant",
  id,
  ts: 0,
  content: [],
});
const tool = (id: string): AIChatMessage => ({
  role: "tool",
  id,
  ts: 0,
  content: [],
});
const ids = (msgs: AIChatMessage[]) => msgs.map((m) => m.id);
const noCharts = () => false;

describe("classifyAssistantBlockMessages", () => {
  it("shows the trailing text as the answer and collapses the work before it", () => {
    const { preWork, finalContent } = classifyAssistantBlockMessages(
      [
        text("a", "Checking"),
        tool("t1"),
        call("b"),
        tool("t2"),
        text("c", "Done"),
      ],
      noCharts,
    );
    expect(ids(preWork)).toEqual(["a", "t1", "b", "t2"]);
    expect(ids(finalContent)).toEqual(["c"]);
  });

  it("keeps narration in the steps when the turn stops before answering", () => {
    const { preWork, finalContent } = classifyAssistantBlockMessages(
      [
        call("a"),
        tool("t1"),
        text("b", "Not covered here"),
        tool("t2"),
        call("c"),
        tool("t3"),
      ],
      noCharts,
    );
    expect(ids(preWork)).toEqual(["a", "t1", "b", "t2", "c", "t3"]);
    expect(finalContent).toEqual([]);
  });

  it("shows chart results as final content", () => {
    const { preWork, finalContent } = classifyAssistantBlockMessages(
      [call("a"), tool("chart"), text("b", "Here it is")],
      (m) => m.id === "chart",
    );
    expect(ids(preWork)).toEqual(["a"]);
    expect(ids(finalContent)).toEqual(["chart", "b"]);
  });

  it("renders everything when a block has no text and no tool results", () => {
    const msgs = [call("a"), call("b")];
    expect(classifyAssistantBlockMessages(msgs, noCharts)).toEqual({
      preWork: [],
      finalContent: msgs,
    });
  });
});
