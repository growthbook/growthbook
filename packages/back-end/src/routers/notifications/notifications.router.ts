import express, { RequestHandler } from "express";
import { z } from "zod";
import { putUserNotificationSettingsBody } from "shared/validators";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { wrapController } from "back-end/src/routers/wrapController";
import { validateRequestMiddleware } from "back-end/src/routers/utils/validateRequestMiddleware";
import * as rawNotificationsController from "./notifications.controller";

const router = express.Router();

const notificationsController = wrapController(rawNotificationsController);

// Every route is behind the flag; off reads as not found.
const requireNotificationCenter: RequestHandler = (req, res, next) => {
  if (!(req as AuthRequest).gb?.getFeatureValue("notification-center", false)) {
    res.status(404).json({ status: 404, message: "Not found" });
    return;
  }
  next();
};
router.use(requireNotificationCenter);

router.get(
  "/",
  validateRequestMiddleware({
    query: z
      .object({
        cursor: z.string().max(100).optional(),
        limit: z.string().regex(/^\d+$/).optional(),
      })
      .strict(),
  }),
  notificationsController.getNotifications,
);

router.get("/badge", notificationsController.getBadge);

router.post("/read-all", notificationsController.postReadAll);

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
