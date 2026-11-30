import { RequestHandler } from "express";
import { AuthRequest } from "back-end/src/types/AuthRequest";

export const requireNotificationCenter: RequestHandler = (req, res, next) => {
  if (!(req as AuthRequest).gb?.getFeatureValue("notification-center", false)) {
    res.status(404).json({ status: 404, message: "Not found" });
    return;
  }
  next();
};
