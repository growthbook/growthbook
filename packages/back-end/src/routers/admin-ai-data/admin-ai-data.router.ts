import express from "express";
import { z } from "zod";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawController from "./admin-ai-data.controller";

const router = express.Router();
const controller = wrapController(rawController);

router.delete(
  "/admin/organization/:orgId/ai-data",
  validateRequestMiddleware({ params: z.object({ orgId: z.string() }) }),
  controller.deleteOrganizationAIData,
);

export { router as adminAIDataRouter };
