import express from "express";
import cors from "cors";
import rateLimit from "express-rate-limit";
import bodyParser from "body-parser";
import { wrapController } from "back-end/src/routers/wrapController";
import { EXPRESS_TRUST_PROXY_OPTS } from "back-end/src/util/secrets";
import * as rawController from "./oauth-as.controller";

const controller = wrapController(rawController);

/** Open CORS for MCP clients (third-party origins). Never mount this as app-wide middleware. */
const openCors = cors({
  origin: "*",
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: false,
});

const urlencoded = bodyParser.urlencoded({ extended: false });
// Matches the 64kb JSON cap app.ts applies to this route.
const registerUrlencoded = bodyParser.urlencoded({
  extended: false,
  limit: "64kb",
});

// Registration needs no credentials, so cap it per IP. A client registers once
// per install, so this is far above real use. Per replica: MemoryStore isn't shared.
const registerRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  // Unset: req.ip may be a shared load balancer. `true`: req.ip is caller-chosen.
  skip: () => !EXPRESS_TRUST_PROXY_OPTS || EXPRESS_TRUST_PROXY_OPTS === true,
  message: {
    error: "too_many_requests",
    error_description: "Too many client registrations. Try again later.",
  },
});

/**
 * Public OAuth AS routes — mount BEFORE auth.middleware.
 * Discovery, DCR, token, revoke.
 * CORS is attached per-route so it cannot leak onto authenticated dashboard APIs.
 */
export const oauthAsPublicRouter = express.Router();

oauthAsPublicRouter.get(
  "/.well-known/oauth-authorization-server",
  openCors,
  controller.getAuthorizationServerMetadataHandler,
);
oauthAsPublicRouter.options("/oauth/register", openCors);
oauthAsPublicRouter.post(
  "/oauth/register",
  openCors,
  registerRateLimit,
  registerUrlencoded,
  controller.postRegister,
);
oauthAsPublicRouter.options("/oauth/token", openCors);
oauthAsPublicRouter.post(
  "/oauth/token",
  openCors,
  urlencoded,
  controller.postToken,
);
oauthAsPublicRouter.options("/oauth/revoke", openCors);
oauthAsPublicRouter.post(
  "/oauth/revoke",
  openCors,
  urlencoded,
  controller.postRevoke,
);

/**
 * Authenticated OAuth AS routes — mount AFTER processJWT + requireUserId.
 * Consent helpers for the front-end authorize page.
 * Uses the app's credentialed CORS (APP_ORIGIN), not openCors.
 */
export const oauthAsAuthedRouter = express.Router();

oauthAsAuthedRouter.get(
  "/oauth/authorize/info",
  controller.getAuthorizeInfoHandler,
);
// Deliberately not behind requireVerifiedEmail: OAuth tokens are how the MCP
// server and CLI connect during onboarding, before most users have verified
oauthAsAuthedRouter.post("/oauth/authorize", controller.postAuthorize);
oauthAsAuthedRouter.get(
  "/oauth/connected-apps",
  controller.getConnectedAppsHandler,
);
oauthAsAuthedRouter.post(
  "/oauth/connected-apps/revoke",
  controller.postRevokeConnectedApp,
);
