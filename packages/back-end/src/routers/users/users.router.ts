import express, { Request } from "express";
import rateLimit from "express-rate-limit";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { wrapController } from "back-end/src/routers/wrapController";
import * as usersControllerRaw from "./users.controller";

const router = express.Router();

const usersController = wrapController(usersControllerRaw);

// Every valid response is relayed to an internal Slack channel, and one survey
// is a couple of posts per 90-day cycle, so this is sized for that rather than
// for general API traffic. Per replica: the default MemoryStore isn't shared.
const npsResponseRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req as Request & AuthRequest).userId ?? req.ip ?? "",
  message: { message: "Too many NPS responses, please try again later" },
});

// Each one sends an email from our domain. Per replica, as above.
const verificationEmailRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req as Request & AuthRequest).userId ?? req.ip ?? "",
  message: {
    message: "Too many verification emails. Try again later.",
  },
});

router.get("/", usersController.getUser);
router.post(
  "/verification-email",
  verificationEmailRateLimit,
  usersController.postVerificationEmail,
);
router.put("/name", usersController.putUserName);
router.post(
  "/nps-response",
  npsResponseRateLimit,
  usersController.postNpsResponse,
);
router.post("/watch/:type/:id", usersController.postWatchItem);
router.post("/unwatch/:type/:id", usersController.postUnwatchItem);
router.get("/getRecommendedOrgs", usersController.getRecommendedOrgs);
router.get("/history", usersController.getHistoryByUser);

export { router as usersRouter };
