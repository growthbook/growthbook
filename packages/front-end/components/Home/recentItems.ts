import { getMetricLink } from "shared/experiments";
import {
  auditUserToEventUser,
  eventUserCredit,
  eventUserPersonId,
} from "shared/validators";
import type {
  AuditInterface,
  EntityType,
  EventType,
  WatchedEvent,
} from "shared/types/audit";
import type { ItemType } from "./itemTypes";

// useApi returns JSON, so dateCreated arrives as an ISO string.
export type HistoryEvent = Pick<AuditInterface, "entity"> & {
  dateCreated: string;
};
export type ActivityEvent = Pick<
  AuditInterface,
  "entity" | "event" | "user"
> & {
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
  Record<EntityType, { type: ItemType; href: (id: string) => string }>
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

export function recentItems(
  events: readonly HistoryEvent[],
  lookups: Record<RecentSource, Lookup>,
  max = RECENT_ITEMS_MAX,
): RecentItem[] {
  const seen = new Set<string>();
  const out: RecentItem[] = [];
  for (const { entity, dateCreated } of events) {
    if (out.length >= max) break;
    const { object, id } = entity;
    if (!isRecentSource(object)) continue;
    const key = `${object}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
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

function activityVerb(event: EventType): string {
  return Object.hasOwn(ACTIVITY_VERBS, event)
    ? ACTIVITY_VERBS[event as WatchedEvent]
    : "Updated";
}

// actor is null when someone else made the change but has no name or email.
export type LastChange =
  | { at: number; actor: "you" }
  | { at: number; verb: string; actor: { name: string } | null };

function yours(at: number): LastChange {
  return { at, actor: "you" };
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
    const name = credit.name || credit.email;
    change = { at, verb: activityVerb(event), actor: name ? { name } : null };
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
  if (change.actor === "you") return `You edited ${time}`;
  return `${change.verb} by ${change.actor?.name ?? "someone else"} · ${time}`;
}
