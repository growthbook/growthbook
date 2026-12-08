import type { ModelMessage } from "ai";
import type { AIChatMessage } from "shared/ai-chat";
import type { AIConversationCompaction } from "shared/validators";

// ponytail: chars, not tokens (~4 a token); count tokens if the cut lands badly.
export const COMPACT_AT_CHARS = 100_000;
// The latest turns stay word for word, tool results and all.
export const KEEP_TURNS = 2;
// Each tool result is cut to this in the summarizer's input.
const RESULT_CHARS = 2_000;

export const SUMMARY_INSTRUCTIONS =
  "You compact an AI assistant's conversation with a user so it can continue with less context. Write a concise summary that keeps: what the user is trying to do, decisions and preferences they stated, every id, name, number and query result the assistant reported, what was created or changed, and what is still open. Plain text, no preamble.";

const size = (messages: AIChatMessage[]) =>
  messages.reduce((sum, m) => sum + JSON.stringify(m.content).length, 0);

/**
 * Splits off what to summarize once the messages since the last compaction
 * grow past COMPACT_AT_CHARS. Cuts only before a user message, where every
 * tool call already has its result.
 */
export function planCompaction(
  messages: AIChatMessage[],
  compaction: AIConversationCompaction | undefined,
): { summary?: string; recent: AIChatMessage[]; old: AIChatMessage[] } {
  const through = compaction
    ? messages.findIndex((m) => m.id === compaction.throughMessageId)
    : -1;
  const summary = through >= 0 ? compaction?.summary : undefined;
  const recent = messages.slice(through + 1);
  const userTurns = recent.flatMap((m, i) => (m.role === "user" ? [i] : []));
  if (size(recent) <= COMPACT_AT_CHARS || userTurns.length <= KEEP_TURNS) {
    return { summary, recent, old: [] };
  }
  const cut = userTurns[userTurns.length - KEEP_TURNS];
  return { summary, recent: recent.slice(cut), old: recent.slice(0, cut) };
}

// The summarizer's input: the earlier summary, then the turns being folded in.
export function summaryPrompt(
  summary: string | undefined,
  old: AIChatMessage[],
): string {
  const lines = old.map((m) => {
    if (typeof m.content === "string") return `${m.role}: ${m.content}`;
    const parts = m.content.map((p) => {
      if (p.type === "text") return p.text;
      if (p.type === "tool-call")
        return `[called ${p.toolName} ${JSON.stringify(p.args)}]`;
      if (p.type === "tool-result")
        return `[${p.toolName} returned ${p.result.slice(0, RESULT_CHARS)}]`;
      return `[${p.type}]`;
    });
    return `${m.role}: ${parts.join("\n")}`;
  });
  return [summary ? `Summary so far:\n${summary}\n\nThen:` : "", ...lines].join(
    "\n\n",
  );
}

// Skills loaded in compacted turns, so the model knows to load them again.
export function loadedSkills(old: AIChatMessage[]): string[] {
  const names = old.flatMap((m) =>
    m.role === "assistant" && typeof m.content !== "string"
      ? m.content.flatMap((p) =>
          p.type === "tool-call" &&
          p.toolName === "loadSkill" &&
          typeof p.args.name === "string"
            ? [p.args.name]
            : [],
        )
      : [],
  );
  return Array.from(new Set(names));
}

// Stands in for the compacted turns at the head of what the model is sent.
export function summaryMessage(summary: string): ModelMessage {
  return {
    role: "user",
    content: `[Earlier turns of this conversation were compacted to save tokens. Summary:]\n${summary}`,
  };
}
