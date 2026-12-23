import { isMetricGroupId } from "shared/experiments";
import { MetricGroupInterface } from "shared/types/metric-groups";
import type { ExperimentMetricRefs } from "back-end/src/models/ExperimentModel";

// Experiment count and latest snapshot attempt for every metric the
// experiments use, directly or through a Metric Group, and for every Metric
// Group they use. Each experiment counts once per id. Groups not in
// `metricGroups` (the ones the viewer can read) are skipped.
export function getMetricUsageFromExperiments(
  experiments: ExperimentMetricRefs[],
  metricGroups: Pick<MetricGroupInterface, "id" | "metrics">[],
): Map<string, { usageCount: number; lastUsed: Date | null }> {
  const groupMetrics = new Map(metricGroups.map((g) => [g.id, g.metrics]));
  const usage = new Map<
    string,
    { usageCount: number; lastUsed: Date | null }
  >();

  for (const exp of experiments) {
    const metricIds = new Set<string>();
    for (const id of [
      // Legacy fields only when the new ones are unset, as upgradeExperimentDoc does
      ...(exp.goalMetrics ?? exp.metrics ?? []),
      ...(exp.secondaryMetrics ?? []),
      ...(exp.guardrailMetrics ?? exp.guardrails ?? []),
      ...(exp.activationMetric ? [exp.activationMetric] : []),
    ]) {
      const members = groupMetrics.get(id);
      if (members) {
        metricIds.add(id);
        members.forEach((metricId) => metricIds.add(metricId));
      } else if (!isMetricGroupId(id)) {
        metricIds.add(id);
      }
    }

    for (const metricId of metricIds) {
      const entry = usage.get(metricId) || { usageCount: 0, lastUsed: null };
      entry.usageCount++;
      if (
        exp.lastSnapshotAttempt &&
        (!entry.lastUsed || exp.lastSnapshotAttempt > entry.lastUsed)
      ) {
        entry.lastUsed = exp.lastSnapshotAttempt;
      }
      usage.set(metricId, entry);
    }
  }

  return usage;
}
