import express from "express";
import { z } from "zod";
import { notificationEntitySchema } from "shared/validators";
import { requireNotificationCenter } from "back-end/src/middleware/requireNotificationCenter";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawWorkController from "./work.controller";

// What the signed-in user owes (see back-end/src/work), and declining it.
const router = express.Router();

const workController = wrapController(rawWorkController);

router.use(requireNotificationCenter);

router.get("/", workController.getWork);

router.post(
  "/dismiss",
  validateRequestMiddleware({
    body: z
      .object({ source: z.string(), subject: notificationEntitySchema })
      .strict(),
  }),
  workController.postDismiss,
);

router.post("/dismiss-all", workController.postDismissAll);

export { router as workRouter };
