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

// Queried populations are a Pro feature; entering every value by hand is not.
// The in-experiment flow is Pro as a whole.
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

// The experiment a calculation belongs to, read as it is stored now.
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
      // The experiment is gone or can no longer be read. The calculation is
      // still returned, without a comparison against it.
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

// A goal metric removed from a draft experiment drops out of the calculation
// as shown: its data is still stored, so nothing needs to be queried, and the
// next save stores the calculation without it (settings always resolve to the
// experiment's current goal metrics). Once the experiment has started the
// calculation is the frozen plan and is shown whole.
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

// The calculation's experiment, checked to still be a draft the user can edit.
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
  // Manual values need no measurement; a calculation that has never
  // finished a run has nothing to keep the metrics apart by.
  if (calc.population.type === "manual" || !calc.measured) return metrics;
  const measured = calc.measured.metrics;
  return Object.fromEntries(
    Object.entries(metrics).filter(([id]) => id in measured),
  );
}

// Applies a create or update body to a calculation that already exists.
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
  // The body is merged into the stored settings, so it is resolved against
  // the calculation as it is at write time: two saves in flight (the rail
  // saves each field on blur) must not both start from the same copy, and
  // whether the change needs new queries is decided from the same copy the
  // write lands on. When it does, the write itself takes the calculation out
  // of the previous run (status running, no PopulationData, a new run id),
  // so that run's results can no longer complete it, before its queries are
  // stopped below.
  //
  // Queries run only when the request is about the population (the setup
  // form, which sends one) or is an explicit refresh. A settings save never
  // starts warehouse queries, even when it leaves the calculation out of
  // date (a goal metric not yet measured): that is reported as out of sync
  // and the user runs it when ready.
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
        // Without a run, a goal metric the queries have never measured is
        // left out rather than stored with no values: the sync status then
        // reports it as missing, with a re-run as the fix.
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
  // Settings-only change: the stored measurements still apply, and results
  // are recomputed from them when the response is built.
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

  // An experiment has at most one calculation: posting again replaces it.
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
    // Lost a race with another request creating this experiment's
    // calculation: update the one that won.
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

  // Covers a completion this process never saw, e.g. after a restart.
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
  // A `powered` end follows this analysis and is not valid without it.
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

// Re-runs the population queries with the current settings. Also the way out
// when a run is stuck, e.g. its queries were lost in a restart.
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

  // An empty update picks up the experiment's current goal metrics and the
  // current stats settings before the queries run again.
  const calc = await applyUpdate(
    context,
    existing,
    {},
    { experimentContext, metricMap, forceRun: true },
  );
  res.status(200).json(await getResponseBody(context, calc, experimentContext));
};

// Always allowed, including after the experiment has started, so a running
// query can be stopped.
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

// Writes the calculation's effect sizes to the experiment as target MDEs.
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

// An experiment write like any other: the org's validation hooks run first
// and the change is audited. The caller has already checked edit permission.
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

// What Attach wrote to the experiment, kept on the calculation. Its authority
// is the experiment edit the caller was just allowed, so the calculation's own
// permission (which also needs runQueries) is not asked again: otherwise an
// experiment editor without query rights would change the experiment and
// then fail to record it.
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
