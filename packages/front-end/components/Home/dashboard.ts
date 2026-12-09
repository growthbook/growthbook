import {
  DashboardInterface,
  findProjectDefaultDashboard,
} from "shared/enterprise";
import type { ProjectInterface } from "shared/types/project";

export type HomeDashboardItem = Pick<
  DashboardInterface,
  | "id"
  | "title"
  | "userId"
  | "experimentId"
  | "shareLevel"
  | "projects"
  | "isDraft"
>;

export type HomeProject = Pick<ProjectInterface, "id" | "defaultDashboardId">;

export function resolveHomeDashboard<D extends HomeDashboardItem>(input: {
  dashboards: readonly D[];
  project: HomeProject | null;
  pickId: string | null;
}): D | null {
  const { dashboards, project, pickId } = input;
  const pick = pickId ? dashboards.find((d) => d.id === pickId) : undefined;
  if (pick) return pick;
  if (!project) return null;
  return findProjectDefaultDashboard(project, dashboards);
}

export function dashboardPickKey(orgId: string, project: string): string {
  return `home:dashboard-pick:${orgId}:${project || "all"}`;
}

export function compareDashboardTitles(
  a: Pick<HomeDashboardItem, "title">,
  b: Pick<HomeDashboardItem, "title">,
): number {
  return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
}

export type DashboardOption<D> = {
  dashboard: D;
  // "Project default", or "<Project> default" when no Project is selected.
  defaultLabel: string | null;
};

/**
 * The picker's list: the selected dashboard first, then the Project default,
 * then the rest A-Z. Defaults carry a label.
 */
export function filterDashboards<D extends HomeDashboardItem>(input: {
  dashboards: readonly D[];
  project: HomeProject | null;
  projects: readonly (HomeProject & { name: string })[];
  selectedId: string | null;
  query: string;
  ownerName: (userId: string) => string;
}): DashboardOption<D>[] {
  const { dashboards, project, projects, selectedId, ownerName } = input;
  const q = input.query.trim().toLowerCase();
  const matches = dashboards.filter(
    (d) =>
      d.title.toLowerCase().includes(q) ||
      ownerName(d.userId).toLowerCase().includes(q),
  );

  const labels = new Map<string, string>();
  if (project) {
    const own = findProjectDefaultDashboard(project, dashboards);
    if (own) labels.set(own.id, "Project default");
  } else {
    for (const p of projects) {
      const d = findProjectDefaultDashboard(p, dashboards);
      if (d && !labels.has(d.id)) labels.set(d.id, `${p.name} default`);
    }
  }

  const rank = (d: D) =>
    d.id === selectedId ? 0 : project && labels.has(d.id) ? 1 : 2;
  return [...matches]
    .sort((a, b) => rank(a) - rank(b) || compareDashboardTitles(a, b))
    .map((d) => ({ dashboard: d, defaultLabel: labels.get(d.id) ?? null }));
}

export function moveActive(index: number, count: number, dir: 1 | -1): number {
  if (count === 0) return -1;
  if (index < 0) return dir === 1 ? 0 : count - 1;
  return (index + dir + count) % count;
}
