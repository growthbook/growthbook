import {
  DashboardInterface,
  isProjectDefaultDashboard,
} from "shared/enterprise";
import type { ProjectInterface } from "shared/types/project";

// The fields Home reads; real dashboards fit, test fixtures stay small.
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

// The Dashboard Pick (session only) if it's still readable, then the Project
// default if it still counts, else null and Home hides the block.
export function resolveHomeDashboard<D extends HomeDashboardItem>(input: {
  dashboards: readonly D[];
  // null = All Projects.
  project: HomeProject | null;
  pickId: string | null;
}): D | null {
  const { dashboards, project, pickId } = input;
  const pick = pickId ? dashboards.find((d) => d.id === pickId) : undefined;
  if (pick) return pick;
  if (!project) return null;
  return dashboards.find((d) => isProjectDefaultDashboard(project, d)) ?? null;
}

// Per org and Project, so a Project switch re-resolves.
export function dashboardPickKey(orgId: string, project: string): string {
  return `home:dashboard-pick:${orgId}:${project || "all"}`;
}

// A-Z by title, ignoring case and accents. Shared by the picker and the dialog.
export function compareDashboardTitles(
  a: Pick<HomeDashboardItem, "title">,
  b: Pick<HomeDashboardItem, "title">,
): number {
  return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
}

// The picker's groups for a search: "Defaults" holds only the Project
// default, "All dashboards" holds every match A-Z. Matches title or owner.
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
  return {
    defaults: project
      ? matches.filter((d) => isProjectDefaultDashboard(project, d))
      : [],
    all: [...matches].sort(compareDashboardTitles),
  };
}

// The next active option for ↑/↓, wrapping at both ends. -1 = none active.
export function moveActive(index: number, count: number, dir: 1 | -1): number {
  if (count === 0) return -1;
  if (index < 0) return dir === 1 ? 0 : count - 1;
  return (index + dir + count) % count;
}
