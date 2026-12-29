import type { ConversationSummary } from "@/enterprise/hooks/useAIChat";

export type ConversationGroupLabel =
  | "Today"
  | "Yesterday"
  | "Previous 7 days"
  | "Previous 30 days"
  | "Past 7 days"
  | "7–30 days"
  | "Older";

export interface ConversationGroup {
  label: ConversationGroupLabel;
  conversations: ConversationSummary[];
}

const GROUP_ORDER: ConversationGroupLabel[] = [
  "Today",
  "Yesterday",
  "Previous 7 days",
  "Previous 30 days",
  "Past 7 days",
  "7–30 days",
  "Older",
];

function startOfLocalDay(ts: number, daysAgo = 0): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.getTime();
}

export function getConversationGroupLabel(
  createdAt: number,
  now: number = Date.now(),
): ConversationGroupLabel {
  const todayStart = startOfLocalDay(now);
  if (createdAt >= todayStart) return "Today";
  if (createdAt >= startOfLocalDay(now, 1)) return "Yesterday";
  if (createdAt >= startOfLocalDay(now, 7)) return "Previous 7 days";
  if (createdAt >= startOfLocalDay(now, 30)) return "Previous 30 days";
  return "Older";
}

// Fewer, wider groups for a short list: the past week, the rest of the month, then older.
export function getWideGroupLabel(
  createdAt: number,
  now: number = Date.now(),
): ConversationGroupLabel {
  if (createdAt >= startOfLocalDay(now, 7)) return "Past 7 days";
  if (createdAt >= startOfLocalDay(now, 30)) return "7–30 days";
  return "Older";
}

export function groupConversationsByRecency(
  conversations: ConversationSummary[],
  now: number = Date.now(),
  labelOf = getConversationGroupLabel,
): ConversationGroup[] {
  const buckets = new Map<ConversationGroupLabel, ConversationSummary[]>();
  for (const conv of conversations) {
    const label = labelOf(conv.createdAt, now);
    const bucket = buckets.get(label);
    if (bucket) {
      bucket.push(conv);
    } else {
      buckets.set(label, [conv]);
    }
  }
  return GROUP_ORDER.flatMap((label) => {
    const bucket = buckets.get(label);
    return bucket ? [{ label, conversations: bucket }] : [];
  });
}
