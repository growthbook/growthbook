import {
  DEFAULT_FEATURE_USAGE_LIVE_REFRESH,
  featureUsageLiveRefreshValidator,
  readFeatureUsageLiveRefresh,
  WEBHOOK_SECRET_REFERENCE,
  webhookSecretKey,
} from "shared/validators";
import trimEnd from "lodash/trimEnd";
import {
  parseEnvInt,
  parseEnvIntMap,
  stringToBoolean,
  type AutoExperimentsMode,
} from "shared/util";
import {
  GB_SDK_ID_DEV,
  GB_SDK_ID_PROD,
  DEFAULT_METRIC_WINDOW_HOURS,
  DEFAULT_MAX_WEBHOOK_TIMEOUT_SECONDS,
} from "shared/constants";
import { z } from "zod";

export const ENVIRONMENT = process.env.NODE_ENV;
const prod = ENVIRONMENT === "production";

export const LOG_LEVEL = process.env.LOG_LEVEL;

export const IS_CLOUD = stringToBoolean(process.env.IS_CLOUD);
export const IS_MULTI_ORG = stringToBoolean(process.env.IS_MULTI_ORG);

/** Enable GrowthBook OAuth 2.1 Authorization Server endpoints (MCP / CLI login). Default on. */
export const OAUTH_AS_ENABLED = stringToBoolean(
  process.env.OAUTH_AS_ENABLED,
  true,
);

/**
 * Issuer identifier for the OAuth AS (RFC 8414). Falls back to API_HOST, then
 * to the request-derived host at runtime. Set explicitly to override
 * (e.g. https://api.growthbook.io). Must be byte-stable — clients compare it.
 */
export const OAUTH_ISSUER = (
  process.env.OAUTH_ISSUER ||
  process.env.API_HOST ||
  ""
).replace(/\/+$/, "");

/** Access token lifetime in seconds (default 1 hour). */
export const OAUTH_ACCESS_TOKEN_TTL_SECONDS = parseEnvInt(
  process.env.OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  60 * 60,
  { name: "OAUTH_ACCESS_TOKEN_TTL_SECONDS", min: 60 },
);

/** Refresh token lifetime in seconds (default 30 days). */
export const OAUTH_REFRESH_TOKEN_TTL_SECONDS = parseEnvInt(
  process.env.OAUTH_REFRESH_TOKEN_TTL_SECONDS,
  30 * 24 * 60 * 60,
  { name: "OAUTH_REFRESH_TOKEN_TTL_SECONDS", min: 60 },
);

export const DISABLE_TELEMETRY = process.env.DISABLE_TELEMETRY;
export const INGESTOR_HOST = process.env.INGESTOR_HOST || "";

export function isGrowthBookTelemetryEnabled(): boolean {
  if (DISABLE_TELEMETRY === "debug") return false;
  if (DISABLE_TELEMETRY === "enable-with-debug") return true;
  if (DISABLE_TELEMETRY) return false;
  return true;
}

export function isGrowthBookTelemetryDebug(): boolean {
  return (
    DISABLE_TELEMETRY === "debug" || DISABLE_TELEMETRY === "enable-with-debug"
  );
}

export function getIngestorHost(): string {
  return INGESTOR_HOST || "https://us-east-1.gb-ingest.com";
}

// Default to true
export const ALLOW_SELF_ORG_CREATION = stringToBoolean(
  process.env.ALLOW_SELF_ORG_CREATION,
  true,
);

const prohibitedOrganizationNameRegex =
  process.env.PROHIBITED_ORGANIZATION_NAME_REGEX;
export const PROHIBITED_ORGANIZATION_NAME_REGEX =
  prohibitedOrganizationNameRegex
    ? new RegExp(prohibitedOrganizationNameRegex)
    : null;

export const UPLOAD_METHOD = (() => {
  const method = process.env.UPLOAD_METHOD;
  if (method && ["s3", "google-cloud"].includes(method)) {
    return method;
  }

  return "local";
})();

/**
 * The largest CSV a Remote Group upload can be, in MB. 100 MB is about 2.8
 * million UUIDs or 4 million typical email addresses. It can go up to 5 GB
 * (5120), S3's limit for one upload.
 */
