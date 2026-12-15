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

// Whether a consumer, such as a Population or a Saved Group, can use a
// resource. A consumer with no Projects is in every Project, so like a Feature
// Flag in all Projects it can only use a resource in all Projects.
export function isResourceAvailableTo(
  resource: { projects?: string[] },
  consumer: { projects?: string[] },
): boolean {
  return isAvailableInProjects(
    resource,
    consumer.projects?.length ? consumer.projects : null,
  );
}
