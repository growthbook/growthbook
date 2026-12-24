import path from "path";
import crypto from "crypto";
import { existsSync, readFileSync } from "fs";
import rateLimit from "express-rate-limit";
import bodyParser from "body-parser";
import cookieParser from "cookie-parser";
import express, {
  ErrorRequestHandler,
  Request,
  RequestHandler,
  Response,
} from "express";
import cors from "cors";
import asyncHandler from "express-async-handler";
import compression from "compression";
import * as Sentry from "@sentry/node";
import { parseEnvInt, stringToBoolean } from "shared/util";
import { AI_PROVIDERS } from "shared/ai";
import { populationDataRouter } from "back-end/src/routers/population-data/population-data.router";
import decisionCriteriaRouter from "back-end/src/enterprise/routers/decision-criteria/decision-criteria.router";
import { revisionRouter } from "back-end/src/routers/revision/revision.router";
import { scrubRevisionResponses } from "back-end/src/routers/revision/scrubRevisionResponses";
import { usingFileConfig } from "./init/config";
import { AuthRequest } from "./types/AuthRequest";
import {
  APP_ORIGIN,
  CORS_ORIGIN_REGEX,
  DISABLE_API_ROOT_PATH,
  ENVIRONMENT,
  EXPRESS_TRUST_PROXY_OPTS,
  IS_CLOUD,
  OAUTH_AS_ENABLED,
  SENTRY_DSN,
} from "./util/secrets";
import { getAuthConnection, processJWT, usingOpenId } from "./services/auth";
import { rejectQueryOperators } from "./middleware/rejectQueryOperators";
import {
  requireVerifiedEmail,
  requireVerifiedEmailIf,
} from "./middleware/requireVerifiedEmail";
import { trackRequestCompletion } from "./services/growthbook";
import { wrapController } from "./routers/wrapController";
import apiRouter from "./api/api.router";
import scimRouter from "./scim/scim.router";
import { getBuild } from "./util/build";
import { trimTrailingSlashes } from "./util/http.util";
import {
  oauthAsAuthedRouter,
  oauthAsPublicRouter,
} from "./routers/oauth-as/oauth-as.router";

// Begin Controllers
import * as authControllerRaw from "./controllers/auth";
const authController = wrapController(authControllerRaw);

import * as vercelControllerRaw from "./routers/vercel-native-integration/vercel-native-integration.controller";
const vercelController = wrapController(vercelControllerRaw);
import {
  VERCEL_CLIENT_ID,
  VERCEL_CLIENT_SECRET,
} from "./services/vercel-native-integration.service";

import * as datasourcesControllerRaw from "./controllers/datasources";
const datasourcesController = wrapController(datasourcesControllerRaw);

import * as experimentsControllerRaw from "./controllers/experiments";
const experimentsController = wrapController(experimentsControllerRaw);

import * as experimentLaunchChecklistControllerRaw from "./controllers/experimentLaunchChecklist";
const experimentLaunchChecklistController = wrapController(
  experimentLaunchChecklistControllerRaw,
);

import * as metricsControllerRaw from "./controllers/metrics";
const metricsController = wrapController(metricsControllerRaw);

import * as reportsControllerRaw from "./controllers/reports";
const reportsController = wrapController(reportsControllerRaw);

import * as ideasControllerRaw from "./controllers/ideas";
const ideasController = wrapController(ideasControllerRaw);

import * as presentationControllerRaw from "./controllers/presentations";
const presentationController = wrapController(presentationControllerRaw);
import * as presentationThemesControllerRaw from "./controllers/presentationThemes";
const presentationThemesController = wrapController(
  presentationThemesControllerRaw,
);

import * as discussionsControllerRaw from "./controllers/discussions";
const discussionsController = wrapController(discussionsControllerRaw);

import * as adminControllerRaw from "./controllers/admin";
const adminController = wrapController(adminControllerRaw);

import * as licenseControllerRaw from "./controllers/license";
const licenseController = wrapController(licenseControllerRaw);

import * as subscriptionControllerRaw from "./controllers/subscription";
const subscriptionController = wrapController(subscriptionControllerRaw);

import * as featuresControllerRaw from "./controllers/features";
const featuresController = wrapController(featuresControllerRaw);

import * as informationSchemasControllerRaw from "./controllers/informationSchemas";
const informationSchemasController = wrapController(
  informationSchemasControllerRaw,
);

import * as uploadControllerRaw from "./routers/upload/upload.controller";
const uploadController = wrapController(uploadControllerRaw);

// End Controllers

