import { randomUUID } from "crypto";
import type { Response } from "express";
import {
  CreatePowerCalculationBody,
  PowerCalculationInterface,
  PowerCalculationResponse,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import {
  getAttachedTargetMDEOverrides,
  getAttachedTargetMDEs,
  getDetachedTargetMDEOverrides,
  getPowerSyncStatus,
} from "shared/power";
import { ExperimentMetricInterface } from "shared/experiments";
import type { ExperimentInterface } from "shared/types/experiment";
import { ReqContext } from "back-end/types/request";
import { updateExperiment } from "back-end/src/models/ExperimentModel";
import { validateExperimentChange } from "back-end/src/services/experimentChanges/changeExperimentStatus";
import { auditDetailsUpdate } from "back-end/src/services/audit";
import type { FactTableMap } from "back-end/src/models/FactTableModel";
import { getMetricMap } from "back-end/src/models/MetricModel";
import { POWER_CALCULATION_EXPERIMENT_INDEX } from "back-end/src/models/PowerCalculationModel";
import {
  assertCanEditLinkedCalculation,
  assertNotClusterExperiment,
  getPowerCalculationExperimentContext,
  PowerCalculationExperimentContext,
} from "back-end/src/services/powerCalculationExperiment";
import { isDuplicateKeyErrorForIndex } from "back-end/src/util/mongo.util";
import { getContextFromReq } from "back-end/src/services/organizations";
import { computePowerCalculation } from "back-end/src/services/power";
import {
  buildPowerCalculationSettings,
  cancelPopulationDataQueries,
  cancelPowerCalculation,
  finalizePowerCalculation,
  runPowerCalculation,
} from "back-end/src/services/powerCalculations";
import { AuthRequest } from "back-end/src/types/AuthRequest";

type ResponseBody = { status: 200 } & PowerCalculationResponse;

function assertCanUsePopulation(
  context: ReqContext,
  population: PowerCalculationInterface["population"],
  experimentId?: string,
) {
  if (
    (population.type !== "manual" || experimentId) &&
    !context.hasPremiumFeature("historical-power")
  ) {
    context.throwPlanDoesNotAllowError(
      "Query-based power calculations are a Pro feature",
    );
  }
}

async function getExperimentContext(
  context: ReqContext,
  experimentId: string | undefined,
  metricMap: Map<string, ExperimentMetricInterface>,
): Promise<PowerCalculationExperimentContext | undefined> {
  if (!experimentId) return undefined;
  return getPowerCalculationExperimentContext(context, experimentId, metricMap);
}

async function getResponseBody(
  context: ReqContext,
  calc: PowerCalculationInterface,
  experimentContext?: PowerCalculationExperimentContext,
): Promise<ResponseBody> {
  let linked = experimentContext;
  if (!linked && calc.experimentId) {
    try {
      linked = await getExperimentContext(
        context,
        calc.experimentId,
        await getMetricMap(context),
      );
    } catch (e) {
      linked = undefined;
    }
  }
  const shown = withCurrentGoalMetrics(calc, linked);
  return {
    status: 200,
    powerCalculation: shown,
    results: computePowerCalculation(shown),
    syncStatus: linked ? getPowerSyncStatus(shown, linked.sync) : null,
  };
}

function withCurrentGoalMetrics(
  calc: PowerCalculationInterface,
  linked?: PowerCalculationExperimentContext,
): PowerCalculationInterface {
  if (!linked || linked.experiment.status !== "draft") return calc;
  const goalMetricIds = linked.sync.goalMetricIds;
  if (Object.keys(calc.metrics).every((id) => goalMetricIds.includes(id))) {
    return calc;
  }
  const keep = <T>(record: Record<string, T> | undefined) =>
    Object.fromEntries(
      Object.entries(record ?? {}).filter(([id]) => goalMetricIds.includes(id)),
    );
  const { metrics: overrideMetrics, ...overrides } = calc.overrides;
  const keptOverrideMetrics = keep(overrideMetrics);
  return {
    ...calc,
    metrics: keep(calc.metrics),
    overrides: {
      ...overrides,
      ...(Object.keys(keptOverrideMetrics).length
        ? { metrics: keptOverrideMetrics }
        : {}),
    },
  };
}

async function loadEditableContext(
  context: ReqContext,
  calc: PowerCalculationInterface,
) {
  const metricMap = await getMetricMap(context);
  const experimentContext = await getExperimentContext(
    context,
    calc.experimentId,
    metricMap,
  );
  if (experimentContext) {
    assertCanEditLinkedCalculation(context, experimentContext.experiment);
  }
  return { metricMap, experimentContext };
}

async function getCalculationOrThrow(context: ReqContext, id: string) {
  const calc = await context.models.powerCalculations.getById(id);
  if (!calc) {
    return context.throwNotFoundError("Power Calculation not found");
  }
  return calc;
}

function withMeasuredMetricsOnly(
  metrics: PowerCalculationInterface["metrics"],
  calc: Pick<PowerCalculationInterface, "population" | "measured">,
): PowerCalculationInterface["metrics"] {
  if (calc.population.type === "manual" || !calc.measured) return metrics;
  const measured = calc.measured.metrics;
  return Object.fromEntries(
    Object.entries(metrics).filter(([id]) => id in measured),
  );
}

async function applyUpdate(
  context: ReqContext,
  existing: PowerCalculationInterface,
  body: CreatePowerCalculationBody | UpdatePowerCalculationBody,
  {
    experimentContext,
    metricMap,
    forceRun = false,
  }: {
    experimentContext?: PowerCalculationExperimentContext;
    metricMap: Map<string, ExperimentMetricInterface>;
    forceRun?: boolean;
  },
): Promise<PowerCalculationInterface> {
  // Resolved inside the write so concurrent saves merge against the stored copy.
  let run = forceRun;
  let factTableMap: FactTableMap | undefined;
  let replacedRun: string | undefined;
  const updated = await context.models.powerCalculations.updateWithCas(
    existing.id,
    [
      "population",
      "metrics",
      "variationWeights",
      "coverage",
      "overrides",
      "statsEngineSettings",
      "alpha",
      "status",
      "runId",
      "populationDataId",
    ],
    async (fresh) => {
      const built = await buildPowerCalculationSettings(context, {
        body,
        existing: fresh,
        experimentContext,
        metricMap,
      });
      assertCanUsePopulation(
        context,
        built.settings.population,
        fresh.experimentId,
      );
      run = forceRun || (built.needsRun && body.population !== undefined);
      factTableMap = built.factTableMap;
      replacedRun =
        run && fresh.status === "running" ? fresh.populationDataId : undefined;
      return {
        ...built.settings,
        metrics: run
          ? built.settings.metrics
          : withMeasuredMetricsOnly(built.settings.metrics, fresh),
        project: built.settings.project,
        datasourceId: built.settings.datasourceId,
        ...(run
          ? {
              status: "running",
              error: undefined,
              runId: randomUUID(),
              populationDataId: undefined,
            }
          : {}),
      };
    },
  );
  if (!updated) {
    return context.throwNotFoundError("Power Calculation not found");
  }

  if (replacedRun) {
    await cancelPopulationDataQueries(context, replacedRun);
  }
  if (run || updated.population.type === "manual") {
    return runPowerCalculation(context, updated, { metricMap, factTableMap });
  }
  return updated;
}

export const postPowerCalculation = async (
  req: AuthRequest<CreatePowerCalculationBody>,
  res: Response<ResponseBody>,
) => {
  const context = getContextFromReq(req);
  const body = req.body;

  const metricMap = await getMetricMap(context);
  const experimentContext = await getExperimentContext(
    context,
    body.experimentId,
    metricMap,
  );
  if (experimentContext) {
    assertCanEditLinkedCalculation(context, experimentContext.experiment);
    assertNotClusterExperiment(context, experimentContext.experiment);
  }

  const existing = body.experimentId
    ? await context.models.powerCalculations.getByExperimentId(
        body.experimentId,
      )
    : null;
  if (existing) {
    const calc = await applyUpdate(context, existing, body, {
      experimentContext,
      metricMap,
    });
    return res
      .status(200)
      .json(await getResponseBody(context, calc, experimentContext));
  }

  const { settings, factTableMap } = await buildPowerCalculationSettings(
    context,
    { body, experimentContext, metricMap },
  );
  assertCanUsePopulation(context, settings.population, body.experimentId);

  let calc: PowerCalculationInterface;
  try {
    const created = await context.models.powerCalculations.create({
      ...settings,
      ...(body.experimentId ? { experimentId: body.experimentId } : {}),
      status: "running",
      runId: randomUUID(),
    });
    calc = await runPowerCalculation(context, created, {
      metricMap,
      factTableMap,
    });
  } catch (e) {
    const winner =
      body.experimentId &&
      isDuplicateKeyErrorForIndex(e, POWER_CALCULATION_EXPERIMENT_INDEX)
        ? await context.models.powerCalculations.getByExperimentId(
            body.experimentId,
          )
        : null;
    if (!winner) throw e;
    calc = await applyUpdate(context, winner, body, {
      experimentContext,
      metricMap,
    });
  }

  res.status(200).json(await getResponseBody(context, calc, experimentContext));
};

export const getPowerCalculationByExperiment = async (
  req: AuthRequest<null, Record<string, never>, { experimentId: string }>,
  res: Response<
    | ResponseBody
    | { status: 200; powerCalculation: null; results: null; syncStatus: null }
  >,
) => {
  const context = getContextFromReq(req);
  const calc = await context.models.powerCalculations.getByExperimentId(
    req.query.experimentId,
  );
  if (!calc) {
    return res.status(200).json({
      status: 200,
      powerCalculation: null,
      results: null,
      syncStatus: null,
    });
  }

  res
    .status(200)
    .json(
      await getResponseBody(
        context,
        await finalizePowerCalculation(context, calc),
      ),
    );
};

export const getPowerCalculation = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<ResponseBody>,
) => {
  const context = getContextFromReq(req);
  const calc = await getCalculationOrThrow(context, req.params.id);

  res
    .status(200)
    .json(
      await getResponseBody(
        context,
        await finalizePowerCalculation(context, calc),
      ),
    );
};

