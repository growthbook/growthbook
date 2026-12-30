import { Counter, metrics } from "back-end/src/util/metrics";
import { logger } from "back-end/src/util/logger";

// Low-cardinality attributes only: never an org, user or row id.
type EventOutcome = "handled" | "skipped_flag_off" | "invalid" | "not_news";
type RowOutcome = "created" | "folded";
// skipped_settled: the ask was closed, answered or withdrawn while the send
// waited. skipped_unwanted: the recipient's or the org's choices, or their
// membership, no longer want it. skipped_batched: newer news on the row goes
// out for both.
export type SendOutcome =
  | "sent"
  | "failed"
  | "skipped_unavailable"
  | "skipped_settled"
  | "skipped_unwanted"
  | "skipped_batched";

const counters = new Map<string, Counter>();

function count(name: string, attributes: Record<string, string>) {
  try {
    let counter = counters.get(name);
    if (!counter) {
      counter = metrics.getCounter(name);
      counters.set(name, counter);
    }
    counter.increment(attributes);
  } catch (e) {
    logger.error({ err: e, name }, "notifications: failed to record metric");
  }
}

export function countEvent(event: string, outcome: EventOutcome) {
  count("notifications.events", { event, outcome });
}

export function countRow(type: string, kind: string, outcome: RowOutcome) {
  count("notifications.rows", { type, kind, outcome });
}

export function countSend(type: string, channel: string, outcome: SendOutcome) {
  count("notifications.sends", { type, channel, outcome });
}

// Op indexes a bulk upsert inserted, when the driver result says so.
export function upsertedIndexes(result: unknown): Set<number> | null {
  if (!result || typeof result !== "object") return null;
  const ids = (result as { upsertedIds?: unknown }).upsertedIds;
  if (!ids || typeof ids !== "object") return null;
  return new Set(Object.keys(ids).map(Number));
}
