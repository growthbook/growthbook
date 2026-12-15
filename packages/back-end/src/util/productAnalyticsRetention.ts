import {
  tryParseToolResultJson,
  type AIChatAssistantContentPart,
  type AIChatAssistantMessage,
  type AIChatMessage,
} from "shared/ai-chat";
import { PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS } from "shared/constants";

const DAY_MS = 24 * 3600 * 1000;

// Results produced before this are past retention
export function getProductAnalyticsRetentionCutoff(
  now: Date = new Date(),
): Date {
  return new Date(
    now.getTime() - PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS * DAY_MS,
  );
}

const SNAPSHOT_CSV_MARKER = "Result data (CSV):";
export const EXPIRED_RESULT_NOTE = `Result data removed after ${PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS} days. Run the exploration again with this config to get fresh results.`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Warehouse row arrays: exploration results (`rows`, and `rawRows` for raw
// tables) and the sample rows of preview endpoints callApi can reach
const ROW_KEYS = new Set(["rows", "rawRows"]);

// Empties row arrays and CSVs (`resultCsv`) at any depth, and for
// getColumnValues the column values. Returns whether anything was removed.
function stripRows(value: unknown, toolName: string): boolean {
  if (Array.isArray(value)) {
    return value.map((v) => stripRows(v, toolName)).some(Boolean);
  }
  if (!isRecord(value)) return false;
  let removed = false;
  for (const [key, child] of Object.entries(value)) {
    if (key === "resultCsv" && typeof child === "string" && child) {
      value[key] = null;
      removed = true;
    } else if (ROW_KEYS.has(key) && Array.isArray(child)) {
      if (child.length) {
        value[key] = [];
        removed = true;
      }
    } else if (
      key === "values" &&
      toolName === "getColumnValues" &&
      isRecord(child)
    ) {
      for (const [column, values] of Object.entries(child)) {
        if (Array.isArray(values) && values.length) {
          child[column] = [];
          removed = true;
        }
      }
    } else if (stripRows(child, toolName)) {
      removed = true;
    }
  }
  return removed;
}

// The object scrub, marking what it changed. Null when nothing was removed.
function scrubRecord(
  value: Record<string, unknown>,
  toolName: string,
): Record<string, unknown> | null {
  if (!stripRows(value, toolName)) return null;
  value.resultsExpired = true;
  if (isRecord(value.body)) value.body.resultsExpired = true;
  return value;
}

/**
 * A chat tool result (as stored on the conversation) without the warehouse
 * rows it carried, keeping its config and summary. Marks the result, and a
 * callApi response body, with `resultsExpired: true`. Null when there was
 * nothing to remove.
 */
export function scrubExpiredToolResult(
  toolName: string,
  result: string,
): string | null {
  const value = tryParseToolResultJson(result);
  if (typeof value === "string") {
    // getSnapshot answers in text, with the CSV last
    const at = value.indexOf(SNAPSHOT_CSV_MARKER);
    if (toolName === "getSnapshot" && at >= 0) {
      return JSON.stringify(value.slice(0, at) + EXPIRED_RESULT_NOTE);
    }
    // Tools that return JSON text (getColumnValues) are stored encoded twice
    const inner = tryParseToolResultJson(value);
    const scrubbed = isRecord(inner) ? scrubRecord(inner, toolName) : null;
    return scrubbed ? JSON.stringify(JSON.stringify(scrubbed)) : null;
  }
  const scrubbed = isRecord(value) ? scrubRecord(value, toolName) : null;
  return scrubbed ? JSON.stringify(scrubbed) : null;
}

// What the model and older clients see in place of an expired reply
export const EXPIRED_REPLY_TEXT = `Reply removed after ${PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS} days because it could quote query results.`;

// Each comes from its own retention policy; null leaves that part alone
export type ConversationScrubCutoffs = {
  // Product analytics policy: rows and CSVs copied into tool results
  results: Date | null;
  // AI chat policy: assistant reply text
  replies: Date | null;
};

const isBefore = (ts: number, cutoff: Date | null) =>
  !!cutoff && ts < cutoff.getTime();

/**
 * Removes, in place, from messages older than each cutoff: rows in tool
 * results, and the text of assistant replies, which often quotes them. Tool
 * calls and user messages are kept. Returns each field changed, keyed by its
 * path in the conversation document.
 */
export function scrubExpiredConversationMessages(
  messages: AIChatMessage[] | undefined,
  cutoffs: ConversationScrubCutoffs,
): Record<string, unknown> {
  const changed: Record<string, unknown> = {};
  if (!Array.isArray(messages)) return changed;
  messages.forEach((msg, i) => {
    // Stored documents aren't validated on read; skip shapes we don't know
    if (!isRecord(msg) || typeof msg.ts !== "number") return;
    if (msg.role === "assistant") {
      if (!isBefore(msg.ts, cutoffs.replies)) return;
      if (msg.contentExpired) return;
      const content = scrubAssistantContent(msg.content);
      if (content === null) return;
      msg.content = content;
      msg.contentExpired = true;
      changed[`messages.${i}.content`] = content;
      changed[`messages.${i}.contentExpired`] = true;
      return;
    }
    if (msg.role !== "tool" || !isBefore(msg.ts, cutoffs.results)) return;
    if (!Array.isArray(msg.content)) return;
    msg.content.forEach((part, j) => {
      if (
        !isRecord(part) ||
        part.type !== "tool-result" ||
        typeof part.result !== "string"
      ) {
        return;
      }
      const scrubbed = scrubExpiredToolResult(part.toolName, part.result);
      if (scrubbed === null) return;
      part.result = scrubbed;
      changed[`messages.${i}.content.${j}.result`] = scrubbed;
    });
  });
  return changed;
}

// The text replaced by one placeholder where it began, keeping tool calls in
// order. Null when there is no text.
function scrubAssistantContent(
  content: AIChatAssistantMessage["content"],
): AIChatAssistantMessage["content"] | null {
  if (typeof content === "string") {
    return content.trim() ? EXPIRED_REPLY_TEXT : null;
  }
  if (!Array.isArray(content)) return null;
  const firstText = content.findIndex(
    (p) => isRecord(p) && p.type === "text" && !!p.text?.trim(),
  );
  if (firstText < 0) return null;
  return content.flatMap((part, k): AIChatAssistantContentPart[] => {
    if (part.type !== "text") return [part];
    return k === firstText ? [{ type: "text", text: EXPIRED_REPLY_TEXT }] : [];
  });
}
