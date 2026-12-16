import express from "express";
import { wrapController } from "back-end/src/routers/wrapController";
import * as rawController from "./metric-usage.controller";

const router = express.Router();
const controller = wrapController(rawController);

router.get("/metrics/usage", controller.getMetricUsageSummaries);

export { router as metricUsageRouter };
