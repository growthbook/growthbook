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
