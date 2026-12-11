import express from "express";
import { z } from "zod";
import { putDimensionConfigBodyValidator } from "shared/validators";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawDimensionConfigController from "./dimensionConfig.controller";

const router = express.Router();

const dimensionConfigController = wrapController(rawDimensionConfigController);

router.put(
  "/datasource/:id/dimension-config",
  validateRequestMiddleware({
    params: z.object({ id: z.string() }).strict(),
    body: putDimensionConfigBodyValidator,
  }),
  dimensionConfigController.putDimensionConfig,
);

export { router as dimensionConfigRouter };
