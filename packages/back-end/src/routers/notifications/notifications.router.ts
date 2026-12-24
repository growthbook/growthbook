import express from "express";
import { z } from "zod";
import {
  notificationEntitySchema,
  notificationTypeSchema,
  putUserNotificationSettingsBody,
  putWatchLevelBody,
  watchedEntityTypeSchema,
} from "shared/validators";
import { requireNotificationCenter } from "back-end/src/middleware/requireNotificationCenter";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import { listNotificationsQuery } from "./notifications.validators";
import * as rawNotificationsController from "./notifications.controller";

const router = express.Router();

const notificationsController = wrapController(rawNotificationsController);

router.use(requireNotificationCenter);

router.get(
  "/",
  validateRequestMiddleware({ query: listNotificationsQuery }),
  notificationsController.getNotifications,
);

router.get("/badge", notificationsController.getBadge);

router.post(
  "/read-all",
  validateRequestMiddleware({
    body: z.object({ important: z.boolean() }).strict(),
  }),
  notificationsController.postReadAll,
);

// Viewing what notifications are about resolves them; with a type, only that
// kind of news about it.
router.post(
  "/resolve",
  validateRequestMiddleware({
    body: z
      .object({
        entity: notificationEntitySchema,
        type: notificationTypeSchema.optional(),
      })
      .strict(),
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

router.get(
  "/watching/:type/:id",
  validateRequestMiddleware({
    params: z
      .object({ type: watchedEntityTypeSchema, id: z.string() })
      .strict(),
  }),
  notificationsController.getWatching,
);

router.put(
  "/watching",
  validateRequestMiddleware({ body: putWatchLevelBody }),
  notificationsController.putWatching,
);

router.get("/settings", notificationsController.getSettings);

router.put(
  "/settings",
  validateRequestMiddleware({ body: putUserNotificationSettingsBody }),
  notificationsController.putSettings,
);

export { router as notificationsRouter };
