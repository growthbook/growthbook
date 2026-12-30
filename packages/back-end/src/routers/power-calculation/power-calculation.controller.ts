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
import { ReqContext } from "back-end/types/request";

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

const respondWith =
  (
    action: (
      context: ReqContext,
      id: string,
    ) => Promise<PowerCalculationResponse>,
  ) =>
  async (req: IdRequest, res: Response<ResponseBody>) => {
    const response = await action(getContextFromReq(req), req.params.id);
    res.status(200).json({ status: 200, ...response });
  };

export const getPowerCalculation = respondWith(
  powerCalculations.getPowerCalculationResponse,
);
export const postPowerCalculationRefresh = respondWith(
  powerCalculations.refreshPowerCalculation,
);
export const postPowerCalculationCancel = respondWith(
  powerCalculations.cancelPowerCalculationRun,
);
export const postPowerCalculationAttach = respondWith(
  powerCalculations.attachPowerCalculation,
);
export const postPowerCalculationDetach = respondWith(
  powerCalculations.detachPowerCalculation,
);
