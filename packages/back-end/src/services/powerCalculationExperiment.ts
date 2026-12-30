import { DEFAULT_TARGET_MDE } from "shared/constants";
import {
  ExperimentMetricInterface,
  expandMetricGroups,
} from "shared/experiments";
import { PowerSyncExperiment } from "shared/power";
import {
  findExperimentExposureQuery,
  hasPendingScheduledStart,
  resolveAnalysisIdentifierType,
} from "shared/util";
import { DataSourceInterface } from "shared/types/datasource";
import { ExperimentInterface } from "shared/types/experiment";
import {
  PowerCalculationAccess,
  PowerCalculationInterface,
} from "shared/types/power-calculation";
import { ReqContext } from "back-end/types/request";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { isPowerCalculationMetric } from "back-end/src/services/power";
import { InvalidStatusError } from "back-end/src/util/errors";

export type PowerCalculationExperimentContext = {
  experiment: ExperimentInterface;
  datasource: DataSourceInterface | null;
  sync: PowerSyncExperiment;
  defaultEffectSizes: Record<string, number>;
};

const isStandardExperiment = (experiment: ExperimentInterface) =>
  experiment.type !== "multi-armed-bandit" && experiment.type !== "holdout";

export async function findPowerCalculationExperimentContext(
  context: ReqContext,
  experimentId: string,
  metricMap: Map<string, ExperimentMetricInterface>,
): Promise<PowerCalculationExperimentContext | null> {
  const experiment = await getExperimentById(context, experimentId);
  if (!experiment || !isStandardExperiment(experiment)) return null;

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
    datasource,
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

export async function getPowerCalculationExperimentContext(
  context: ReqContext,
  experimentId: string,
  metricMap: Map<string, ExperimentMetricInterface>,
): Promise<PowerCalculationExperimentContext> {
  const found = await findPowerCalculationExperimentContext(
    context,
    experimentId,
    metricMap,
  );
  if (found) return found;
  if (await getExperimentById(context, experimentId)) {
    return context.throwBadRequestError(
      "Power analysis is only available for standard experiments.",
    );
  }
  return context.throwNotFoundError("Experiment not found");
}

type Block =
  | { kind: "permission" | "plan" | "unavailable"; message: string }
  | { kind: "status"; message: string; status: ExperimentInterface["status"] };

type AccessBlocks = { [K in keyof PowerCalculationAccess]: Block | null };

const NO_BLOCKS: AccessBlocks = {
  editBlockedReason: null,
  calculateBlockedReason: null,
  queriesBlockedReason: null,
  removeBlockedReason: null,
};

const LINKED_PLAN_BLOCK: Block = {
  kind: "plan",
  message: "Power analysis in an experiment is a Pro feature.",
};

const unavailable = (message: string): Block => ({
  kind: "unavailable",
  message,
});

function getEditBlock(
  context: ReqContext,
  experiment: ExperimentInterface,
  hasCalculation: boolean,
): Block | null {
  if (!context.permissions.canUpdateExperiment(experiment, {})) {
    return {
      kind: "permission",
      message: "You do not have permission to edit this experiment.",
    };
  }
  if (experiment.status !== "draft") {
    return {
      kind: "status",
      status: experiment.status,
      message: hasCalculation
        ? "This power analysis can no longer be changed because its experiment has started."
        : "A power analysis can only be added before the experiment starts.",
    };
  }
  if (hasPendingScheduledStart(experiment)) {
    return unavailable(
      "This experiment is scheduled to start. Unschedule the start to change its power analysis.",
    );
  }
  return null;
}

function getCalculateBlock(
  hasPlan: boolean,
  { experiment, sync }: PowerCalculationExperimentContext,
): Block | null {
  if (!hasPlan) return LINKED_PLAN_BLOCK;
  if (experiment.isClusterExperiment) {
    return unavailable(
      "Power analysis is unavailable for cluster experiments.",
    );
  }
  if (!experiment.datasource) {
    return unavailable(
      "Select a Data Source for the experiment to estimate how long it needs to run.",
    );
  }
  if (sync.goalMetricIds.length) return null;
  return unavailable(
    experiment.goalMetrics?.length
      ? "None of this experiment's goal metrics can be used for power analysis. Quantile metrics and metrics from another Data Source are not supported."
      : "Add goal metrics to the experiment to estimate how long it needs to run.",
  );
}

function getQueriesBlock(
  context: ReqContext,
  hasPlan: boolean,
  datasource: DataSourceInterface | null,
): Block | null {
  if (!hasPlan) return LINKED_PLAN_BLOCK;
  if (
    datasource &&
    !context.permissions.canRunPopulationDataQueries(datasource)
  ) {
    return {
      kind: "permission",
      message:
        "You do not have permission to run queries on this experiment's Data Source.",
    };
  }
  return null;
}

function getRemoveBlock(experiment: ExperimentInterface): Block | null {
  return experiment.statusUpdateSchedule?.endCondition?.type === "powered"
    ? unavailable(
        "This experiment ends when fully powered. Change how it ends before removing the power analysis.",
      )
    : null;
}

function getExperimentAccessBlocks(
  context: ReqContext,
  experimentContext: PowerCalculationExperimentContext,
  hasCalculation: boolean,
): AccessBlocks {
  const hasPlan = context.hasPremiumFeature("historical-power");
  return {
    editBlockedReason: getEditBlock(
      context,
      experimentContext.experiment,
      hasCalculation,
    ),
    calculateBlockedReason: getCalculateBlock(hasPlan, experimentContext),
    queriesBlockedReason: getQueriesBlock(
      context,
      hasPlan,
      experimentContext.datasource,
    ),
    removeBlockedReason: getRemoveBlock(experimentContext.experiment),
  };
}

async function getStandaloneAccessBlocks(
  context: ReqContext,
  calc: Pick<PowerCalculationInterface, "datasourceId" | "project">,
): Promise<AccessBlocks> {
  const datasource = calc.datasourceId
    ? await getDataSourceById(context, calc.datasourceId)
    : null;
  const mayRunQueries = context.permissions.canRunPopulationDataQueries({
    projects: datasource
      ? datasource.projects || []
      : calc.project
        ? [calc.project]
        : [],
  });
  return {
    ...NO_BLOCKS,
    editBlockedReason: mayRunQueries
      ? null
      : {
          kind: "permission",
          message: "You do not have permission to change this power analysis.",
        },
    queriesBlockedReason: !context.hasPremiumFeature("historical-power")
      ? {
          kind: "plan",
          message: "Query-based power analysis is a Pro feature.",
        }
      : mayRunQueries
        ? null
        : {
            kind: "permission",
            message:
              "You do not have permission to run queries on this Data Source.",
          },
  };
}

export async function getPowerCalculationAccessBlocks(
  context: ReqContext,
  {
    calc,
    experimentContext,
  }: {
    calc: Pick<PowerCalculationInterface, "datasourceId" | "project"> | null;
    experimentContext: PowerCalculationExperimentContext | null;
  },
): Promise<AccessBlocks> {
  if (experimentContext) {
    return getExperimentAccessBlocks(context, experimentContext, !!calc);
  }
  return calc ? getStandaloneAccessBlocks(context, calc) : NO_BLOCKS;
}

export async function getPowerCalculationAccess(
  ...args: Parameters<typeof getPowerCalculationAccessBlocks>
): Promise<PowerCalculationAccess> {
  const blocks = await getPowerCalculationAccessBlocks(...args);
  return {
    editBlockedReason: blocks.editBlockedReason?.message ?? null,
    calculateBlockedReason: blocks.calculateBlockedReason?.message ?? null,
    queriesBlockedReason: blocks.queriesBlockedReason?.message ?? null,
    removeBlockedReason: blocks.removeBlockedReason?.message ?? null,
  };
}

export async function assertLinkedExperimentEditable(
  context: ReqContext,
  experimentId: string,
): Promise<void> {
  const experiment = await getExperimentById(context, experimentId);
  if (!experiment) return context.throwNotFoundError("Experiment not found");
  throwIfBlocked(context, getEditBlock(context, experiment, true));
}

export function throwIfBlocked(context: ReqContext, block: Block | null) {
  if (!block) return;
  switch (block.kind) {
    case "permission":
      return context.permissions.throwPermissionError(block.message);
    case "plan":
      return context.throwPlanDoesNotAllowError(block.message);
    case "status":
      throw new InvalidStatusError(block.message, block.status, ["draft"]);
    case "unavailable":
      return context.throwBadRequestError(block.message);
  }
}