export const REMOTE_SAVED_GROUP_MAX_UPLOAD_MB = parseEnvInt(
  process.env.REMOTE_SAVED_GROUP_MAX_UPLOAD_MB,
  100,
  { min: 1, max: 5120, name: "REMOTE_SAVED_GROUP_MAX_UPLOAD_MB" },
);

let MONGODB_URI = process.env.MONGODB_URI || "";

if (!MONGODB_URI) {
  // Check for alternate mongo db environment variables
  if (
    process.env.MONGODB_USERNAME &&
    process.env.MONGODB_PASSWORD &&
    process.env.MONGODB_HOST
  ) {
    const port = process.env.MONGODB_PORT || "27017";
    const dbname = process.env.MONGODB_DBNAME || "growthbook";
    const extraArgs = process.env.MONGODB_EXTRA_ARGS || "?authSource=admin";
    MONGODB_URI = `mongodb://${process.env.MONGODB_USERNAME}:${process.env.MONGODB_PASSWORD}@${process.env.MONGODB_HOST}:${port}/${dbname}${extraArgs}`;
  }
}

if (!MONGODB_URI) {
  if (prod) {
    throw new Error(
      "Missing MONGODB_URI or required alternate environment variables to generate it",
    );
  }
  MONGODB_URI = "mongodb://root:password@localhost:27017/test?authSource=admin";
}

// For backwards compatibility, if no dbname is explicitly set, use "test" and add the authSource db.
// This matches the default behavior of the MongoDB driver 3.X, which changed when we updated to 4.X
if (MONGODB_URI.match(/:27017(\/)?$/)) {
  MONGODB_URI = trimEnd(MONGODB_URI, "/") + "/test?authSource=admin";
}
export { MONGODB_URI };

const RAW_APP_ORIGIN = process.env.APP_ORIGIN || "http://localhost:3000";
export const APP_ORIGIN = RAW_APP_ORIGIN.replace(/\/+$/, "");
export const IS_LOCALHOST = APP_ORIGIN.startsWith("http://localhost:");

const corsOriginRegex = process.env.CORS_ORIGIN_REGEX;
export const CORS_ORIGIN_REGEX = corsOriginRegex
  ? new RegExp(corsOriginRegex, "i")
  : null;

export const GOOGLE_OAUTH_CLIENT_ID = process.env.GOOGLE_OAUTH_CLIENT_ID || "";
export const GOOGLE_OAUTH_CLIENT_SECRET =
  process.env.GOOGLE_OAUTH_CLIENT_SECRET || "";

// Figma OAuth app credentials, used by the Visual Editor's "Figma →
// Variant" feature. The client_id is exposed to the extension (not
// secret); the client_secret stays server-side for the code↔token
// exchange. Empty when the org's deployment hasn't configured Figma.
export const FIGMA_OAUTH_CLIENT_ID = process.env.FIGMA_OAUTH_CLIENT_ID || "";
export const FIGMA_OAUTH_CLIENT_SECRET =
  process.env.FIGMA_OAUTH_CLIENT_SECRET || "";

export const S3_BUCKET = process.env.S3_BUCKET || "";
export const S3_REGION = process.env.S3_REGION || "us-east-1";
export const S3_DOMAIN =
  process.env.S3_DOMAIN || `https://${S3_BUCKET}.s3.amazonaws.com/`;
// Optional override for S3-compatible endpoints (MinIO, R2, etc.).
// Leave empty to use AWS S3.
export const S3_ENDPOINT = process.env.S3_ENDPOINT || "";

// Separate public, CDN-fronted bucket for visual-editor assets. Falls
// back to the private S3_BUCKET when not configured.
export const VISUAL_EDITOR_ASSETS_S3_BUCKET =
  process.env.VISUAL_EDITOR_ASSETS_S3_BUCKET || S3_BUCKET;
export const VISUAL_EDITOR_ASSETS_S3_REGION =
  process.env.VISUAL_EDITOR_ASSETS_S3_REGION || S3_REGION;