import { isEmailEnabled } from "./services/email";
import { init } from "./init";
import { aiRouter } from "./routers/ai/ai.router";
import { getCustomLogProps, httpLogger, logger } from "./util/logger";
import {
  ApiError,
  shouldSkipErrorLog,
  SchemaValidationError,
  SoftWarningError,
  SQLExecutionError,
} from "./util/errors";
import { usersRouter } from "./routers/users/users.router";
import { organizationsRouter } from "./routers/organizations/organizations.router";
import { uploadRouter } from "./routers/upload/upload.router";
import { eventsRouter } from "./routers/events/events.router";
import { eventWebHooksRouter } from "./routers/event-webhooks/event-webhooks.router";
import { tagRouter } from "./routers/tag/tag.router";
import { savedGroupRouter } from "./routers/saved-group/saved-group.router";
import { ArchetypeRouter } from "./routers/archetype/archetype.router";
import { learningsRouter } from "./routers/learnings/learnings.router";
import { confirmationsRouter } from "./routers/confirmations/confirmations.router";
import { AttributeRouter } from "./routers/attributes/attributes.router";
import { customFieldsRouter } from "./routers/custom-fields/custom-fields.router";
import {
  constantsRouter,
  constantDraftStatesRouter,
  constantResolvablesRouter,
} from "./routers/constant/constant.router";
import {
  configsRouter,
  configDraftStatesRouter,
} from "./routers/config/config.router";
import { segmentRouter } from "./routers/segment/segment.router";
import { dimensionRouter } from "./routers/dimension/dimension.router";
import { dimensionConfigRouter } from "./routers/dimension/dimensionConfig.router";
import { sdkConnectionRouter } from "./routers/sdk-connection/sdk-connection.router";
import { savedQueriesRouter } from "./routers/saved-queries/saved-queries.router";
import { projectRouter } from "./routers/project/project.router";
import { vercelRouter } from "./routers/vercel-native-integration/vercel-native-integration.router";
import { factTableRouter } from "./routers/fact-table/fact-table.router";
import { datasourcesRouter } from "./routers/datasources/datasources.router";
import { slackIntegrationRouter } from "./routers/slack-integration/slack-integration.router";
import { slackActionsRouter } from "./routers/slack-actions/slack-actions.router";
import { dataExportRouter } from "./routers/data-export/data-export.router";
import { demoDatasourceProjectRouter } from "./routers/demo-datasource-project/demo-datasource-project.router";
import { environmentRouter } from "./routers/environment/environment.router";
import { teamRouter } from "./routers/teams/teams.router";
import { experimentQaOverrideRouter } from "./routers/experiment-qa-overrides/experiment-qa-overrides.router";
import { metricAnalysisRouter } from "./routers/metric-analysis/metric-analysis.router";
import { queryLogsRouter } from "./routers/query-logs/query-logs.router";
import { metricGroupRouter } from "./routers/metric-group/metric-group.router";
import { metricUsageRouter } from "./routers/metric-usage/metric-usage.router";
import {
  getAISettingsForOrg,
  getContextFromReq,
} from "./services/organizations";
import { templateRouter } from "./routers/experiment-template/template.router";
import { safeRolloutRouter } from "./routers/safe-rollout/safe-rollout.router";
import { holdoutRouter } from "./routers/holdout/holdout.router";
import { experimentChangesRouter } from "./routers/experiment-changes/experiment-changes.router";
import { rampScheduleRouter } from "./routers/ramp-schedule/ramp-schedule.router";
import { rampScheduleTemplateRouter } from "./routers/ramp-schedule-template/ramp-schedule-template.router";
import { runStatsEngine } from "./services/stats";
import { dashboardsRouter } from "./routers/dashboards/dashboards.router";
import { customHooksRouter } from "./routers/custom-hooks/custom-hooks.router";
import { autoRunRouter } from "./routers/auto-run/auto-run.router";
import { importingRouter } from "./routers/importing/importing.router";
import { productAnalyticsRouter } from "./routers/product-analytics/product-analytics.router";
import { sessionReplayRouter } from "./routers/session-replay/session-replay.router";
import { experimentExposuresRouter } from "./routers/experiment-exposures/experiment-exposures.router";
import { dimensionFindingsRouter } from "./routers/dimension-findings/dimension-findings.router";
import { adminManagedWarehouseRouter } from "./routers/admin-managed-warehouse/admin-managed-warehouse.router";
import { adminAutoExperimentsRouter } from "./routers/admin-auto-experiments/admin-auto-experiments.router";
import { adminAIDataRouter } from "./routers/admin-ai-data/admin-ai-data.router";
import { superAdminTokensRouter } from "./routers/super-admin-tokens/super-admin-tokens.router";
import { agentRouter } from "./routers/agent/agent.router";

const app = express();

const shouldCompress = (req: Request, res: Response): boolean => {
  // Allow clients to opt out for token-by-token streaming endpoints.
  if (req.headers["x-no-compression"]) {
    return false;
  }
  return compression.filter(req, res);
};

if (!process.env.NO_INIT && process.env.NODE_ENV !== "test") {
  init();
}

// Some platforms set the PORT env var, causing the back-end and front-end to both try to listen on the same port.
// BACKEND_PORT allows specifying a different port for the back-end to mitigate this conflict.
app.set(
  "port",
  parseEnvInt(process.env.BACKEND_PORT || process.env.PORT, 3100, {
    min: 0,
    max: 65535,
    name: "BACKEND_PORT/PORT",
  }),
);
app.set("trust proxy", EXPRESS_TRUST_PROXY_OPTS);

// Pretty print on dev
if (ENVIRONMENT !== "production") {
  app.set("json spaces", 2);
}

if (stringToBoolean(process.env.PYTHON_SERVER_MODE)) {
  app.use(compression({ filter: shouldCompress }));
  app.use(httpLogger);
  app.post(
    "/stats",
    // When a shared secret is configured, require it before parsing the (large) body
    (req, res, next) => {
      const expected = process.env.PYTHON_SERVER_AUTH_TOKEN;
      if (expected) {
        const provided = (req.get("authorization") || "").replace(
          /^Bearer\s+/i,
          "",
        );
        // Hash both to fixed-length digests so the compare leaks no length info
        const hash = (s: string) =>
          crypto.createHash("sha256").update(s).digest();
        if (!crypto.timingSafeEqual(hash(provided), hash(expected))) {
          return res.status(401).json({ error: "Unauthorized" });
        }
      }
      next();
    },
    // increase max payload json size to 50mb as a single query can return up to 3000 rows
    // and we pass the results of all queries at once into python
    bodyParser.json({
      limit: process.env.PYTHON_SERVER_INPUT_SIZE_LIMIT || "50mb",
    }),
    async (req, res) => {
      try {
        const results = await runStatsEngine(req.body);
        res.status(200).json({ results });
      } catch (error) {
        logger.error(error, `Error running stats engine`);
        res
          .status(500)
          .json({ error: error.message || "Internal Server Error" });
      }
    },
  );
}

app.use(cookieParser());
app.use(rejectQueryOperators);

// Health check route  (does not require JWT or cors)
app.get("/healthcheck", (req, res) => {
  // TODO: more robust health check?
  res.status(200).json({
    status: 200,
    healthy: true,
  });
});

app.get("/favicon.ico", (req, res) => {
  res.status(404).send("");
});

let robotsTxt = "";
app.get("/robots.txt", (_req, res) => {
  if (!robotsTxt) {
    const file =
      process.env.ROBOTS_TXT_PATH || path.join(__dirname, "..", "robots.txt");
    if (existsSync(file)) {
      robotsTxt = readFileSync(file).toString();
    } else {
      res.status(404).json({
        message: "Not found",
      });
      return;
    }
  }

  res.setHeader("Cache-Control", "max-age=3600");
  res.setHeader("Content-Type", "text/plain");
  res.send(robotsTxt);
});

