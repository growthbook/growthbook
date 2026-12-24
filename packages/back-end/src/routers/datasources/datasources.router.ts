import express from "express";
import { wrapController } from "back-end/src/routers/wrapController";
import * as rawDatasourcesController from "back-end/src/controllers/datasources";

import * as rawTraces from "back-end/src/controllers/nativeTraces";
const router = express.Router();
const traces = wrapController(rawTraces);
router.get("/datasources/:id/trace-health", traces.getTraceHealth);
router.post("/datasources/:id/trace-mapping", traces.setTraceMapping);

const datasourcesController = wrapController(rawDatasourcesController);

router.post(
  "/datasources/event-forwarder/detect-region",
  datasourcesController.postDetectEventForwarderRegion,
);

export { router as datasourcesRouter };