// Must be the long-lived public/CDN hostname — gets baked into
// visual-changeset DOM mutations and persisted forever.
export const VISUAL_EDITOR_ASSETS_S3_DOMAIN =
  process.env.VISUAL_EDITOR_ASSETS_S3_DOMAIN ||
  `https://${VISUAL_EDITOR_ASSETS_S3_BUCKET}.s3.amazonaws.com/`;
export const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "dev";
if (prod && ENCRYPTION_KEY === "dev") {
  throw new Error(
    "Cannot use ENCRYPTION_KEY=dev in production. Please set to a long random string.",
  );
}

export const GCS_BUCKET_NAME = process.env.GCS_BUCKET_NAME || "";
export const GCS_DOMAIN =
  process.env.GCS_DOMAIN ||
  `https://storage.googleapis.com/${GCS_BUCKET_NAME}/`;

// Visual-editor public-assets bucket (GCS variant). Falls back to the
// private GCS_BUCKET_NAME when not configured.
export const VISUAL_EDITOR_ASSETS_GCS_BUCKET_NAME =
  process.env.VISUAL_EDITOR_ASSETS_GCS_BUCKET_NAME || GCS_BUCKET_NAME;
export const VISUAL_EDITOR_ASSETS_GCS_DOMAIN =
  process.env.VISUAL_EDITOR_ASSETS_GCS_DOMAIN ||
  `https://storage.googleapis.com/${VISUAL_EDITOR_ASSETS_GCS_BUCKET_NAME}/`;

export const JWT_SECRET = process.env.JWT_SECRET || "dev";
if ((prod || !IS_LOCALHOST) && !IS_CLOUD && JWT_SECRET === "dev") {
  throw new Error(
    "Cannot use JWT_SECRET=dev in production. Please set to a long random string.",
  );
}

export const AWS_ASSUME_ROLE = process.env.AWS_ASSUME_ROLE || "";

// Optional override for the session-replay S3 bucket — replay payload chunks
// are stored in their own bucket so that the back-end's read role can be
// scoped separately from the general uploads bucket (`S3_BUCKET`). Leave
// empty to disable signed-URL session-replay reads.
export const S3_SESSION_REPLAY_BUCKET =
  process.env.S3_SESSION_REPLAY_BUCKET || "";
// Bucket for orgs whose managed warehouse (and therefore session-replay data)
// is provisioned in eu-west-1. Same read role as the default bucket.
export const S3_SESSION_REPLAY_BUCKET_EU =
  process.env.S3_SESSION_REPLAY_BUCKET_EU || "";
// Optional override for the role used to read the session-replay bucket. Falls
// back to AWS_ASSUME_ROLE when unset, so single-role setups need no extra env.
export const S3_SESSION_REPLAY_ASSUME_ROLE =
  process.env.S3_SESSION_REPLAY_ASSUME_ROLE || AWS_ASSUME_ROLE;

export const EMAIL_ENABLED = stringToBoolean(process.env.EMAIL_ENABLED);
export const EMAIL_HOST = process.env.EMAIL_HOST;
export const EMAIL_PORT = parseEnvInt(process.env.EMAIL_PORT, 587, {
  min: 0,
  max: 65535,
  name: "EMAIL_PORT",
});
export const EMAIL_HOST_USER = process.env.EMAIL_HOST_USER;
export const EMAIL_HOST_PASSWORD = process.env.EMAIL_HOST_PASSWORD;
export const EMAIL_FROM = process.env.EMAIL_FROM;
export const SITE_MANAGER_EMAIL = process.env.SITE_MANAGER_EMAIL;

export const SLACK_SIGNING_SECRET = process.env.SLACK_SIGNING_SECRET || "";
export const SLACK_CLIENT_ID = process.env.SLACK_CLIENT_ID || "";
export const SLACK_CLIENT_SECRET = process.env.SLACK_CLIENT_SECRET || "";

// Internal-only: incoming webhook URL for forwarding NPS survey responses to
// GrowthBook's own Slack. Only set on GrowthBook Cloud — self-hosted and Cloud
// users never see this, and nothing is sent unless it's configured.
export const NPS_SLACK_WEBHOOK = process.env.NPS_SLACK_WEBHOOK || "";

