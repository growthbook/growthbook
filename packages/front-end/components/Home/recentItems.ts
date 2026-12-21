import { getMetricLink } from "shared/experiments";
import {
  auditUserToEventUser,
  eventUserCredit,
  eventUserPersonId,
} from "shared/validators";
import type { HistoryEntityType } from "shared/constants";
import type {
  AuditInterface,
  EntityType,
  WatchedEvent,
} from "shared/types/audit";
import type { ItemType } from "./itemTypes";

// useApi returns JSON, so dateCreated arrives as an ISO string.
export type HistoryEvent = Pick<AuditInterface, "entity"> & {
  dateCreated: string;
};
// /activity returns only watched events.
export type ActivityEvent = Pick<AuditInterface, "entity" | "user"> & {
  event: WatchedEvent;
  dateCreated: string;
};

export type Lookup = (
  id: string,
) => { name: string; projectId: string | null } | undefined;

const RECENT_LINKS = {
  experiment: { type: "experiment", href: (id: string) => `/experiment/${id}` },
  feature: { type: "feature-flag", href: (id: string) => `/features/${id}` },
  metric: { type: "metric", href: getMetricLink },
  savedGroup: {
    type: "saved-group",
    href: (id: string) => `/saved-groups/${id}`,
  },
} as const satisfies Partial<
  Record<HistoryEntityType, { type: ItemType; href: (id: string) => string }>
>;
export type RecentSource = keyof typeof RECENT_LINKS;

export type RecentItem = {
  key: string;
  type: ItemType;
  name: string;
  href: string;
  projectId: string | null;
  at: number;
};

export const RECENT_ITEMS_MAX = 6;

export function soleProject(
  projects: readonly string[] | undefined,
): string | null {
  return projects?.length === 1 ? projects[0] : null;
}

function isRecentSource(object: EntityType): object is RecentSource {
  return Object.hasOwn(RECENT_LINKS, object);
}

// /user/history already returns each item once, newest first.
export function recentItems(
  events: readonly HistoryEvent[],
  lookups: Record<RecentSource, Lookup>,
  max = RECENT_ITEMS_MAX,
): RecentItem[] {
  const out: RecentItem[] = [];
  for (const { entity, dateCreated } of events) {
    if (out.length >= max) break;
    const { object, id } = entity;
    if (!isRecentSource(object)) continue;
    const key = `${object}:${id}`;
    const found = lookups[object](id);
    if (!found) continue;
    const link = RECENT_LINKS[object];
    out.push({
      key,
      type: link.type,
      name: found.name,
      href: link.href(id),
      projectId: found.projectId,
      at: new Date(dateCreated).getTime(),
    });
  }
  return out;
}

// Read as "<Verb> by <Name>".
const ACTIVITY_VERBS: Record<WatchedEvent, string> = {
  "experiment.start": "Started",
  "experiment.stop": "Stopped",
  "experiment.phase": "Phase started",
  "experiment.results": "Results updated",
  "feature.publish": "Published",
  "feature.update": "Updated",
  "feature.toggle": "Toggled",
  "feature.create": "Created",
  "feature.delete": "Deleted",
};

// actorName is null when the other person has no name or email.
export type LastChange =
  | { kind: "yours"; at: number }
  | { kind: "others"; at: number; verb: string; actorName: string | null };

function yours(at: number): LastChange {
  return { kind: "yours", at };
}

export function lastChange(
  item: Pick<RecentItem, "key" | "at">,
  activity: readonly ActivityEvent[],
  userId: string,
): LastChange {
  let change = yours(item.at);
  for (const { entity, event, user, dateCreated } of activity) {
    const at = new Date(dateCreated).getTime();
    if (`${entity.object}:${entity.id}` !== item.key || at <= change.at) {
      continue;
    }
    const eventUser = auditUserToEventUser(user);
    // An org key that assumed a member's role acted as that member.
    if (eventUserPersonId(eventUser) === userId) continue;
    const credit = eventUserCredit(eventUser);
    change = {
      kind: "others",
      at,
      // /activity isn't validated, so an event this build doesn't know falls back.
      verb: ACTIVITY_VERBS[event] ?? "Updated",
      actorName: credit.name || credit.email || null,
    };
  }
  return change;
}

export type JumpBackInItem = RecentItem & { change: LastChange };

// Rows show change.at, so they sort on it too, not on the user's own edit time.
export function withLastChange<T extends Pick<RecentItem, "key" | "at">>(
  items: readonly T[],
  activity: readonly ActivityEvent[],
  userId: string | undefined,
): (T & { change: LastChange })[] {
  return items
    .map((item) => ({
      ...item,
      // Without the user's id, their own entries can't be told apart.
      change: userId ? lastChange(item, activity, userId) : yours(item.at),
    }))
    .sort((a, b) => b.change.at - a.change.at);
}

export function lastChangeText(change: LastChange, time: string): string {
  if (change.kind === "yours") return `You edited ${time}`;
  return `${change.verb} by ${change.actorName ?? "someone else"} · ${time}`;
}
