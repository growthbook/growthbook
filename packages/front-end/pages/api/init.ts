import path from "path";
import fs from "fs";
import { NextApiRequest, NextApiResponse } from "next";
import {
  parseEnvInt,
  stringToBoolean,
  type AutoExperimentsMode,
} from "shared/util";

export interface EnvironmentInitValue {
  telemetry: "debug" | "enable" | "disable" | "enable-with-debug";
  cloud: boolean;
  isMultiOrg?: boolean;
  allowSelfOrgCreation: boolean;
  showMultiOrgSelfSelector: boolean;
  appOrigin: string;
  apiHost: string;
  s3domain: string;
  gcsDomain: string;
  cdnHost: string;
  config: "file" | "db";
  defaultConversionWindowHours: number;
  environment: string;
  build?: {
    sha: string;
    date: string;
    lastVersion: string;
  };
  sentryDSN: string;
  usingSSO: boolean;
  storeSegmentsInMongo: boolean;
  allowCreateMetrics: boolean;
  autoExperimentsMode: AutoExperimentsMode;
  allowCreateDimensions: boolean;
  superadminDefaultRole: string;
  ingestorOverride: string;
  stripePublishableKey: string;
  experimentRefreshFrequency: number;
  autoSliceUpdateFrequencyHours: number;
  hasOpenAIKey?: boolean;
  hasAnthropicKey?: boolean;
  hasXaiKey?: boolean;
  hasMistralKey?: boolean;
  hasGoogleAIKey?: boolean;
  uploadMethod: "local" | "s3" | "google-cloud";
  interleavingEnabled: boolean;
  // Development only: app feature flags forced on, so a local checkout can try
  // a feature without changing its flag in GrowthBook.
  forcedFeatures: string[];
}

