/**
 * Where a metric sits in an experiment's hierarchy. Both lists must already be
 * expanded from any metric groups; a snapshot's settings are, an experiment's
 * stored lists are not.
 */
export type MetricRoles = {
  goalMetrics: string[];
  guardrailMetrics: string[];
};

// Goal metrics come before guardrails, and guardrails before everything else.
export function getMetricRoleRank(
  metricId: string,
  roles: MetricRoles,
): number {
  if (roles.goalMetrics.includes(metricId)) return 0;
  if (roles.guardrailMetrics.includes(metricId)) return 1;
  return 2;
}

export const METRIC_ROLE_RANKS = 3;