app.use(compression({ filter: shouldCompress }));

app.get("/", (req, res) => {
  if (DISABLE_API_ROOT_PATH) {
    res.json({ status: 200 });
  } else {
    res.json({
      name: "GrowthBook API",
      production: ENVIRONMENT === "production",
      api_host: trimTrailingSlashes(
        process.env.API_HOST ||
          req.protocol + "://" + req.hostname + ":" + app.get("port"),
      ),
      app_origin: APP_ORIGIN,
      config_source: usingFileConfig() ? "file" : "db",
      email_enabled: isEmailEnabled(),
      build: getBuild(),
    });
  }
});

app.use(httpLogger);

// Initialize db connections
app.use(async (req, res, next) => {
  try {
    await init();
    next();
  } catch (e) {
    next(e);
  }
});

// Legacy Visual Designer script, removed. Still valid JS so old script tags don't error.
app.get("/js/:key.js", (req, res) => {
  res.setHeader("Content-Type", "text/javascript");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.send(
    `console.warn("GrowthBook: this legacy visual editor script is no longer active. Remove this script tag.");window.growthbook=window.growthbook||{refresh:function(){}};`,
  );
});

// Inbound Slack traffic (Events API + Interactivity). Mounted ahead of the
// global JSON parser because Slack signs the raw request bytes (see the
// router). It only registers /events and /interactions; everything else under
// this prefix falls through to the session-authed slackIntegrationRouter below.
// Never add those two paths to that router.
app.use("/integrations/slack", slackActionsRouter);

// 2mb default; 10mb for screenshot upload and the visual-editor AI routes
// that accept base64-encoded images; 64kb for public OAuth client registration.
app.use((req, res, next) => {
  // Express routing ignores case and a trailing slash, so match the same way.
  if (req.method === "POST" && /^\/oauth\/register\/?$/i.test(req.path)) {
    return bodyParser.json({ limit: "64kb" })(req, res, next);
  }
  const isScreenshotUpload =
    req.method === "POST" &&
    /^\/api\/v1\/experiments\/[^/]+\/variation\/[^/]+\/screenshot\/upload$/.test(
      req.path,
    );
  const isVisualEditorImageGen =
    req.method === "POST" && req.path === "/api/v1/visual-editor/ai/image-gen";
  // Figma → Variant's mockup-image path carries a base64-encoded design
  // image (the Figma-link path fetches server-side, so it's small).
  const isVisualEditorFigmaToVariant =
    req.method === "POST" &&
    req.path === "/api/v1/visual-editor/ai/figma-to-variant";
  // AI edits carry up to two base64 image attachments.
  const isVisualEditorEdit =
    req.method === "POST" && req.path === "/api/v1/visual-editor/ai/edit";
  const needsLargeBody =
    isScreenshotUpload ||
    isVisualEditorImageGen ||
    isVisualEditorFigmaToVariant ||
    isVisualEditorEdit;
  bodyParser.json({ limit: needsLargeBody ? "10mb" : "2mb" })(req, res, next);
});

// Legacy experiment overrides endpoint, removed. Always empty so old clients keep parsing it.
app.get(
  "/config/:key",
  cors({
    credentials: false,
    origin: "*",
  }),
  (req, res) => {
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.json({ status: 200, overrides: {}, experiments: {} });
  },
);

// Public features for SDKs
app.get(
  "/api/features/:key?",
  cors({
    credentials: false,
    origin: "*",
  }),
  featuresController.getFeaturesPublic,
);
// For preflight requests
app.options(
  "/api/features/:key?",
  cors({
    credentials: false,
    origin: "*",
  }),
  (req, res) => res.send(200),
);

if (!IS_CLOUD) {
  // Public remoteEval for SDKs:
  // note: Self-hosted only, recommended for debugging. Cloud orgs must use separate infrastructure.
  app.post(
    "/api/eval/:key?",
    cors({
      credentials: false,
      origin: "*",
    }),
    featuresController.getEvaluatedFeaturesPublic,
  );
  // For preflight requests
  app.options(
    "/api/eval/:key?",
    cors({
      credentials: false,
      origin: "*",
    }),
    (req, res) => res.send(200),
  );
}

// public shareable reports
app.get(
  "/api/report/public/:uid",
  cors({
    credentials: false,
    origin: "*",
  }),
  reportsController.getReportPublic,
);
// public shareable experiments
app.get(
  "/api/experiment/public/:uid",
  cors({
    credentials: false,
    origin: "*",
  }),
  experimentsController.getExperimentPublic,
);

// public image signed URLs for shared experiments
app.get(
  "/upload/public-signed-url/:path*",
  cors({
    credentials: false,
    origin: "*",
  }),
  uploadController.getSignedPublicImageToken,
);

// Secret API routes (no JWT or CORS)
const GROWTHBOOK_TRACKING_HEADERS = [
  "X-GB-Session-Id",
  "X-GB-Device-Id",
  "X-GB-Page-Id",
  "X-GB-Page-Url",
  "X-GB-Page-Path",
  "X-GB-Anonymous-Id",
] as const;

const INTERNAL_API_ALLOWED_HEADERS = [
  "Content-Type",
  "Authorization",
  "X-Organization",
  "X-SSO-Connection-ID",
  "X-GrowthBook-Requested-By",
  "x-no-compression",
  ...GROWTHBOOK_TRACKING_HEADERS,
];

// Routes register themselves with version prefixes (/v1/..., /v2/...) so we
// mount the router at /api — yielding /api/v1/<route> and /api/v2/<route>.
app.use(
  "/api",
  // Authentication is done via Auth headers and not cookies,
  // so we can safely allow any origin
  cors({
    origin: "*",
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [...INTERNAL_API_ALLOWED_HEADERS],
    credentials: false,
    maxAge: 86400,
  }),
  apiRouter,
);

// SCIM API routes (no JWT or CORS)
app.use(
  "/scim/v2",
  bodyParser.json({
    type: "application/scim+json",
  }),
  cors({
    origin: "*",
  }),
  scimRouter,
);

// Accept cross-origin requests from the frontend app
const origins: (string | RegExp)[] = [APP_ORIGIN];
if (CORS_ORIGIN_REGEX) {
  origins.push(CORS_ORIGIN_REGEX);
}

