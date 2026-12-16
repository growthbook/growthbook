// Whether a consumer, such as a Population or a Saved Group, can use a
// resource: it must be in every Project the consumer is in. No Projects means
// all Projects on both sides, so like a Feature Flag in all Projects, a
// consumer in all Projects can only use a resource in all Projects.
export function isResourceAvailableTo(
  resource: { projects?: string[] },
  consumer: { projects?: readonly string[] },
): boolean {
  if (!resource.projects?.length) return true;
  if (!consumer.projects?.length) return false;
  return consumer.projects.every((p) => resource.projects!.includes(p));
}
