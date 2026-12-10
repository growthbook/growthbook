import isEqual from "lodash/isEqual";
import { expandMetricGroups } from "shared/experiments";
import { ExperimentInterface } from "shared/types/experiment";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";

// Keeps an experiment's calculation in step when goal metrics are removed: the
// data for the rest is still there, so no new query is needed. Added metrics
// have no data and stay flagged until the analysis is re-run.
export async function pruneRemovedGoalMetrics(
  context: ReqContext | ApiReqContext,
  previous: ExperimentInterface,
  current: ExperimentInterface,
): Promise<void> {
  if (isEqual(previous.goalMetrics ?? [], current.goalMetrics ?? [])) return;
  const calc = await context.models.powerCalculations.getByExperimentId(
    current.id,
  );
  if (!calc) return;

  const metricGroups = await context.models.metricGroups.getAll();
  const kept = new Set(
    expandMetricGroups(current.goalMetrics ?? [], metricGroups),
  );
  const removed = Object.keys(calc.metrics).filter((id) => !kept.has(id));
  if (!removed.length) return;

  const metrics = { ...calc.metrics };
  const overrideMetrics = { ...(calc.overrides.metrics ?? {}) };
  removed.forEach((id) => {
    delete metrics[id];
    delete overrideMetrics[id];
  });
  await context.models.powerCalculations.update(calc, {
    metrics,
    overrides: { ...calc.overrides, metrics: overrideMetrics },
  });
}