const testConn = process.env.POSTGRES_TEST_CONN;
export const POSTGRES_TEST_CONN = testConn ? JSON.parse(testConn) : {};

export const JOB_TIMEOUT_MS = parseEnvInt(
  process.env.JOB_TIMEOUT_MS,
  2 * 60 * 60 * 1000,
  { min: 1, name: "JOB_TIMEOUT_MS" },
); // Defaults to 2 hours

/** How long a Feature Flag's evaluations result is reused when its Data Source doesn't set one, in minutes (default 60). 0 means results aren't saved. */
export const FEATURE_DIAGNOSTICS_CACHE_MINUTES = parseEnvInt(
  process.env.FEATURE_DIAGNOSTICS_CACHE_MINUTES,
  60,
  { min: 0, name: "FEATURE_DIAGNOSTICS_CACHE_MINUTES" },
);

/** The shortest cache time a Data Source can set for evaluations results, in minutes (default 15 on cloud, 0 on self-hosted). */
export const FEATURE_DIAGNOSTICS_MIN_CACHE_MINUTES = parseEnvInt(
  process.env.FEATURE_DIAGNOSTICS_MIN_CACHE_MINUTES,
  IS_CLOUD ? 15 : 0,
  { min: 0, name: "FEATURE_DIAGNOSTICS_MIN_CACHE_MINUTES" },
);

/**
 * How often the live evaluations visualization refreshes on self-hosted, as
 * JSON like `{"withData":5000,"withoutData":15000,"unfocused":60000}` in
 * milliseconds; a missing key keeps its default and 0 turns polling off. Cloud
 * reads the `feature-usage-auto-refresh-interval` GrowthBook flag instead.
 */
const featureDiagnosticsLiveRefreshString =
  process.env.FEATURE_DIAGNOSTICS_LIVE_REFRESH;
let featureDiagnosticsLiveRefresh = DEFAULT_FEATURE_USAGE_LIVE_REFRESH;
try {
  if (featureDiagnosticsLiveRefreshString) {
    featureDiagnosticsLiveRefresh = readFeatureUsageLiveRefresh(
      featureUsageLiveRefreshValidator
        .strict()
        .parse(JSON.parse(featureDiagnosticsLiveRefreshString)),
    );
  }
} catch (error) {
  throw Error(
    `FEATURE_DIAGNOSTICS_LIVE_REFRESH in env file is malformed: ${error.message}`,
  );
}
export const FEATURE_DIAGNOSTICS_LIVE_REFRESH = featureDiagnosticsLiveRefresh;

// Upper bound for the per-webhook request timeout users can configure
export const MAX_WEBHOOK_TIMEOUT_SECONDS = parseEnvInt(
  process.env.MAX_WEBHOOK_TIMEOUT_SECONDS,
  DEFAULT_MAX_WEBHOOK_TIMEOUT_SECONDS,
  { min: 1, name: "MAX_WEBHOOK_TIMEOUT_SECONDS" },
);

// Must exceed the idle timeout of any load balancer in front of us, or the LB
// reuses connections we already closed and returns spurious 502s to clients.
export const KEEP_ALIVE_TIMEOUT_MS = parseEnvInt(
  process.env.KEEP_ALIVE_TIMEOUT_MS,
  60 * 60 * 1000 + 5000,
  { min: 1, name: "KEEP_ALIVE_TIMEOUT_MS" },
);

export const FASTLY_API_TOKEN = process.env.FASTLY_API_TOKEN || "";
export const FASTLY_SERVICE_ID = process.env.FASTLY_SERVICE_ID || "";

// Update results every X hours
export const EXPERIMENT_REFRESH_FREQUENCY = parseEnvInt(
  process.env.EXPERIMENT_REFRESH_FREQUENCY,
  6,
  { min: 1, name: "EXPERIMENT_REFRESH_FREQUENCY" },
);