if (IS_CLOUD && VERCEL_CLIENT_ID && VERCEL_CLIENT_SECRET) {
  app.use(
    "/vercel",
    cors({
      credentials: false,
      origin: "*",
    }),
    vercelRouter,
  );

  app.post(
    "/auth/sso/vercel",
    cors({
      credentials: true,
      origin: origins,
    }),
    vercelController.postVercelIntegrationSSO,
  );
}

app.use(
  cors({
    credentials: true,
    origin: origins,
    allowedHeaders: [...INTERNAL_API_ALLOWED_HEADERS],
  }),
);

const useSSO = usingOpenId();

// Pre-auth requests when not using SSO
if (!useSSO) {
  app.post("/auth/login", authController.postLogin);
  app.post("/auth/register", authController.postRegister);
  app.post("/auth/firsttime", authController.postFirstTimeRegister);
  app.post("/auth/forgot", authController.postForgotPassword);
  app.get("/auth/reset/:token", authController.getResetPassword);
  app.post("/auth/reset/:token", authController.postResetPassword);
}
// Pre-auth requests when using SSO
else {
  app.post("/auth/sso", authController.getSSOConnectionFromDomain);
  app.post("/auth/callback", authController.postOAuthCallback);
}

//  Pre-auth requests that are always available
app.post(
  "/auth/refresh",
  // A forced refresh calls the identity provider. Past the limit, the request
  // is handled as a normal refresh. Per replica: the MemoryStore isn't shared.
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: false,
    legacyHeaders: false,
    skip: (req) => !req.query.force,
    handler: (req, _res, next) => {
      delete req.query.force;
      next();
    },
  }),
  authController.postRefresh,
);
app.post(
  "/auth/email-verified",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: false,
    legacyHeaders: false,
  }),
  authController.postEmailVerified,
);
app.post("/auth/logout", authController.postLogout);
app.get("/auth/hasorgs", authController.getHasOrganizations);

// OAuth 2.1 Authorization Server (public) — discovery, DCR, token, revoke.
// CORS is per-route on the router; don't add app-wide cors(*) here.
if (OAUTH_AS_ENABLED) {
  app.use(oauthAsPublicRouter);
}

// All other routes require a valid JWT
const auth = getAuthConnection();
app.use(auth.middleware as RequestHandler);

// Add logged in user props to the request
app.use(asyncHandler(processJWT as unknown as RequestHandler));

// Track request completion for GrowthBook telemetry — only routes past this
// point can have `req.gb` set, so earlier (public/SDK) routes never pay for it
app.use(trackRequestCompletion as unknown as RequestHandler);

// Add logged in user props to the logger
app.use(((
  req: AuthRequest,
  res: Response & { log: AuthRequest["log"] },
  next,
) => {
  res.log = req.log = req.log.child(getCustomLogProps(req as Request));
  next();
}) as RequestHandler);

// Add logged in user to Sentry if configured
if (SENTRY_DSN) {
  app.use(((
    req: AuthRequest,
    res: Response & { log: AuthRequest["log"] },
    next,
  ) => {
    Sentry.setUser({
      id: req.currentUser.id,
      email: req.currentUser.email,
      name: req.currentUser.name,
    });
    if (req.organization) {
      Sentry.setTag("organization", req.organization.id);
    }
    next();
  }) as RequestHandler);
}

// Logged-in auth requests
if (!useSSO) {
  app.post("/auth/change-password", authController.postChangePassword);
}

app.use("/user", usersRouter);

// Every other route requires a userId to be set
const requireUserIdHandler: RequestHandler = async (req, res, next) => {
  const authReq = req as AuthRequest;
  if (!authReq.userId) {
    throw new Error("Must be authenticated.  Try refreshing the page.");
  }
  next();
};
app.use(asyncHandler(requireUserIdHandler));
app.use(scrubRevisionResponses);

// OAuth consent helpers (authenticated)
if (OAUTH_AS_ENABLED) {
  app.use(oauthAsAuthedRouter);
}

// Organization and Settings
app.use(organizationsRouter);

app.use("/environment", environmentRouter);
app.use("/auto-runs", autoRunRouter);

app.post("/oauth/google", datasourcesController.postGoogleOauthRedirect);
app.post(
  "/subscription/new-pro-trial",
  requireVerifiedEmail,
  subscriptionController.postNewProTrialSubscription,
);

if (IS_CLOUD) {
  app.post(
    "/subscription/payment-methods/setup-intent",
    requireVerifiedEmail,
    subscriptionController.postSetupIntent,
  );
  app.get(
    "/subscription/payment-methods",
    subscriptionController.fetchPaymentMethods,
  );
  app.post(
    "/subscription/payment-methods/detach",
    subscriptionController.deletePaymentMethod,
  );
  app.post(
    "/subscription/payment-methods/set-default",
    subscriptionController.updateCustomerDefaultPayment,
  );
  app.post(
    "/subscription/setup-intent",
    requireVerifiedEmail,
    subscriptionController.postNewProSubscriptionIntent,
  );
  app.post(
    "/subscription/start-new-pro",
    requireVerifiedEmail,
    subscriptionController.postInlineProSubscription,
  );
  app.post("/subscription/cancel", subscriptionController.cancelSubscription);
  app.get("/subscription/portal-url", subscriptionController.getPortalUrl);
  app.get(
    "/subscription/customer-data",
    subscriptionController.getCustomerData,
  );
  app.get(
    "/subscription/billing-address-status",
    subscriptionController.getBillingAddressStatus,
  );
  app.post(
    "/subscription/update-customer-data",
    subscriptionController.updateCustomerData,
  );
  app.get("/billing/usage", subscriptionController.getUsage);
  app.get("/billing/usage/by-key", subscriptionController.getUsageByKey);
}
app.post(
  "/subscription/new",
  requireVerifiedEmail,
  subscriptionController.postNewProSubscription,
);
app.post(
  "/subscription/manage",
  subscriptionController.postCreateBillingSession,
);
app.post(
  "/subscription/success",
  subscriptionController.postSubscriptionSuccess,
);

