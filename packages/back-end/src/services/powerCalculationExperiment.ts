import { DEFAULT_TARGET_MDE } from "shared/constants";
import {
  ExperimentMetricInterface,
  expandMetricGroups,
} from "shared/experiments";
import { PowerSyncExperiment } from "shared/power";
import { ExperimentInterface } from "shared/types/experiment";
import { ReqContext } from "back-end/types/request";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { isPowerCalculationMetric } from "back-end/src/services/power";
import { InvalidStatusError } from "back-end/src/util/errors";

// What a calculation takes from the experiment it belongs to. The experiment
// stays the source of truth for all of it.
export type PowerCalculationExperimentContext = {
  experiment: ExperimentInterface;
  sync: PowerSyncExperiment;
  // Where each goal metric's effect size starts: the experiment's target MDE
  // for the metric if it has one, else the metric's own.
  defaultEffectSizes: Record<string, number>;
};

export async function getPowerCalculationExperimentContext(
  context: ReqContext,
  experimentId: string,
  metricMap: Map<string, ExperimentMetricInterface>,
): Promise<PowerCalculationExperimentContext> {
  // Returns null when the user cannot read the experiment's Project.
  const experiment = await getExperimentById(context, experimentId);
  if (!experiment) {
    return context.throwNotFoundError("Experiment not found");
  }
  if (
    experiment.type === "multi-armed-bandit" ||
    experiment.type === "holdout"
  ) {
    return context.throwBadRequestError(
      "Power Calculations are only available for standard experiments",
    );
  }

  const metricGroups = await context.models.metricGroups.getAll();
  const goalMetricIds = Array.from(
    new Set(expandMetricGroups(experiment.goalMetrics ?? [], metricGroups)),
  ).filter((id) => {
    const metric = metricMap.get(id);
    return (
      !!metric &&
      isPowerCalculationMetric(metric) &&
      metric.datasource === experiment.datasource
    );
  });

  const phase = experiment.phases?.[experiment.phases.length - 1];
  const variationCount = Math.max(experiment.variations?.length ?? 0, 2);
  const targetMDEOverrides =
    experiment.decisionFrameworkSettings?.decisionFrameworkMetricOverrides ??
    [];

  const defaultEffectSizes: Record<string, number> = {};
  goalMetricIds.forEach((id) => {
    defaultEffectSizes[id] =
      targetMDEOverrides.find((o) => o.id === id)?.targetMDE ??
      metricMap.get(id)?.targetMDE ??
      DEFAULT_TARGET_MDE;
  });

  return {
    experiment,
    sync: {
      goalMetricIds,
      variationWeights: phase?.variationWeights?.length
        ? phase.variationWeights
        : Array(variationCount).fill(1 / variationCount),
      coverage: phase?.coverage ?? 1,
      targetMDEOverrides,
    },
    defaultEffectSizes,
  };
}

/**
 * A calculation is frozen once its experiment leaves draft: it is the record
 * of what the experiment was planned with. Changing it, or what it wrote to
 * the experiment, takes the same permission as editing the experiment.
 */
export function assertCanEditLinkedCalculation(
  context: ReqContext,
  experiment: Pick<ExperimentInterface, "status" | "project">,
) {
  if (!context.permissions.canUpdateExperiment(experiment, {})) {
    context.permissions.throwPermissionError();
  }
  if (experiment.status !== "draft") {
    throw new InvalidStatusError(
      "This Power Calculation can no longer be changed because its experiment has started",
      experiment.status,
      ["draft"],
    );
  }
}