export const DEFAULT_CONVERSION_WINDOW_HOURS = parseEnvInt(
  process.env.DEFAULT_CONVERSION_WINDOW_HOURS,
  DEFAULT_METRIC_WINDOW_HOURS,
  { min: 1, name: "DEFAULT_CONVERSION_WINDOW_HOURS" },
);

// Update metrics every X hours
export const METRIC_REFRESH_FREQUENCY = parseEnvInt(
  process.env.METRIC_REFRESH_FREQUENCY,
  24,
  { min: 1, name: "METRIC_REFRESH_FREQUENCY" },
);

export const AUTO_SLICE_UPDATE_FREQUENCY_HOURS = parseEnvInt(
  process.env.AUTO_SLICE_UPDATE_FREQUENCY_HOURS,
  168,
  { min: 1, name: "AUTO_SLICE_UPDATE_FREQUENCY_HOURS" },
); // Default: 7 days

export const FACT_TABLE_COLUMNS_REFRESH_FREQUENCY_HOURS = parseEnvInt(
  process.env.FACT_TABLE_COLUMNS_REFRESH_FREQUENCY_HOURS,
  168,
  { min: 1, name: "FACT_TABLE_COLUMNS_REFRESH_FREQUENCY_HOURS" },
); // Default: 7 days

export const QUERY_CACHE_TTL_MINS = parseEnvInt(
  process.env.QUERY_CACHE_TTL_MINS,
  60,
  { min: 0, name: "QUERY_CACHE_TTL_MINS" },
);

// When importing past experiments, limit to this number of days:
export const IMPORT_LIMIT_DAYS = parseEnvInt(
  process.env.IMPORT_LIMIT_DAYS,
  365,
  {
    min: 1,
    name: "IMPORT_LIMIT_DAYS",
  },
);

// cache control currently feature only /api/features/*
export const CACHE_CONTROL_MAX_AGE = parseEnvInt(
  process.env.CACHE_CONTROL_MAX_AGE,
  30,
  { min: 0, name: "CACHE_CONTROL_MAX_AGE" },
);
export const CACHE_CONTROL_STALE_WHILE_REVALIDATE = parseEnvInt(
  process.env.CACHE_CONTROL_STALE_WHILE_REVALIDATE,
  3600,
  { min: 0, name: "CACHE_CONTROL_STALE_WHILE_REVALIDATE" },
);
export const CACHE_CONTROL_STALE_IF_ERROR = parseEnvInt(
  process.env.CACHE_CONTROL_STALE_IF_ERROR,
  36000,
  { min: 0, name: "CACHE_CONTROL_STALE_IF_ERROR" },
);

// remote Eval Edge
export const REMOTE_EVAL_EDGE_HOST = process.env.REMOTE_EVAL_EDGE_HOST;
export const REMOTE_EVAL_EDGE_API_TOKEN =
  process.env.REMOTE_EVAL_EDGE_API_TOKEN;

// update Feature every

export const CRON_ENABLED = !stringToBoolean(process.env.CRON_DISABLED);

export const SENTRY_DSN = process.env.SENTRY_DSN || "";

// OTLP traces of the app's own AI calls and jobs, e.g. GrowthBook's /v1/traces.
export const INGESTOR_TRACES_ENDPOINT =
  process.env.INGESTOR_TRACES_ENDPOINT || "";
export const INGESTOR_TRACES_CLIENT_KEY =
  process.env.INGESTOR_TRACES_CLIENT_KEY || "";

export const STORE_SEGMENTS_IN_MONGO = stringToBoolean(
  process.env.STORE_SEGMENTS_IN_MONGO,
);

// If set to false AND using a config file, don't allow creating metric via the UI
export const ALLOW_CREATE_METRICS = stringToBoolean(
  process.env.ALLOW_CREATE_METRICS,
);

// Unset on self-hosted: organizations already using visual editor or URL
// redirect experiments keep them, but nothing new can be turned on.
const allowAutoExperiments = process.env.ALLOW_AUTO_EXPERIMENTS;
export const AUTO_EXPERIMENTS_MODE: AutoExperimentsMode =
  IS_CLOUD || stringToBoolean(allowAutoExperiments)
    ? "allowed"
    : allowAutoExperiments
      ? "disabled"
      : "existing-only";

