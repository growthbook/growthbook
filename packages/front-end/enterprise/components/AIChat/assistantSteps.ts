import type { IconType } from "react-icons";
import type { AIChatMessage } from "shared/ai-chat";

export type AssistantToolCall = {
  id: string;
  toolName: string;
  args?: Record<string, unknown>;
  status: "running" | "done" | "error";
};

export type AssistantStep = {
  key: string;
  label: string;
  detail: string;
  state: "pending" | "running" | "done" | "error";
};

export type AssistantChange = { icon: IconType; text: string };

// What one page's assistant tells the shared chat about its own tools.
export type AssistantAdapter = {
  // Each call as a step, then any planned steps not started yet.
  steps: (calls: AssistantToolCall[]) => AssistantStep[];
  // What a finished turn changed.
  changes: (calls: AssistantToolCall[]) => AssistantChange[];
  // A call that changes what is being edited, which tags its turn as an edit.
  isWrite: (call: AssistantToolCall) => boolean;
  // What is being edited, e.g. "dashboard".
  subject: string;
};

function resultFailed(result: string, isError?: boolean): boolean {
  if (isError) return true;
  try {
    const parsed = JSON.parse(result);
    // callApi reports the HTTP status of the call it made.
    return (
      parsed?.status === "error" ||
      // A change the user declined on its confirmation card was never made.
      parsed?.status === "rejected" ||
      (typeof parsed?.status === "number" && parsed.status >= 400)
    );
  } catch {
    return false;
  }
}

// Tool calls of one finished assistant turn, in the order the model made them.
export function toolCallsFromMessages(
  msgs: AIChatMessage[],
): AssistantToolCall[] {
  const failed = new Map<string, boolean>();
  for (const msg of msgs) {
    if (msg.role !== "tool") continue;
    for (const part of msg.content) {
      failed.set(part.toolCallId, resultFailed(part.result, part.isError));
    }
  }
  const calls: AssistantToolCall[] = [];
  for (const msg of msgs) {
    if (msg.role !== "assistant" || typeof msg.content === "string") continue;
    for (const part of msg.content) {
      if (part.type !== "tool-call") continue;
      calls.push({
        id: part.toolCallId,
        toolName: part.toolName,
        args: part.args,
        status: failed.get(part.toolCallId) ? "error" : "done",
      });
    }
  }
  return calls;
}
