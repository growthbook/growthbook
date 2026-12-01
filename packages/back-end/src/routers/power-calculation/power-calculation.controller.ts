import type { Response } from "express";
import {
  CreatePowerCalculationBody,
  PowerCalculationInterface,
  PowerCalculationResponse,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import { ReqContext } from "back-end/types/request";
import { getContextFromReq } from "back-end/src/services/organizations";
import { computePowerCalculation } from "back-end/src/services/power";
import {
  buildPowerCalculationSettings,
  cancelPowerCalculation,
  finalizePowerCalculation,
  runPowerCalculation,
} from "back-end/src/services/powerCalculations";
import { AuthRequest } from "back-end/src/types/AuthRequest";

type ResponseBody = { status: 200 } & PowerCalculationResponse;

// Queried populations are a Pro feature; entering every value by hand is not.
function assertCanUsePopulation(
  context: ReqContext,
  population: PowerCalculationInterface["population"],
) {
  if (
    population.type !== "manual" &&
    !context.hasPremiumFeature("historical-power")
  ) {
    context.throwPlanDoesNotAllowError(
      "Query-based power calculations are a Pro feature",
    );
  }
}

async function getResponseBody(
  calc: PowerCalculationInterface,
): Promise<ResponseBody> {
  return {
    status: 200,
    powerCalculation: calc,
    results: computePowerCalculation(calc),
    syncStatus: null,
  };
}

async function getCalculationOrThrow(context: ReqContext, id: string) {
  const calc = await context.models.powerCalculations.getById(id);
  if (!calc) {
    return context.throwNotFoundError("Power Calculation not found");
  }
  return calc;
}

// Applies a create or update body to a calculation that already exists.
async function applyUpdate(
  context: ReqContext,
  existing: PowerCalculationInterface,
  body: CreatePowerCalculationBody | UpdatePowerCalculationBody,
): Promise<PowerCalculationInterface> {
  const { settings, needsRun, metricMap, factTableMap } =
    await buildPowerCalculationSettings(context, { body, existing });
  assertCanUsePopulation(context, settings.population);

  // Stop the queries of a run this update replaces.
  if (needsRun && existing.status === "running") {
    existing = await cancelPowerCalculation(context, existing);
  }

  const updated = await context.models.powerCalculations.update(existing, {
    ...settings,
    project: settings.project,
    datasourceId: settings.datasourceId,
  });

  if (needsRun || settings.population.type === "manual") {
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

  if (body.experimentId) {
    context.throwBadRequestError(
      "Linking a Power Calculation to an experiment is not supported yet",
    );
  }

  const { settings, metricMap, factTableMap } =
    await buildPowerCalculationSettings(context, { body });
  assertCanUsePopulation(context, settings.population);

  const created = await context.models.powerCalculations.create({
    ...settings,
    status: "running",
  });

  const calc = await runPowerCalculation(context, created, {
    metricMap,
    factTableMap,
  });
  res.status(200).json(await getResponseBody(calc));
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
    .json(await getResponseBody(await finalizePowerCalculation(context, calc)));
};

export const putPowerCalculation = async (
  req: AuthRequest<UpdatePowerCalculationBody, { id: string }>,
  res: Response<ResponseBody>,
) => {
  const context = getContextFromReq(req);
  const existing = await getCalculationOrThrow(context, req.params.id);

  const calc = await applyUpdate(context, existing, req.body);
  res.status(200).json(await getResponseBody(calc));
};

export const deletePowerCalculation = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{ status: 200 }>,
) => {
  const context = getContextFromReq(req);
  const calc = await getCalculationOrThrow(context, req.params.id);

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
  let calc = await getCalculationOrThrow(context, req.params.id);
  assertCanUsePopulation(context, calc.population);

  if (calc.status === "running") {
    calc = await cancelPowerCalculation(context, calc);
  }
  calc = await runPowerCalculation(context, calc);
  res.status(200).json(await getResponseBody(calc));
};

export const postPowerCalculationCancel = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<ResponseBody>,
) => {
  const context = getContextFromReq(req);
  const calc = await getCalculationOrThrow(context, req.params.id);

  res
    .status(200)
    .json(await getResponseBody(await cancelPowerCalculation(context, calc)));
};