// If set to false AND using a config file, don't allow creating dimension via the UI
export const ALLOW_CREATE_DIMENSIONS = stringToBoolean(
  process.env.ALLOW_CREATE_DIMENSIONS,
);

export const API_ALLOW_SKIP_PAGINATION = stringToBoolean(
  process.env.API_ALLOW_SKIP_PAGINATION,
);

export const API_RATE_LIMIT_MAX = parseEnvInt(
  process.env.API_RATE_LIMIT_MAX,
  60,
  { min: 1, name: "API_RATE_LIMIT_MAX" },
);
export const API_RATE_LIMIT_MAX_BY_KEY = parseEnvIntMap(
  process.env.API_RATE_LIMIT_MAX_BY_KEY,
  { min: 1, name: "API_RATE_LIMIT_MAX_BY_KEY" },
);
export const API_RATE_LIMIT_SEPARATE_WRITES = stringToBoolean(
  process.env.API_RATE_LIMIT_SEPARATE_WRITES,
);
export const API_RATE_LIMIT_SEPARATE_REQUESTERS = stringToBoolean(
  process.env.API_RATE_LIMIT_SEPARATE_REQUESTERS,
);

// Opt-in: the bulk experiment results export reads and hydrates every analysis
// on every snapshot it returns, so it stays off unless a deployment enables it.
export const EXPERIMENT_BULK_RESULTS_ENABLED = stringToBoolean(
  process.env.EXPERIMENT_BULK_RESULTS_ENABLED,
);

export const EXPERIMENT_BULK_RESULTS_RATE_LIMIT_MAX = parseEnvInt(
  process.env.EXPERIMENT_BULK_RESULTS_RATE_LIMIT_MAX,
  60,
  { min: 1, name: "EXPERIMENT_BULK_RESULTS_RATE_LIMIT_MAX" },
);

// Defines the User-Agent header for all requests made by the API
export const API_USER_AGENT =
  process.env.API_USER_AGENT ||
  (IS_CLOUD ? "GrowthBook Cloud (https://app.growthbook.io)" : "GrowthBook");

// Add a default secret access key via an environment variable
// Only allowed while self-hosting and not multi org
let secretAPIKey = IS_MULTI_ORG ? "" : process.env.SECRET_API_KEY || "";
// Don't allow using "dev" (default value) in prod
if ((prod || !IS_LOCALHOST) && secretAPIKey === "dev") {
  secretAPIKey = "";
  // eslint-disable-next-line
  console.error(
    "SECRET_API_KEY must be set to a secure value in production. Disabling access.",
  );
}
export const SECRET_API_KEY = secretAPIKey;

// Docs search for agents, proxied to Mintlify.
export const MINTLIFY_ASSISTANT_API_KEY =
  process.env.MINTLIFY_ASSISTANT_API_KEY || "";
export const MINTLIFY_DOCS_DOMAIN =
  process.env.MINTLIFY_DOCS_DOMAIN || "growthbook-ea15456d";
// Per caller, per docs route; search and page each get this many a minute.
export const DOCS_LOOKUP_RATE_LIMIT_MAX = parseEnvInt(
  process.env.DOCS_LOOKUP_RATE_LIMIT_MAX,
  30,
  { min: 1, name: "DOCS_LOOKUP_RATE_LIMIT_MAX" },
);

// Fallback provider API keys, so a self-hosted install can be configured
// entirely from the environment. See services/aiCredentials.ts for precedence.
export const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";
export const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "";
export const XAI_API_KEY = process.env.XAI_API_KEY || "";
export const MISTRAL_API_KEY = process.env.MISTRAL_API_KEY || "";
export const GOOGLE_AI_API_KEY = process.env.GOOGLE_AI_API_KEY || "";
// Gemini (Google AI Studio) — used by the visual editor's image-gen endpoint.
// GEMINI_API_KEY is the legacy name for GOOGLE_AI_API_KEY.
export const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
// Pin a specific model ID — if your key returns 404, hit
// /v1beta/models to find an ID your account has access to and override.
export const GEMINI_IMAGE_MODEL =
  process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";

