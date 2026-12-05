import { getMetricLink } from "shared/experiments";
import type { EntityType } from "shared/types/audit";
import type { ItemType } from "./itemTypes";

export type HistoryEvent = {
  entity: { object: string; id: string };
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

function isRecentSource(object: string): object is RecentSource {
  return Object.hasOwn(RECENT_LINKS, object);
}

export function recentItems(
  events: readonly HistoryEvent[],
  lookups: Record<RecentSource, Lookup>,
  max = RECENT_ITEMS_MAX,
): RecentItem[] {
  const seen = new Set<string>();
  const out: RecentItem[] = [];
  const newestFirst = [...events].sort(
    (a, b) => Date.parse(b.dateCreated) - Date.parse(a.dateCreated),
  );
  for (const { entity, dateCreated } of newestFirst) {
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
