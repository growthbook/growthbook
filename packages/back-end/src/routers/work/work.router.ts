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

router.get("/", workController.getWork);

router.post(
  "/dismiss",
  validateRequestMiddleware({
    body: z
      .object({
        source: z.string(),
        subject: notificationEntitySchema,
        recipient: reviewerRefSchema,
      })
      .strict(),
  }),
  workController.postDismiss,
);

export { router as workRouter };
