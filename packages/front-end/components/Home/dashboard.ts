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

// Where the shown dashboard comes from. A pick wins, even of the default.
export type HomeDashboardSource = "pick" | "project-default";

export type ResolvedHomeDashboard<D> = {
  dashboard: D;
  source: HomeDashboardSource;
};

export function resolveHomeDashboard<D extends HomeDashboardItem>(input: {
  dashboards: readonly D[];
  project: HomeProject | null;
  pickId: string | null;
}): ResolvedHomeDashboard<D> | null {
  const { dashboards, project, pickId } = input;
  const pick = pickId ? dashboards.find((d) => d.id === pickId) : undefined;
  if (pick) return { dashboard: pick, source: "pick" };
  const dashboard = project
    ? findProjectDefaultDashboard(project, dashboards)
    : null;
  return dashboard ? { dashboard, source: "project-default" } : null;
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

// A picker row. `defaultFor` names each Project whose default it is.
export type DashboardRow<D> = {
  dashboard: D;
  defaultFor: string[];
};

export type NamedProject = HomeProject & { name: string };

/**
 * The picker's two groups. Defaults holds the current Project's default, or
 * each Project's default for All Projects. All dashboards holds the other
 * matches: the selected one first, then A-Z.
 */
export function filterDashboards<D extends HomeDashboardItem>(input: {
  dashboards: readonly D[];
  project: NamedProject | null;
  projects: readonly NamedProject[];
  selectedId: string | null;
  query: string;
  ownerName: (userId: string) => string;
}): { defaults: DashboardRow<D>[]; all: DashboardRow<D>[] } {
  const { dashboards, project, projects, selectedId, ownerName } = input;
  const q = input.query.trim().toLowerCase();
  const matches = dashboards.filter(
    (d) =>
      d.title.toLowerCase().includes(q) ||
      ownerName(d.userId).toLowerCase().includes(q),
  );

  const defaults: DashboardRow<D>[] = [];
  for (const p of project ? [project] : projects) {
    const d = findProjectDefaultDashboard(p, matches);
    if (!d) continue;
    const row = defaults.find((r) => r.dashboard.id === d.id);
    if (row) row.defaultFor.push(p.name);
    else defaults.push({ dashboard: d, defaultFor: [p.name] });
  }

  const rank = (d: D) => (d.id === selectedId ? 0 : 1);
  const all = matches
    .filter((d) => !defaults.some((r) => r.dashboard.id === d.id))
    .sort((a, b) => rank(a) - rank(b) || compareDashboardTitles(a, b))
    .map((d) => ({ dashboard: d, defaultFor: [] }));
  return { defaults, all };
}

export function moveActive(index: number, count: number, dir: 1 | -1): number {
  if (count === 0) return -1;
  if (index < 0) return dir === 1 ? 0 : count - 1;
  return (index + dir + count) % count;
}
