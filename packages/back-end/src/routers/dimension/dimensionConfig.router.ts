import express from "express";
import { z } from "zod";
import {
  getDimensionValuesQueryValidator,
  postDimensionValuesRefreshBodyValidator,
  putDimensionConfigBodyValidator,
  putDimensionValuesBodyValidator,
  putPostStratificationBodyValidator,
} from "shared/validators";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawDimensionConfigController from "./dimensionConfig.controller";

const router = express.Router();

const dimensionConfigController = wrapController(rawDimensionConfigController);

const params = z.object({ id: z.string() }).strict();

router.put(
  "/datasource/:id/dimension-config",
  validateRequestMiddleware({
    params,
    body: putDimensionConfigBodyValidator,
  }),
  dimensionConfigController.putDimensionConfig,
);

router.put(
  "/datasource/:id/post-stratification",
  validateRequestMiddleware({
    params,
    body: putPostStratificationBodyValidator,
  }),
  dimensionConfigController.putPostStratification,
);

router.get(
  "/datasource/:id/dimension-values",
  validateRequestMiddleware({
    params,
    query: getDimensionValuesQueryValidator,
  }),
  dimensionConfigController.getDimensionValuesForDataSource,
);

router.put(
  "/datasource/:id/dimension-values",
  validateRequestMiddleware({
    params,
    body: putDimensionValuesBodyValidator,
  }),
  dimensionConfigController.putDimensionValues,
);

router.post(
  "/datasource/:id/dimension-values/refresh",
  validateRequestMiddleware({
    params,
    body: postDimensionValuesRefreshBodyValidator,
  }),
  dimensionConfigController.postDimensionValuesRefresh,
);

router.post(
  "/datasource/:id/dimension-values/cancel",
  validateRequestMiddleware({
    params,
    body: postDimensionValuesRefreshBodyValidator,
  }),
  dimensionConfigController.postDimensionValuesCancel,
);

export { router as dimensionConfigRouter };