app.get("/queries/:ids", datasourcesController.getQueries);
app.post("/query/test", datasourcesController.testLimitedQuery);
app.post("/query/run", datasourcesController.runQuery);
app.post(
  "/query/user-exposures",
  datasourcesController.runUserExperimentExposuresQuery,
);
app.post(
  "/query/feature-eval-diagnostic",
  datasourcesController.postFeatureEvalDiagnostics,
);
app.post("/dimension-slices", datasourcesController.postDimensionSlices);
app.get("/dimension-slices/:id", datasourcesController.getDimensionSlices);
app.post(
  "/dimension-slices/:id/cancel",
  datasourcesController.cancelDimensionSlices,
);

app.use("/tag", tagRouter);

app.use("/saved-groups", savedGroupRouter);

app.use("/archetype", ArchetypeRouter);

app.use("/learnings", learningsRouter);
app.use("/confirmations", confirmationsRouter);

app.use("/attribute", AttributeRouter);

app.use("/custom-fields", customFieldsRouter);

app.use("/constants", constantsRouter);
app.use("/constants-draft-states", constantDraftStatesRouter);
app.use("/constants-resolvables", constantResolvablesRouter);
app.use("/configs", configsRouter);
app.use("/configs-draft-states", configDraftStatesRouter);

// Ideas
app.get("/ideas", ideasController.getIdeas);
app.post("/ideas", ideasController.postIdeas);
app.get("/idea/:id", ideasController.getIdea);
app.post("/idea/:id", ideasController.postIdea);
app.delete("/idea/:id", ideasController.deleteIdea);
app.post("/idea/:id/vote", ideasController.postVote);
app.post("/ideas/impact", ideasController.getEstimatedImpact);
app.get("/ideas/recent/:num", ideasController.getRecentIdeas);

// Metrics
app.get("/metrics", metricsController.getMetrics);
app.post("/metrics", metricsController.postMetrics);
app.post(
  "/metrics/tracked-events/:datasourceId",
  metricsController.getMetricsFromTrackedEvents,
);
app.post("/metrics/auto-metrics", metricsController.postAutoGeneratedMetrics);
app.get("/metric/:id", metricsController.getMetric);
app.put("/metric/:id", metricsController.putMetric);
app.delete("/metric/:id", metricsController.deleteMetric);
app.get("/metric/:id/usage", metricsController.getMetricUsage);
app.post("/metric/:id/analysis", metricsController.postLegacyMetricAnalysis);
app.post(
  "/metric/:id/analysis/cancel",
  metricsController.cancelLegacyMetricAnalysis,
);
app.get(
  "/metrics/:id/experiments",
  metricsController.getMetricExperimentResults,
);
app.get("/metrics/:id/northstar", metricsController.getMetricNorthstarData);
app.get(
  "/metrics/:id/gen-description",
  metricsController.getGeneratedDescription,
);

// Metric Analyses
app.use(metricAnalysisRouter);
app.use(queryLogsRouter);

// Metric Groups
app.use(metricGroupRouter);

// Metric usage
app.use(metricUsageRouter);

// Population Data for power
app.use(populationDataRouter);

// Experiments
app.use(experimentExposuresRouter);
app.use(dimensionFindingsRouter);
app.get("/experiments", experimentsController.getExperiments);
app.post("/experiments", experimentsController.postExperiments);
app.get(
  "/experiments/frequency/month/:num",
  experimentsController.getExperimentsFrequencyMonth,
);
app.get(
  "/experiments/tracking-key",
  experimentsController.lookupExperimentByTrackingKey,
);
app.get("/experiment/:id", experimentsController.getExperiment);
app.get("/experiment/:id/reports", reportsController.getReportsOnExperiment);
app.get("/snapshot/:id", experimentsController.getSnapshotById);
app.post("/snapshot/:id/cancel", experimentsController.cancelSnapshot);
app.post("/snapshot/:id/analysis", experimentsController.postSnapshotAnalysis);
app.get("/experiment/:id/snapshot/:phase", experimentsController.getSnapshot);
app.get(
  "/experiment/:id/snapshot/:phase/:dimension",
  experimentsController.getSnapshotWithDimension,
);
app.get(
  "/experiment/:id/snapshot-summary/:phase",
  experimentsController.getSnapshotSummary,
);
app.post("/experiment/:id/snapshot", experimentsController.postSnapshot);
app.post(
  "/experiment/:id/banditSnapshot",
  experimentsController.postBanditSnapshot,
);

app.get("/experiments/snapshots", experimentsController.getSnapshots);
app.post(
  "/experiments/snapshots/scaled",
  experimentsController.postSnapshotsWithScaledImpactAnalysis,
);
app.post("/experiments/similar", experimentsController.postSimilarExperiments);
app.post(
  "/experiments/regenerate-embeddings",
  experimentsController.postRegenerateEmbeddings,
);
app.post("/experiment/:id", experimentsController.postExperiment);
app.delete("/experiment/:id", experimentsController.deleteExperiment);
app.get("/experiment/:id/watchers", experimentsController.getWatchingUsers);
app.get(
  "/experiment/:id/incremental-refresh",
  experimentsController.getExperimentIncrementalRefresh,
);
app.post("/experiment/:id/phase", experimentsController.postExperimentPhase);
app.post("/experiment/:id/status", experimentsController.postExperimentStatus);
app.post(
  "/experiment/:id/approve-scheduled-start",
  experimentsController.postApproveScheduledExperimentStart,
);
app.post(
  "/experiment/:id/unschedule-start",
  experimentsController.postUnapproveScheduledExperimentStart,
);
app.put(
  "/experiment/:id/phase/:phase",
  experimentsController.putExperimentPhase,
);
app.delete(
  "/experiment/:id/phase/:phase",
  experimentsController.deleteExperimentPhase,
);
app.post("/experiment/:id/stop", experimentsController.postExperimentStop);
app.put(
  "/experiment/:id/variation/:variation/screenshot",
  experimentsController.addScreenshot,
);
app.post(
  "/experiment/:id/archive",
  experimentsController.postExperimentArchive,
);
app.post(
  "/experiment/:id/unarchive",
  experimentsController.postExperimentUnarchive,
);
app.post("/experiments/import", experimentsController.postPastExperiments);
app.get(
  "/experiments/import/:id",
  experimentsController.getPastExperimentsList,
);
app.post(
  "/experiments/import/:id/cancel",
  experimentsController.cancelPastExperiments,
);
app.post(
  "/experiments/notebook/:id",
  experimentsController.postSnapshotNotebook,
);
app.post(
  "/experiment/:id/analysis/ai-suggest",
  experimentsController.postAIExperimentAnalysis,
);
app.post(
  "/experiments/report/:snapshot",
  reportsController.postReportFromSnapshot,
);
app.post(
  "/experiments/launch-checklist",
  experimentLaunchChecklistController.postExperimentLaunchChecklist,
);
app.put(
  "/experiments/launch-checklist/:id",
  experimentLaunchChecklistController.putExperimentLaunchChecklist,
);
app.get(
  "/experiments/launch-checklist",
  experimentLaunchChecklistController.getExperimentCheckList,
);
app.get(
  "/experiment/:id/launch-checklist/",
  experimentLaunchChecklistController.getExperimentCheckListByExperiment,
);
app.delete(
  "/experiments/launch-checklist/:checklistId",
  experimentLaunchChecklistController.deleteProjectScopedExperimentLaunchChecklist,
);
app.put(
  "/experiment/:id/launch-checklist",
  experimentLaunchChecklistController.putManualLaunchChecklist,
);