// Get env variables at runtime on the front-end while still using SSG
export default function handler(req: NextApiRequest, res: NextApiResponse) {
  const {
    APP_ORIGIN,
    API_HOST,
    S3_DOMAIN,
    S3_BUCKET,
    GCS_DOMAIN,
    GCS_BUCKET_NAME,
    CDN_HOST,
    IS_CLOUD,
    IS_MULTI_ORG,
    INGESTOR_HOST,
    ALLOW_SELF_ORG_CREATION,
    SHOW_MULTI_ORG_SELF_SELECTOR,
    DISABLE_TELEMETRY,
    DEFAULT_CONVERSION_WINDOW_HOURS,
    NEXT_PUBLIC_SENTRY_DSN,
    NODE_ENV,
    SSO_CONFIG,
    STORE_SEGMENTS_IN_MONGO,
    ALLOW_CREATE_METRICS,
    ALLOW_AUTO_EXPERIMENTS,
    ALLOW_CREATE_DIMENSIONS,
    ENABLE_INTERLEAVING,
    SUPERADMIN_DEFAULT_ROLE,
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
    EXPERIMENT_REFRESH_FREQUENCY,
    AUTO_SLICE_UPDATE_FREQUENCY_HOURS,
    OPENAI_API_KEY,
    ANTHROPIC_API_KEY,
    XAI_API_KEY,
    MISTRAL_API_KEY,
    GOOGLE_AI_API_KEY,
    UPLOAD_METHOD,
    FORCED_FEATURES,
  } = process.env;

  // Use process.cwd() which returns the front-end directory (set via ecosystem.config.js cwd)
  // Go 2 levels up to reach the workspace/app root where buildinfo and config directories live
  const rootPath = path.join(process.cwd(), "..", "..");

  const hasConfigFile = fs.existsSync(
    path.join(rootPath, "config", "config.yml"),
  );

  const build = {
    sha: "",
    date: "",
    lastVersion: "",
  };
  if (fs.existsSync(path.join(rootPath, "buildinfo", "SHA"))) {
    build.sha = fs
      .readFileSync(path.join(rootPath, "buildinfo", "SHA"))
      .toString()
      .trim();
  }
  if (fs.existsSync(path.join(rootPath, "buildinfo", "DATE"))) {
    build.date = fs
      .readFileSync(path.join(rootPath, "buildinfo", "DATE"))
      .toString()
      .trim();
  }

  // Read version from package.json
  try {
    const packageJSONPath = path.join(rootPath, "package.json");
    if (fs.existsSync(packageJSONPath)) {
      const json = JSON.parse(fs.readFileSync(packageJSONPath).toString());
      build.lastVersion = json.version;
    }
  } catch (e) {
    // Ignore errors here, not important
  }

  const body: EnvironmentInitValue = {
    appOrigin: (APP_ORIGIN || "http://localhost:3000").replace(/\/+$/, ""),
    apiHost: (API_HOST || "http://localhost:3100").replace(/\/+$/, ""),
    s3domain:
      S3_DOMAIN || (S3_BUCKET ? `https://${S3_BUCKET}.s3.amazonaws.com/` : ""),
    gcsDomain:
      GCS_DOMAIN ||
      (GCS_BUCKET_NAME
        ? `https://storage.googleapis.com/${GCS_BUCKET_NAME}/`
        : ""),
    cdnHost: CDN_HOST || "",
    cloud: stringToBoolean(IS_CLOUD),
    isMultiOrg: stringToBoolean(IS_MULTI_ORG),
    allowSelfOrgCreation: stringToBoolean(ALLOW_SELF_ORG_CREATION),
    showMultiOrgSelfSelector: stringToBoolean(
      SHOW_MULTI_ORG_SELF_SELECTOR,
      true,
    ),
    config: hasConfigFile ? "file" : "db",
    allowCreateMetrics: !hasConfigFile || stringToBoolean(ALLOW_CREATE_METRICS),
    autoExperimentsMode:
      stringToBoolean(IS_CLOUD) || stringToBoolean(ALLOW_AUTO_EXPERIMENTS)
        ? "allowed"
        : ALLOW_AUTO_EXPERIMENTS
          ? "disabled"
          : "existing-only",
    allowCreateDimensions:
      !hasConfigFile || stringToBoolean(ALLOW_CREATE_DIMENSIONS),
    interleavingEnabled: stringToBoolean(ENABLE_INTERLEAVING),
    build,
    environment: NODE_ENV || "development",
    defaultConversionWindowHours: parseEnvInt(
      DEFAULT_CONVERSION_WINDOW_HOURS,
      72,
      { min: 1, name: "DEFAULT_CONVERSION_WINDOW_HOURS" },
    ),
    telemetry:
      DISABLE_TELEMETRY === "debug"
        ? "debug"
        : DISABLE_TELEMETRY === "enable-with-debug"
          ? "enable-with-debug"
          : DISABLE_TELEMETRY
            ? "disable"
            : "enable",
    sentryDSN: NEXT_PUBLIC_SENTRY_DSN || "",
    usingSSO: !!SSO_CONFIG, // No matter what SSO_CONFIG is set to we want it to count as using it.
    storeSegmentsInMongo: stringToBoolean(STORE_SEGMENTS_IN_MONGO),
    superadminDefaultRole: SUPERADMIN_DEFAULT_ROLE || "readonly",
    ingestorOverride: INGESTOR_HOST || "",
    stripePublishableKey: NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || "",
    experimentRefreshFrequency: parseEnvInt(EXPERIMENT_REFRESH_FREQUENCY, 6, {
      min: 1,
      name: "EXPERIMENT_REFRESH_FREQUENCY",
    }),
    autoSliceUpdateFrequencyHours: parseEnvInt(
      AUTO_SLICE_UPDATE_FREQUENCY_HOURS,
      168,
      { min: 1, name: "AUTO_SLICE_UPDATE_FREQUENCY_HOURS" },
    ), // Default: 168 hours (7 days)
    hasOpenAIKey: !!OPENAI_API_KEY || false,
    hasAnthropicKey: !!ANTHROPIC_API_KEY || false,
    hasXaiKey: !!XAI_API_KEY || false,
    hasMistralKey: !!MISTRAL_API_KEY || false,
    hasGoogleAIKey: !!GOOGLE_AI_API_KEY || false,
    uploadMethod: (UPLOAD_METHOD || "local") as "local" | "s3" | "google-cloud",
    forcedFeatures:
      NODE_ENV === "production"
        ? []
        : (FORCED_FEATURES || "")
            .split(",")
            .map((key) => key.trim())
            .filter(Boolean),
  };

  const cacheControl =
    body.environment === "production"
      ? "max-age=3600"
      : "no-cache, no-store, must-revalidate";

  res.setHeader("Cache-Control", cacheControl).status(200).json(body);
}