// Self-hosted only: extra AI Assistant skills, layered over the built-ins.
export const AGENT_SKILLS_DIR = IS_CLOUD
  ? ""
  : process.env.AGENT_SKILLS_DIR || "";
// Kraken.io credentials — AI-generated images are resized + re-encoded to
// WebP via the Kraken API instead of any in-process codec (sharp/wasm-vips),
// which proved unreliable in production. When unset, optimization is skipped
// and the original image is uploaded untouched.
export const KRAKEN_API_KEY = process.env.KRAKEN_API_KEY || "";
export const KRAKEN_API_SECRET = process.env.KRAKEN_API_SECRET || "";
// Kill-switch: when true, skip AI-image optimization entirely and upload
// the original (larger but functional) image. Instant escape hatch — no
// code change needed.
export const DISABLE_AI_IMAGE_OPTIMIZATION = stringToBoolean(
  process.env.DISABLE_AI_IMAGE_OPTIMIZATION,
);
// Wall-clock cap (ms) for the full Kraken round-trip (upload + result
// download). On timeout we abort and fall back to the original image.
export const AI_IMAGE_OPTIMIZATION_TIMEOUT_MS = parseEnvInt(
  process.env.AI_IMAGE_OPTIMIZATION_TIMEOUT_MS,
  20000,
  { name: "AI_IMAGE_OPTIMIZATION_TIMEOUT_MS", min: 1000, max: 120000 },
);
// This is typically used for the Proxy Server, which only requires readonly access
export const SECRET_API_KEY_ROLE =
  process.env.SECRET_API_KEY_ROLE || "readonly";
export const PROXY_ENABLED = stringToBoolean(process.env.PROXY_ENABLED);
export const PROXY_HOST_INTERNAL = process.env.PROXY_HOST_INTERNAL || "";
export const PROXY_HOST_PUBLIC = process.env.PROXY_HOST_PUBLIC || "";

// global webhooks
const webhooksString = process.env.WEBHOOKS;
const webhooksValidator = z.array(
  z
    .object({
      url: z.string(),
      headers: z.unknown().optional(),
      signingKey: z.string().optional(),
      method: z
        .enum(["GET", "POST", "PUT", "DELETE", "PATCH", "PURGE"])
        .optional(),
      sendPayload: z.boolean().optional(),
      payloadFormat: z
        .enum([
          "standard",
          "standard-no-payload",
          "sdkPayload",
          "edgeConfig",
          "edgeConfigUnescaped",
          "vercelNativeIntegration",
          "none",
        ])
        .optional(),
      payloadKey: z.string().optional(),
    })
    .strict(),
);
let webhooks: z.infer<typeof webhooksValidator> = [];
try {
  webhooks = webhooksString
    ? webhooksValidator.parse(JSON.parse(webhooksString))
    : [];
} catch (error) {
  throw Error(`webhooks in env file is malformed: ${error.message}`);
}
export const WEBHOOKS = webhooks;
export const WEBHOOK_PROXY = process.env.WEBHOOK_PROXY || "";
export const SNOWFLAKE_PROXY = process.env.SNOWFLAKE_PROXY || "";

export const EPPO_API_BASE_URL =
  process.env.EPPO_API_BASE_URL || "https://eppo.cloud/api/v1/";

/**
 * Allows custom configuration of the trust proxy settings as
 * described in the docs: https://expressjs.com/en/5x/api.html#trust.proxy.options.table
 *
 * Supports true/false for boolean values.
 * Supports integer values to trust the nth hop from the front-facing proxy server as the client.
 * All other truthy values will be used verbatim.
 */
const getTrustProxyConfig = (): boolean | string | number => {
  const value = process.env.EXPRESS_TRUST_PROXY_OPTS;

  // If no value set, return false
  if (!value) {
    return false;
  }

  // Lower-cased value to enable easier boolean config
  const lowerCasedValue = value.toLowerCase();
  if (lowerCasedValue === "true") return true;
  if (lowerCasedValue === "false") return false;

  // Check for nth hop config
  //    Trust the nth hop from the front-facing proxy server as the client.
  if (value.match(/^[0-9]+$/)) {
    return parseInt(value);
  }

  // If not a recognized boolean format or a valid integer, return value verbatim
  return value;
};