// Visual Changesets
app.post(
  "/experiments/:id/visual-changeset",
  experimentsController.postVisualChangeset,
);
app.put("/visual-changesets/:id", experimentsController.putVisualChangeset);
app.delete(
  "/visual-changesets/:id",
  experimentsController.deleteVisualChangeset,
);

// Time Series
app.get(
  "/experiments/:id/time-series",
  experimentsController.getExperimentTimeSeries,
);

// Visual editor auth. Each call rotates the key, so it's a POST; GET serves front-ends from the previous release.
app.post(
  "/visual-editor/key",
  experimentsController.findOrCreateVisualEditorToken,
);
app.get(
  "/visual-editor/key",
  experimentsController.findOrCreateVisualEditorToken,
);

// Experiment Templates
app.use("/templates", templateRouter);

// Decision Criteria
app.use("/decision-criteria", decisionCriteriaRouter);

// Experiment QA Overrides
app.use("/qa-overrides", experimentQaOverrideRouter);

// Safe Rollouts
app.use("/safe-rollout", safeRolloutRouter);

// Ramp Schedules
app.use("/ramp-schedule", rampScheduleRouter);

// Ramp Schedule Templates
app.use("/ramp-schedule-templates", rampScheduleTemplateRouter);

// Holdouts
app.use("/holdout", holdoutRouter);

app.use("/experiment/:id/changes", experimentChangesRouter);

// Reports
app.get("/report/:id", reportsController.getReport);
app.put("/report/:id", reportsController.putReport);
app.delete("/report/:id", reportsController.deleteReport);
app.post("/report/:id/refresh", reportsController.refreshReport);
app.post("/report/:id/cancel", reportsController.cancelReport);
app.post("/report/:id/notebook", reportsController.postNotebook);
app.get("/reports", reportsController.getReports);

app.use("/segments", segmentRouter);

app.use("/dimensions", dimensionRouter);
app.use(dimensionConfigRouter);

app.use("/sdk-connections", sdkConnectionRouter);

app.use("/saved-queries", savedQueriesRouter);

app.use("/projects", projectRouter);

app.use(factTableRouter);

// Must be registered before mounting revisionRouter — the router's GET /:id
// catch-all would otherwise consume this path and resolve `id = "feature"`.
app.get("/revision/feature", featuresController.getDraftandReviewRevisions);

app.use("/revision", revisionRouter);

app.use("/demo-datasource-project", demoDatasourceProjectRouter);

