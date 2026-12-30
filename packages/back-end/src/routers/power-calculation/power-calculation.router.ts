import express from "express";
import { z } from "zod";
import {
  createPowerCalculationBodyValidator,
  updatePowerCalculationBodyValidator,
} from "shared/validators";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawPowerCalculationController from "./power-calculation.controller";

const router = express.Router();

const powerCalculationController = wrapController(
  rawPowerCalculationController,
);

const idParams = z.object({ id: z.string() }).strict();

router.post(
  "/power-calculation",
  validateRequestMiddleware({
    body: createPowerCalculationBodyValidator,
  }),
  powerCalculationController.postPowerCalculation,
);

router.get(
  "/power-calculation",
  validateRequestMiddleware({
    query: z.object({ experimentId: z.string() }).strict(),
  }),
  powerCalculationController.getPowerCalculationByExperiment,
);

router.get(
  "/power-calculation/:id",
  validateRequestMiddleware({ params: idParams }),
  powerCalculationController.getPowerCalculation,
);

router.put(
  "/power-calculation/:id",
  validateRequestMiddleware({
    params: idParams,
    body: updatePowerCalculationBodyValidator,
  }),
  powerCalculationController.putPowerCalculation,
);

router.delete(
  "/power-calculation/:id",
  validateRequestMiddleware({
    params: idParams,
    query: z.object({ clearTargetMDEs: z.literal("true").optional() }).strict(),
  }),
  powerCalculationController.deletePowerCalculation,
);

router.post(
  "/power-calculation/:id/refresh",
  validateRequestMiddleware({ params: idParams }),
  powerCalculationController.postPowerCalculationRefresh,
);

router.post(
  "/power-calculation/:id/cancel",
  validateRequestMiddleware({ params: idParams }),
  powerCalculationController.postPowerCalculationCancel,
);

router.post(
  "/power-calculation/:id/attach",
  validateRequestMiddleware({ params: idParams }),
  powerCalculationController.postPowerCalculationAttach,
);

router.post(
  "/power-calculation/:id/detach",
  validateRequestMiddleware({ params: idParams }),
  powerCalculationController.postPowerCalculationDetach,
);

export { router as powerCalculationRouter };
