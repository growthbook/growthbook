import { getMessageText } from "shared/ai-chat";
import type { AIChatToolMessage } from "shared/ai-chat";
import type { AIChatMessage } from "@/enterprise/hooks/useAIChat/types";

/**
 * Splits an assistant block's messages into pre-work (collapsible) and final
 * content. Final content = the last assistant text with no tool results after
 * it, plus any tool messages that produced charts. Everything else is pre-work.
 */
export function classifyAssistantBlockMessages(
  msgs: AIChatMessage[],
  isChartToolMessage: (msg: AIChatToolMessage) => boolean,
): {
  preWork: AIChatMessage[];
  finalContent: AIChatMessage[];
} {
  let lastTextMsgIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === "assistant" && getMessageText(m).trim()) {
      lastTextMsgIdx = i;
      break;
    }
  }

  // Text followed by tool calls is narration from a turn that stopped without
  // a final answer (e.g. waiting on a confirmation), not the answer itself.
  const stoppedMidTurn =
    lastTextMsgIdx !== -1 &&
    msgs.slice(lastTextMsgIdx + 1).some((m) => m.role === "tool");
  const finalTextIdx = stoppedMidTurn ? -1 : lastTextMsgIdx;

  const preWork: AIChatMessage[] = [];
  const finalContent: AIChatMessage[] = [];

  for (let i = 0; i < msgs.length; i++) {
    const msg = msgs[i];
    if (i === finalTextIdx) {
      finalContent.push(msg);
    } else if (msg.role === "tool" && isChartToolMessage(msg)) {
      finalContent.push(msg);
    } else {
      preWork.push(msg);
    }
  }

  if (finalContent.length === 0 && !stoppedMidTurn) {
    return { preWork: [], finalContent: msgs };
  }

  return { preWork, finalContent };
}