// Features
app.get("/feature", featuresController.getFeatures);
app.get("/feature/:id", featuresController.getFeatureById);
app.get("/feature/:id/revisions", featuresController.getFeatureRevisions);
app.get("/feature/:id/code-refs", featuresController.getFeatureCodeRefs);
app.get("/feature/:id/usage", featuresController.getFeatureUsage);
app.get("/feature/:id/watchers", featuresController.getFeatureWatchers);
app.post("/feature", featuresController.postFeatures);
app.put("/feature/:id", featuresController.putFeature);
app.delete("/feature/:id", featuresController.deleteFeatureById);
app.post(
  "/feature/:id/:version/defaultvalue",
  featuresController.postFeatureDefaultValue,
);
app.post("/feature/:id/sync", featuresController.postFeatureSync);
app.post("/feature/:id/schema", featuresController.postFeatureSchema);
app.post(
  "/feature/:id/:version/discard",
  featuresController.postFeatureDiscard,
);
app.post("/feature/:id/:version/reopen", featuresController.postFeatureReopen);
app.post(
  "/feature/:id/:version/publish",
  featuresController.postFeaturePublish,
);
app.post(
  "/feature/:id/:version/request",
  featuresController.postFeatureRequestReview,
);
app.post(
  "/feature/:id/:version/submit-review",
  featuresController.postFeatureReviewOrComment,
);
app.post(
  "/feature/:id/:version/approve-and-publish",
  featuresController.postFeatureApproveAndPublish,
);
app.post(
  "/feature/:id/:version/toggle-auto-publish",
  featuresController.postFeatureToggleAutoPublish,
);
app.post(
  "/feature/:id/:version/schedule-publish",
  featuresController.postFeatureScheduledPublish,
);
app.post(
  "/feature/:id/:version/recall-review",
  featuresController.postFeatureRecallReview,
);
app.post(
  "/feature/:id/:version/undo-review",
  featuresController.postFeatureUndoReview,
);
app.get("/feature/:id/:version/log", featuresController.getRevisionLog);
app.put(
  "/feature/:id/:version/log/:logId",
  featuresController.putFeatureRevisionLogComment,
);
app.delete(
  "/feature/:id/:version/log/:logId",
  featuresController.deleteFeatureRevisionLogEntry,
);
app.post("/feature/:id/archive", featuresController.postFeatureArchive);
app.post("/feature/:id/toggle", featuresController.postFeatureToggle);
app.post("/feature/:id/draft", featuresController.postFeatureCreateDraft);
app.post("/feature/:id/:version/fork", featuresController.postFeatureFork);
app.post("/feature/:id/:version/rebase", featuresController.postFeatureRebase);
app.post("/feature/:id/:version/revert", featuresController.postFeatureRevert);
app.post(
  "/feature/:id/:version/revert-draft",
  featuresController.postFeatureRevertDraft,
);
app.post("/feature/:id/:version/rule", featuresController.postFeatureRule);
app.post(
  "/feature/:id/:version/experiment",
  featuresController.postFeatureExperimentRefRule,
);
app.post(
  "/feature/:id/:version/contextual-bandit",
  featuresController.postFeatureContextualBanditRefRule,
);
app.put("/feature/:id/:version/comment", featuresController.putRevisionComment);
app.put("/feature/:id/:version/title", featuresController.putRevisionTitle);
app.put("/feature/:id/:version/rule", featuresController.putFeatureRule);
app.put(
  "/feature/:id/safeRollout/status",
  featuresController.putSafeRolloutStatus,
);
app.delete("/feature/:id/:version/rule", featuresController.deleteFeatureRule);
app.post("/feature/:id/prerequisite", featuresController.postPrerequisite);
app.put("/feature/:id/prerequisite", featuresController.putPrerequisite);
app.delete("/feature/:id/prerequisite", featuresController.deletePrerequisite);
app.get(
  "/feature/:id/prerequisite-states",
  featuresController.getPrerequisiteStates,
);
app.post(
  "/features/batch-prerequisite-states",
  featuresController.postBatchPrerequisiteStates,
);
app.get("/features/meta-info", featuresController.getFeatureMetaInfo);
app.get("/features/status", featuresController.getFeaturesStatus);
app.get("/features/draft-states", featuresController.getFeatureDraftStates);
app.get("/features/health", featuresController.getFeaturesHealth);
app.get("/features/dependents", featuresController.getFeaturesDependents);
app.get("/features/content-search", featuresController.getFeatureContentSearch);
app.get(
  "/features/dependency-index",
  featuresController.getFeatureDependencyIndex,
);
app.get("/features/ramp-states", featuresController.getFeatureRampStates);
app.post(
  "/feature/:id/:version/reorder",
  featuresController.postFeatureMoveRule,
);
app.post("/features/eval", featuresController.postFeaturesEvaluate);
app.post("/feature/:id/:version/eval", featuresController.postFeatureEvaluate);
app.get("/usage/features", featuresController.getRealtimeUsage);
app.post(
  "/feature/:id/toggleStaleDetection",
  featuresController.toggleStaleFFDetectionForFeature,
);
app.post(
  "/feature/:id/:version/comment",
  featuresController.postFeatureReviewOrComment,
);

// Data Sources
app.get("/datasources", datasourcesController.getDataSources);
app.get("/datasource/:id", datasourcesController.getDataSource);
app.get(
  "/event-forwarder/connected",
  datasourcesController.getEventForwarderConnected,
);
app.post(
  "/datasources",
  requireVerifiedEmail,
  datasourcesController.postDataSources,
);
app.post(
  "/datasources/test-connection",
  requireVerifiedEmail,
  datasourcesController.postTestDataSourceConnection,
);
app.post(
  "/datasources/event-forwarder/test-access",
  datasourcesController.postTestEventForwarderAccessForCreate,
);
app.use(datasourcesRouter);
app.put(
  "/datasource/:id",
  // Other edits stay open so the sample Data Source can still be changed
  requireVerifiedEmailIf((req) => !!req.body?.params),
  datasourcesController.putDataSource,
);
app.delete("/datasource/:id", datasourcesController.deleteDataSource);
app.put(
  "/datasource/:id/event-forwarder",
  datasourcesController.putEventForwarderForDataSource,
);
app.get(
  "/datasource/:id/event-forwarder/status",
  datasourcesController.getEventForwarderStatusForDataSource,
);
app.delete(
  "/datasource/:id/event-forwarder",
  datasourcesController.deleteEventForwarderForDataSource,
);
app.post(
  "/datasource/:id/event-forwarder/test-access",
  datasourcesController.postTestEventForwarderAccessForDatasource,
);
app.post(
  "/datasource/:id/event-forwarder/pause",
  datasourcesController.postPauseEventForwarder,
);
app.post(
  "/datasource/:id/event-forwarder/resume",
  datasourcesController.postResumeEventForwarder,
);
app.post(
  "/datasource/:id/event-forwarder/restart",
  datasourcesController.postRestartEventForwarder,
);
app.put(
  "/datasource/:id/event-forwarder/environments",
  datasourcesController.putEventForwarderEnvironments,
);
app.get("/datasource/:id/metrics", datasourcesController.getDataSourceMetrics);
app.post(
  "/datasource/:id/query/:queryId/cancel",
  datasourcesController.cancelDataSourceQuery,
);
app.put(
  "/datasource/:datasourceId/exposureQuery/:exposureQueryId",
  datasourcesController.updateExposureQuery,
);
app.post(
  "/datasources/fetch-bigquery-datasets",
  datasourcesController.fetchBigQueryDatasets,
);
app.post(
  "/datasource/:datasourceId/recreate-managed-warehouse",
  datasourcesController.postRecreateManagedWarehouse,
);
app.post(
  "/datasource/:datasourceId/managed-warehouse/remove-legacy-identifier",
  datasourcesController.postRemoveManagedWarehouseLegacyIdentifier,
);

if (IS_CLOUD) {
  app.post(
    "/datasources/managed-warehouse",
    requireVerifiedEmail,
    datasourcesController.postManagedWarehouse,
  );
}

app.post(
  "/datasource/:id/pipeline/validate",
  datasourcesController.postValidatePipelineSettings,
);

// Information Schemas
app.get(
  "/datasource/:datasourceId/schema/table/:tableId",
  informationSchemasController.getTableData,
);
app.put(
  "/datasource/:datasourceId/schema/table/:tableId",
  informationSchemasController.putTableData,
);
app.post(
  "/datasource/:datasourceId/schema",
  informationSchemasController.postInformationSchema,
);
app.put(
  "/datasource/:datasourceId/schema",
  informationSchemasController.putInformationSchema,
);
app.get(
  "/datasource/:datasourceId/schema",
  informationSchemasController.getInformationSchema,
);