export const EXPRESS_TRUST_PROXY_OPTS = getTrustProxyConfig();

// If a request proxy is configured using environment variables
export const USE_PROXY =
  !!process.env.http_proxy ||
  !!process.env.https_proxy ||
  !!process.env.HTTPS_PROXY;

export const SUPERADMIN_DEFAULT_ROLE =
  process.env.SUPERADMIN_DEFAULT_ROLE ?? "readonly";

// Super admin only applies to logins whose IdP `sub` starts with this (e.g. "google-oauth2|")
export const SUPER_ADMIN_AUTH_SUB_PREFIX =
  process.env.SUPER_ADMIN_AUTH_SUB_PREFIX ?? "";

// Ends the deprecated proxy reads a super admin's personal access token still gets
export const DISABLE_LEGACY_PROXY_SUPER_ADMIN_PAT = stringToBoolean(
  process.env.DISABLE_LEGACY_PROXY_SUPER_ADMIN_PAT,
);

export const CLOUD_SECRET = process.env.CLOUD_SECRET ?? "";

// Note: the Visual Editor relies on the information in this path, so disabling it will prevent some features from working correctly.
export const DISABLE_API_ROOT_PATH = stringToBoolean(
  process.env.DISABLE_API_ROOT_PATH,
);

export const GB_SDK_ID = prod ? GB_SDK_ID_PROD : GB_SDK_ID_DEV;

export type SecretsReplacer = (<T extends string | Record<string, string>>(
  s: T,
  options?: {
    encode?: (s: string) => string;
  },
) => T) & {
  // Puts the reference back wherever a value appears, for anything stored or logged
  redact: (text: string) => string;
};

// The origin a webhook URL resolves to once its secrets are filled in, which
// is where the request goes. Null when the URL can't be rendered.
export function renderedWebhookOrigin(
  url: string,
  secrets: Record<string, string>,
): string | null {
  try {
    return new URL(
      secretsReplacer(secrets)(url, { encode: encodeURIComponent }),
    ).origin;
  } catch {
    return null;
  }
}

export const secretsReplacer = (
  secrets: Record<string, string>,
): SecretsReplacer => {
  // Longest first, so a value inside another can't split it
  const byLength = Object.entries(secrets)
    .filter(([, value]) => !!value)
    .sort(([, a], [, b]) => b.length - a.length);
  // Only a value this replacer filled in can come back in a response or error,
  // so a short value the webhook never used can't rewrite unrelated text
  const used = new Set<string>();
  const redact = (text: string) =>
    byLength
      .filter(([key]) => used.has(key))
      .reduce((out, [key, value]) => {
        const encoded = encodeURIComponent(value);
        // A failed request's message quotes the URL with `'` escaped as well
        return [value, encoded, encoded.replace(/'/g, "%27")].reduce(
          (masked, form) => masked.split(form).join(`{{${key}}}`),
          out,
        );
      }, text);

  const replace = ((s, options) => {
    const encode = options?.encode || ((s: string) => s);

    const stringReplacer = (s: string) =>
      s.replace(
        WEBHOOK_SECRET_REFERENCE,
        (_match, open: string, reference: string, close: string) => {
          const key = webhookSecretKey(reference);
          if (!Object.prototype.hasOwnProperty.call(secrets, key)) {
            throw new Error(`"${key}" not defined`);
          }
          used.add(key);
          const value = encode(secrets[key]);
          // Handlebars rendered `{{{ KEY }}}` like `{{ KEY }}`; a lone brace is literal
          return open && close ? value : open + value + close;
        },
      );

    if (typeof s === "string") return stringReplacer(s);

    return Object.keys(s).reduce<Record<string, string>>(
      (obj, key) => ({
        ...obj,
        [stringReplacer(key)]: stringReplacer(s[key]),
      }),
      {},
    );
  }) as SecretsReplacer;
  return Object.assign(replace, { redact });
};
