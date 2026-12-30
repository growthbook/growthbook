import type { Response } from "express";
import {
  CreatePowerCalculationBody,
  ExperimentPowerCalculationResponse,
  PowerCalculationResponse,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import { getContextFromReq } from "back-end/src/services/organizations";
import * as powerCalculations from "back-end/src/services/powerCalculations";
import { AuthRequest } from "back-end/src/types/AuthRequest";

type ResponseBody = { status: 200 } & PowerCalculationResponse;
type IdRequest = AuthRequest<null, { id: string }>;

export const postPowerCalculation = async (
  req: AuthRequest<CreatePowerCalculationBody>,
  res: Response<ResponseBody>,
) => {
  const response = await powerCalculations.createPowerCalculation(
    getContextFromReq(req),
    req.body,
  );
  res.status(200).json({ status: 200, ...response });
};

export const getPowerCalculationByExperiment = async (
  req: AuthRequest<null, Record<string, never>, { experimentId: string }>,
  res: Response<{ status: 200 } & ExperimentPowerCalculationResponse>,
) => {
  const response =
    await powerCalculations.getExperimentPowerCalculationResponse(
      getContextFromReq(req),
      req.query.experimentId,
    );
  res.status(200).json({ status: 200, ...response });
};

export const getPowerCalculation = async (
  req: IdRequest,
  res: Response<ResponseBody>,
) => {
  const response = await powerCalculations.getPowerCalculationResponse(
    getContextFromReq(req),
    req.params.id,
  );
  res.status(200).json({ status: 200, ...response });
};

export const putPowerCalculation = async (
  req: AuthRequest<UpdatePowerCalculationBody, { id: string }>,
  res: Response<ResponseBody>,
) => {
  const response = await powerCalculations.updatePowerCalculation(
    getContextFromReq(req),
    req.params.id,
    req.body,
  );
  res.status(200).json({ status: 200, ...response });
};

export const deletePowerCalculation = async (
  req: AuthRequest<null, { id: string }, { clearTargetMDEs?: "true" }>,
  res: Response<{ status: 200 }>,
) => {
  await powerCalculations.deletePowerCalculation(
    getContextFromReq(req),
    req.params.id,
    {
      clearTargetMDEs: req.query.clearTargetMDEs === "true",
    },
  );
  res.status(200).json({ status: 200 });
};

export const postPowerCalculationRefresh = async (
  req: IdRequest,
  res: Response<ResponseBody>,
) => {
  const response = await powerCalculations.refreshPowerCalculation(
    getContextFromReq(req),
    req.params.id,
  );
  res.status(200).json({ status: 200, ...response });
};

export const postPowerCalculationCancel = async (
  req: IdRequest,
  res: Response<ResponseBody>,
) => {
  const response = await powerCalculations.cancelPowerCalculationRun(
    getContextFromReq(req),
    req.params.id,
  );
  res.status(200).json({ status: 200, ...response });
};

export const postPowerCalculationAttach = async (
  req: IdRequest,
  res: Response<ResponseBody>,
) => {
  const response = await powerCalculations.attachPowerCalculation(
    getContextFromReq(req),
    req.params.id,
  );
  res.status(200).json({ status: 200, ...response });
};

export const postPowerCalculationDetach = async (
  req: IdRequest,
  res: Response<ResponseBody>,
) => {
  const response = await powerCalculations.detachPowerCalculation(
    getContextFromReq(req),
    req.params.id,
  );
  res.status(200).json({ status: 200, ...response });
};
