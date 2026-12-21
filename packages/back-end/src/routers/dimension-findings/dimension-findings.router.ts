import express from "express";
import { z } from "zod";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawController from "./dimension-findings.controller";

const router = express.Router();
const controller = wrapController(rawController);

router.get(
  "/experiment/:id/dimension-findings/:snapshotId",
  validateRequestMiddleware({
    params: z.object({ id: z.string(), snapshotId: z.string() }).strict(),
  }),
  controller.getDimensionFindings,
);

export { router as dimensionFindingsRouter };