export const putPowerCalculation = async (
  req: AuthRequest<UpdatePowerCalculationBody, { id: string }>,
  res: Response<ResponseBody>,
) => {
  const context = getContextFromReq(req);
  const existing = await getCalculationOrThrow(context, req.params.id);
  const { metricMap, experimentContext } = await loadEditableContext(
    context,
    existing,
  );

  const calc = await applyUpdate(context, existing, req.body, {
    experimentContext,
    metricMap,
  });
  res.status(200).json(await getResponseBody(context, calc, experimentContext));
};

export const deletePowerCalculation = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{ status: 200 }>,
) => {
  const context = getContextFromReq(req);
  const calc = await getCalculationOrThrow(context, req.params.id);
  const { experimentContext } = await loadEditableContext(context, calc);
  if (
    experimentContext?.experiment.statusUpdateSchedule?.endCondition?.type ===
    "powered"
  ) {
    return context.throwBadRequestError(
      "This experiment ends when fully powered. Change how it ends before removing the power analysis.",
    );
  }

  await cancelPowerCalculation(context, calc);
  await context.models.powerCalculations.deleteById(calc.id);
  res.status(200).json({ status: 200 });
};

export const postPowerCalculationRefresh = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<ResponseBody>,
) => {
  const context = getContextFromReq(req);
  const existing = await getCalculationOrThrow(context, req.params.id);
  const { metricMap, experimentContext } = await loadEditableContext(
    context,
    existing,
  );
  if (experimentContext) {
    assertNotClusterExperiment(context, experimentContext.experiment);
  }

  const calc = await applyUpdate(
    context,
    existing,
    {},
    { experimentContext, metricMap, forceRun: true },
  );
  res.status(200).json(await getResponseBody(context, calc, experimentContext));
};

