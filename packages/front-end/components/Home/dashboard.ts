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

export function filterDashboards<D extends HomeDashboardItem>(input: {
  dashboards: readonly D[];
  project: HomeProject | null;
  query: string;
  ownerName: (userId: string) => string;
}): { defaults: D[]; all: D[] } {
  const { dashboards, project, ownerName } = input;
  const q = input.query.trim().toLowerCase();
  const matches = dashboards.filter(
    (d) =>
      d.title.toLowerCase().includes(q) ||
      ownerName(d.userId).toLowerCase().includes(q),
  );
  const projectDefault = project
    ? findProjectDefaultDashboard(project, matches)
    : null;
  return {
    defaults: projectDefault ? [projectDefault] : [],
    all: [...matches].sort(compareDashboardTitles),
  };
}

export function moveActive(index: number, count: number, dir: 1 | -1): number {
  if (count === 0) return -1;
  if (index < 0) return dir === 1 ? 0 : count - 1;
  return (index + dir + count) % count;
}
