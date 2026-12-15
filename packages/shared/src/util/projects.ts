// A consumer's Projects as a scope for isAvailableInProjects. An empty list
// means every Project, so like a Feature Flag in all Projects it can only use
// an unscoped resource.
export function toProjectScope(projects?: string[]): string[] | null {
  return projects?.length ? projects : null;
}

// Whether a resource can be used by something in these Projects. A resource in
// no Projects is shared everywhere. A consumer in every Project (null) can
// therefore only use an unscoped resource.
export function isAvailableInProjects(
  resource: { projects?: string[] },
  projects: readonly string[] | null,
): boolean {
  return (
    !resource.projects?.length ||
    (projects !== null && projects.every((p) => resource.projects!.includes(p)))
  );
}
