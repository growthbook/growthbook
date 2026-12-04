import { getMetricLink } from "shared/experiments";
import type { EntityType } from "shared/types/audit";
import type { ItemType } from "./itemTypes";

// One /user/history event, as served (dates are ISO strings on the wire).
export type HistoryEvent = {
  entity: { object: string; id: string };
  dateCreated: string;
};

// undefined = deleted, or not readable by this user.
export type Lookup = (
  id: string,
) => { name: string; projectId: string } | undefined;

// The audit objects Jump back in can link to. Anything else is skipped.
const RECENT_LINKS = {
  experiment: { type: "experiment", href: (id: string) => `/experiment/${id}` },
  feature: { type: "feature-flag", href: (id: string) => `/features/${id}` },
  // Fact metrics log as "metric" too; getMetricLink routes them by id.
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
  // "" = no Project.
  projectId: string;
  // Epoch ms of the newest event for this item.
  at: number;
};

export const RECENT_ITEMS_MAX = 6;

// A metric or Saved Group shows a Project only when it belongs to exactly one.
export function soleProject(projects: readonly string[] | undefined): string {
  return projects?.length === 1 ? projects[0] : "";
}

function isRecentSource(object: string): object is RecentSource {
  return Object.hasOwn(RECENT_LINKS, object);
}

// Distinct linkable items, newest first. Events must be newest first, as the
// endpoint serves them. Deleted items are skipped without using up a slot.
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
