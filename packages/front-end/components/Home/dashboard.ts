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

export type DefaultOption<D> = {
  dashboard: D;
  // "Project default", or "<Project> default" when no Project is selected.
  label: string;
  projectName: string;
};

type NamedProject = HomeProject & { name: string };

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
}): { defaults: DefaultOption<D>[]; all: D[] } {
  const { dashboards, project, projects, selectedId, ownerName } = input;
  const q = input.query.trim().toLowerCase();
  const matches = dashboards.filter(
    (d) =>
      d.title.toLowerCase().includes(q) ||
      ownerName(d.userId).toLowerCase().includes(q),
  );

  const defaults: DefaultOption<D>[] = [];
  for (const p of project ? [project] : projects) {
    const d = findProjectDefaultDashboard(p, matches);
    if (d && !defaults.some((o) => o.dashboard.id === d.id)) {
      defaults.push({
        dashboard: d,
        label: project ? "Project default" : `${p.name} default`,
        projectName: p.name,
      });
    }
  }

  const rank = (d: D) => (d.id === selectedId ? 0 : 1);
  const all = matches
    .filter((d) => !defaults.some((o) => o.dashboard.id === d.id))
    .sort((a, b) => rank(a) - rank(b) || compareDashboardTitles(a, b));
  return { defaults, all };
}

// A picker row's sub-line. `defaultFor` names the Project of a Defaults row.
export function dashboardDetail(input: {
  shareLevel: HomeDashboardItem["shareLevel"];
  owner: string;
  defaultFor: string | null;
  projectName: string | null;
}): string {
  const { shareLevel, owner, defaultFor, projectName } = input;
  const visibility =
    shareLevel === "private"
      ? "Only you see this"
      : defaultFor
        ? `Everyone in ${defaultFor}`
        : null;
  const parts = defaultFor
    ? [visibility, owner]
    : [visibility ?? owner, projectName];
  return parts.filter(Boolean).join(" · ");
}

export function moveActive(index: number, count: number, dir: 1 | -1): number {
  if (count === 0) return -1;
  if (index < 0) return dir === 1 ? 0 : count - 1;
  return (index + dir + count) % count;
}
