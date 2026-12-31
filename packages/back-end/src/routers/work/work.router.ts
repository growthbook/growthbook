import express from "express";
import { z } from "zod";
import { notificationEntitySchema, reviewerRefSchema } from "shared/validators";
import { requireNotificationCenter } from "back-end/src/middleware/requireNotificationCenter";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawWorkController from "./work.controller";

const router = express.Router();

const workController = wrapController(rawWorkController);

router.use(requireNotificationCenter);

const workRef = z
  .object({
    source: z.string(),
    subject: notificationEntitySchema,
    recipient: reviewerRefSchema,
  })
  .strict();

router.get("/", workController.getWork);

router.get("/dismissed", workController.getDismissedWork);

router.post(
  "/dismiss",
  validateRequestMiddleware({ body: workRef }),
  workController.postDismiss,
);

router.post(
  "/restore",
  validateRequestMiddleware({ body: workRef }),
  workController.postRestore,
);

export { router as workRouter };
