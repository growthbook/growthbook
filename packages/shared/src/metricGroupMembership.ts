export function canAddMetricToGroup(
  metric: {
    datasource?: string;
    archived?: boolean;
    projects?: string[];
  },
  group: {
    datasource: string;
    archived: boolean;
    projects: string[];
  },
): boolean {
  if (
    metric.archived ||
    group.archived ||
    metric.datasource !== group.datasource
  ) {
    return false;
  }

  const metricProjects = metric.projects ?? [];
  return (
    metricProjects.length === 0 ||
    (group.projects.length > 0 &&
      group.projects.every((project) => metricProjects.includes(project)))
  );
}
