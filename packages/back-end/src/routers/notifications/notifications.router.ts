import express from "express";
import { z } from "zod";
import {
  notificationEntitySchema,
  putUserNotificationSettingsBody,
} from "shared/validators";
import { requireNotificationCenter } from "back-end/src/middleware/requireNotificationCenter";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawNotificationsController from "./notifications.controller";

const router = express.Router();

const notificationsController = wrapController(rawNotificationsController);

router.use(requireNotificationCenter);

router.get(
  "/",
  validateRequestMiddleware({
    query: z
      .object({
        cursor: z.string().max(100).optional(),
        limit: z.string().regex(/^\d+$/).optional(),
        // "all" includes read and settled rows.
        view: z.enum(["relevant", "all"]).optional(),
      })
      .strict(),
  }),
  notificationsController.getNotifications,
);

router.get("/badge", notificationsController.getBadge);

router.post("/read-all", notificationsController.postReadAll);

// Viewing what notifications are about resolves the news among them.
router.post(
  "/resolve",
  validateRequestMiddleware({
    body: z.object({ entity: notificationEntitySchema }).strict(),
  }),
  notificationsController.postResolve,
);

router.post(
  "/:id/read",
  validateRequestMiddleware({
    params: z.object({ id: z.string().startsWith("ntf_") }).strict(),
  }),
  notificationsController.postRead,
);

router.get("/settings", notificationsController.getSettings);

router.put(
  "/settings",
  validateRequestMiddleware({ body: putUserNotificationSettingsBody }),
  notificationsController.putSettings,
);

export { router as notificationsRouter };