export const postPowerCalculationCancel = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<ResponseBody>,
) => {
  const context = getContextFromReq(req);
  const calc = await getCalculationOrThrow(context, req.params.id);

  res
    .status(200)
    .json(
      await getResponseBody(
        context,
        await cancelPowerCalculation(context, calc),
      ),
    );
};

export const postPowerCalculationAttach = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<ResponseBody>,
) => {
  const context = getContextFromReq(req);
  const calc = await getCalculationOrThrow(context, req.params.id);
  const { experimentContext } = await loadEditableContext(context, calc);
  if (!experimentContext) {
    return context.throwBadRequestError(
      "This Power Calculation is not linked to an experiment",
    );
  }

  assertNotClusterExperiment(context, experimentContext.experiment);
  const { experiment, sync } = experimentContext;
  await writeExperimentTargetMDEs(req, context, experiment, {
    decisionFrameworkSettings: {
      ...experiment.decisionFrameworkSettings,
      decisionFrameworkMetricOverrides: getAttachedTargetMDEOverrides(
        calc,
        sync,
      ),
    },
  });
  const attached = await recordAttachment(context, calc, {
    attachedTargetMDEs: getAttachedTargetMDEs(calc, sync),
  });
  res.status(200).json(await getResponseBody(context, attached));
};

async function writeExperimentTargetMDEs(
  req: AuthRequest<null, { id: string }>,
  context: ReqContext,
  experiment: ExperimentInterface,
  changes: Pick<ExperimentInterface, "decisionFrameworkSettings">,
) {
  await validateExperimentChange({ context, experiment, changes });
  const updated = await updateExperiment({ context, experiment, changes });
  await req.audit({
    event: "experiment.update",
    entity: { object: "experiment", id: experiment.id },
    details: auditDetailsUpdate(experiment, updated),
  });
}

// Authorized by the experiment edit above; the calculation's own permission also needs runQueries.
function recordAttachment(
  context: ReqContext,
  calc: PowerCalculationInterface,
  changes: Pick<PowerCalculationInterface, "attachedTargetMDEs">,
) {
  return context.models.powerCalculations.dangerousUpdateBypassPermission(
    calc,
    changes,
  );
}

export const postPowerCalculationDetach = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<ResponseBody>,
) => {
  const context = getContextFromReq(req);
  const calc = await getCalculationOrThrow(context, req.params.id);
  const { experimentContext } = await loadEditableContext(context, calc);
  if (!experimentContext) {
    return context.throwBadRequestError(
      "This Power Calculation is not linked to an experiment",
    );
  }

  const { experiment, sync } = experimentContext;
  await writeExperimentTargetMDEs(req, context, experiment, {
    decisionFrameworkSettings: {
      ...experiment.decisionFrameworkSettings,
      decisionFrameworkMetricOverrides: getDetachedTargetMDEOverrides(
        calc,
        sync.targetMDEOverrides,
      ),
    },
  });
  const detached = await recordAttachment(context, calc, {
    attachedTargetMDEs: undefined,
  });
  res.status(200).json(await getResponseBody(context, detached));
};
