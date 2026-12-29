import { DEFAULT_TARGET_MDE } from "shared/constants";
import {
  ExperimentMetricInterface,
  expandMetricGroups,
} from "shared/experiments";
import { PowerSyncExperiment } from "shared/power";
import {
  findExperimentExposureQuery,
  resolveAnalysisIdentifierType,
} from "shared/util";
import { ExperimentInterface } from "shared/types/experiment";
import { ReqContext } from "back-end/types/request";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { isPowerCalculationMetric } from "back-end/src/services/power";
import { InvalidStatusError } from "back-end/src/util/errors";

export type PowerCalculationExperimentContext = {
  experiment: ExperimentInterface;
  sync: PowerSyncExperiment;
  defaultEffectSizes: Record<string, number>;
};

export async function getPowerCalculationExperimentContext(
  context: ReqContext,
  experimentId: string,
  metricMap: Map<string, ExperimentMetricInterface>,
): Promise<PowerCalculationExperimentContext> {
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

  const datasource = experiment.datasource
    ? await getDataSourceById(context, experiment.datasource)
    : null;
  const exposureQuery = findExperimentExposureQuery(datasource, experiment);
  const identifierType = exposureQuery
    ? resolveAnalysisIdentifierType(
        exposureQuery,
        experiment.exposureQueryIdentifierType,
      ) || undefined
    : undefined;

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
      ...(identifierType ? { identifierType } : {}),
    },
    defaultEffectSizes,
  };
}

export function assertNotClusterExperiment(
  context: ReqContext,
  experiment: Pick<ExperimentInterface, "isClusterExperiment">,
) {
  if (experiment.isClusterExperiment) {
    context.throwBadRequestError(
      "Power Calculations are unavailable for cluster experiments",
    );
  }
}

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
