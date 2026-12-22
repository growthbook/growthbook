import type { EventUser } from "shared/types/events/event-types";
import { foldVerdict } from "shared/enterprise";
import { eventUserIdentity } from "shared/validators";
import {
  isResolvedChangeRequest,
  logPayload,
} from "back-end/src/models/featureRevisionLogValue";

type LogEntry = {
  action: string;
  user?: EventUser;
  value?: string;
};

const VERDICT_ACTIONS = new Set(["Approved", "Requested Changes"]);

export const isVerdictLogEntry = (entry: { action: string }) =>
  VERDICT_ACTIONS.has(entry.action);

// `Review Requested`, `Recall Review` and `reopen` start a new cycle.
const NEW_CYCLE = new Set(["Review Requested", "Recall Review", "reopen"]);

// The entry each reviewer's verdict rests on, by reviewer, once a Feature Flag
// revision's log is replayed in order.
export function standingVerdictEntries<T extends LogEntry>(
  entries: T[],
  dateOf: (entry: T) => Date,
  // Only verdicts given in this cycle: an edit can reset the reviews without
  // a log entry of its own.
  reviewCycle?: number,
): Map<string, T> {
  const standing = new Map<string, T>();
  const verdict = (entry: T) => ({
    entry,
    decision: entry.action === "Approved" ? "approve" : "request-changes",
    resolved: isResolvedChangeRequest(entry),
  });
  const sorted = [...entries].sort(
    (a, b) => dateOf(a).getTime() - dateOf(b).getTime(),
  );
  for (const entry of sorted) {
    const given = logPayload(entry.value ?? "").reviewCycle;
    if (
      reviewCycle !== undefined &&
      typeof given === "number" &&
      given !== reviewCycle
    ) {
      continue;
    }
    if (NEW_CYCLE.has(entry.action)) {
      standing.clear();
      continue;
    }
    const key = eventUserIdentity(entry.user ?? null);
    if (key === null) continue;
    if (entry.action === "Undo Review") {
      standing.delete(key);
    } else if (isVerdictLogEntry(entry)) {
      const prev = standing.get(key);
      const next = foldVerdict(prev && verdict(prev), verdict(entry));
      if (next) standing.set(key, next.entry);
      else standing.delete(key);
    }
  }
  return standing;
}