// Events
app.use("/events", eventsRouter);
app.use(eventWebHooksRouter);

// Slack integration settings (session-authed). /events and /interactions on
// this prefix belong to slackActionsRouter, mounted before the JSON parser.
app.use("/integrations/slack", slackIntegrationRouter);

// Data Export
app.use("/data-export", dataExportRouter);

// Presentations
app.get("/presentations", presentationController.getPresentations);
app.post("/presentation", presentationController.postPresentation);
app.get("/presentation/preview", presentationController.getPresentationPreview);
app.get("/presentation/:id", presentationController.getPresentation);
app.post("/presentation/:id", presentationController.updatePresentation);
app.delete("/presentation/:id", presentationController.deletePresentation);

// Presentation themes (saved themes for presentations)
app.get(
  "/presentation-themes",
  presentationThemesController.getPresentationThemes,
);
app.post(
  "/presentation-theme",
  presentationThemesController.postPresentationTheme,
);
app.put(
  "/presentation-theme/:id",
  presentationThemesController.putPresentationTheme,
);
app.delete(
  "/presentation-theme/:id",
  presentationThemesController.deletePresentationTheme,
);

// Discussions
app.get(
  "/discussion/:parentType/:parentId",
  discussionsController.getDiscussion,
);
app.post(
  "/discussion/:parentType/:parentId",
  discussionsController.postDiscussions,
);
app.put(
  "/discussion/:parentType/:parentId/:index",
  discussionsController.putComment,
);
app.delete(
  "/discussion/:parentType/:parentId/:index",
  discussionsController.deleteComment,
);
app.get("/discussions/recent/:num", discussionsController.getRecentDiscussions);
app.get(
  "/discussions/counts/:parentType",
  discussionsController.getDiscussionCounts,
);
app.use("/upload", uploadRouter);

app.use("/session-replay", sessionReplayRouter);

// Teams
app.use("/teams", teamRouter);

// Admin
app.get(
  "/admin/organizations",
  adminController._dangerousAdminGetOrganizations,
);
app.put("/admin/organization", adminController._dangerousAdminPutOrganization);
app.put(
  "/admin/organization/disable",
  adminController._dangerousAdminDisableOrganization,
);
app.put(
  "/admin/organization/enable",
  adminController._dangerousAdminEnableOrganization,
);
app.get(
  "/admin/organization/:orgId",
  adminController._dangerousAdminGetOrganization,
);
app.get(
  "/admin/organization/:orgId/members",
  adminController._dangerousAdminGetOrganizationMembers,
);
app.get(
  "/admin/organization/:orgId/license",
  adminController._dangerousAdminGetOrganizationLicense,
);
app.get("/admin/members", adminController._dangerousAdminGetMembers);
app.get("/admin/user/:userId", adminController._dangerousAdminGetUser);
app.put("/admin/member", adminController._dangerousAdminPutMember);
app.post(
  "/admin/sso-connection",
  adminController._dangerousAdminUpsertSSOConnection,
);
app.use(adminManagedWarehouseRouter);
app.use(adminAutoExperimentsRouter);
app.use(adminAIDataRouter);
app.use(superAdminTokensRouter);

// License
app.get("/license", licenseController.getLicenseData);
app.get("/license/report", licenseController.getLicenseReport);
app.post(
  "/license/enterprise-trial",
  licenseController.postCreateTrialEnterpriseLicense,
);
app.post(
  "/license/resend-verification-email",
  licenseController.postResendEmailVerificationEmail,
);
app.post("/license/verify-email", licenseController.postVerifyEmail);

// Dashboards
app.use("/dashboards", dashboardsRouter);

// Custom Hooks
app.use("/custom-hooks", customHooksRouter);

// 3rd party data importing proxy
app.use("/importing", importingRouter);

// Product Analytics
app.use("/product-analytics", productAnalyticsRouter);

// Generic skill-based agent
app.use("/agent", agentRouter);

// Meta info
app.get("/meta/ai", (async (
  req: express.Request,
  res: express.Response,
  _next: express.NextFunction,
) => {
  // Any reachable provider, stored key included. This read OPENAI_API_KEY, so
  // the Visual Editor extension saw "no AI" for a BYOK org.
  const context = getContextFromReq(req as AuthRequest);
  const { keySource } = await getAISettingsForOrg(context);
  return res.json({
    enabled: AI_PROVIDERS.some((p) => keySource[p] !== "none"),
  });
}) as unknown as RequestHandler);

app.use("/ai", aiRouter);

// Fallback 404 route if nothing else matches
app.use(function (req, res) {
  res.status(404).json({
    status: 404,
    message: "Route not found",
  });
});

if (SENTRY_DSN) {
  Sentry.setupExpressErrorHandler(app);
}

const errorHandler: ErrorRequestHandler = (
  err,
  req,
  res: Response & { sentry?: string },
  // eslint-disable-next-line
  next,
) => {
  const status = err.status || 400;
  const level = shouldSkipErrorLog(err) ? "debug" : "error";

  if (req.log) {
    req.log[level](err.message);
  } else {
    httpLogger.logger[level](getCustomLogProps(req), err.message);
  }

  const body: {
    status: number;
    message: string;
    errorId?: string;
    warnings?: string[];
    override?: "skipSchemaValidation";
    code?: string;
    details?: unknown;
    sql?: string;
  } = {
    status: status,
    message: err.message || "An error occurred",
    errorId: SENTRY_DSN ? res.sentry : undefined,
  };
  // Picked up by front-end (when combined with 422 status code) to show a "Save anyway" dialog
  if (err instanceof SoftWarningError) {
    body.warnings = err.warnings;
  }
  // Picked up by the front-end to offer its schema bypass.
  if (err instanceof SchemaValidationError) {
    body.override = "skipSchemaValidation";
  }
  // Surface the rendered SQL so the front-end can display it alongside the error
  if (err instanceof SQLExecutionError) {
    body.sql = err.query;
  }
  // Structured errors carry a machine-readable code + details so the front-end
  // can render richer error states.
  if (err instanceof ApiError) {
    body.code = err.code;
    body.details = err.details;
  }
  res.status(status).json(body);
};
app.use(errorHandler);

export default app;
