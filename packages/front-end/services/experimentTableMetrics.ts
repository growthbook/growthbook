import type {
  ExperimentMetricDefinition,
  ExperimentSortBy,
} from "shared/experiments";
import type { MetricGroupInterface } from "shared/types/metric-groups";

const categorySelectors = new Set([
  "experiment-goal",
  "experiment-secondary",
  "experiment-guardrail",
]);

export function getExperimentTableMetrics({
  goalMetrics = [],
  secondaryMetrics = [],
  guardrailMetrics = [],
  metricGroups,
  getExperimentMetricById,
  metricsFilter = [],
  metricTagFilter = [],
  sortBy,
  customMetricOrder,
}: {
  goalMetrics?: string[];
  secondaryMetrics?: string[];
  guardrailMetrics?: string[];
  metricGroups: MetricGroupInterface[];
  getExperimentMetricById: (id: string) => ExperimentMetricDefinition | null;
  metricsFilter?: string[];
  metricTagFilter?: string[];
  sortBy?: ExperimentSortBy;
  customMetricOrder?: string[];
}) {
  const groups = new Map(
    metricGroups.map((group) => [group.id, group.metrics]),
  );
  const expand = (ids: string[]) =>
    new Set(ids.flatMap((id) => groups.get(id) ?? [id]));
  const categories = new Set(
    metricsFilter.filter((id) => categorySelectors.has(id)),
  );
  const selected = metricsFilter.filter((id) => !categorySelectors.has(id));
  const allowed = selected.length ? expand(selected) : null;
  const order =
    sortBy === "metrics" && customMetricOrder
      ? expand(customMetricOrder)
      : null;
  const tags = [...new Set(metricTagFilter)];
  const tagRanks = new Map(tags.map((tag, index) => [tag, index]));
  const all = new Set<string>();
  const filtered = new Set<string>();

  function select(ids: Set<string>, category: string) {
    const included = !categories.size || categories.has(category);
    const matches = new Set<string>();
    const byTag = tags.map((): string[] => []);
    for (const id of ids) {
      const metric = getExperimentMetricById(id);
      if (!metric) continue;
      all.add(id);
      if (!included || (allowed && !allowed.has(id))) continue;
      if (tags.length) {
        let rank = tags.length;
        for (const tag of metric.tags ?? []) {
          rank = Math.min(rank, tagRanks.get(tag) ?? tags.length);
        }
        if (rank === tags.length) continue;
        if (sortBy === "metricTags") byTag[rank].push(id);
      }
      filtered.add(id);
      matches.add(id);
    }
    if (sortBy === "metricTags" && tags.length) return byTag.flat();
    if (!order) return [...matches];
    const ordered: string[] = [];
    for (const id of order) {
      if (matches.delete(id)) ordered.push(id);
    }
    return [...ordered, ...matches];
  }

  const expandedGoals = expand(goalMetrics);
  const expandedSecondaries = expand(secondaryMetrics);
  const expandedGuardrails = expand(guardrailMetrics);
  const goals = select(expandedGoals, "experiment-goal");
  const secondaries = select(expandedSecondaries, "experiment-secondary");
  const guardrails = select(expandedGuardrails, "experiment-guardrail");
  return {
    goals,
    secondaries,
    guardrails,
    hasGoals: expandedGoals.size > 0,
    hasSecondaries: expandedSecondaries.size > 0,
    hasGuardrails: expandedGuardrails.size > 0,
    totalMetricsCount: all.size,
    filteredMetricsCount: filtered.size,
  };
}
