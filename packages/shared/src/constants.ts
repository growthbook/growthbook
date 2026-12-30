import { FactMetricType } from "shared/types/fact-table";
import { EntityEvents, EventTypes } from "shared/types/audit";
import type { QueryType } from "shared/types/query";
import {
  ApprovalFlowConfigurations,
  LearningStatus,
} from "shared/types/organization";

// The object property that carries a JSON constant's `$extends` reference list.
// Single source of truth shared by the resolver (sdk-versioning/resolveConstants)
// and the reference detector (validators/constant) so they can't drift.
export const CONSTANT_EXTENDS_KEY = "$extends";

// The single NAT gateway address all GrowthBook Cloud egress leaves from; keep in sync with docs/ip-addresses.mdx.
export const CLOUD_EGRESS_IP = "52.70.79.40";

// Product analytics and SQL Explorer result rows can contain PII, so they are
// removed this many days after they were produced.
export const PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS = 30;
export const PRODUCT_ANALYTICS_RETENTION_QUERY_TYPES = [
  "productAnalyticsExploration",
  "askDataAgentQuery",
] as const satisfies readonly QueryType[];

export const GB_SDK_ID_DEV = "sdk-UmQ03OkUDAu7Aox";
export const GB_SDK_ID_PROD = "sdk-ueFMOgZ2daLa0M";

export const DEFAULT_STATS_ENGINE = "bayesian" as const;
export const DEFAULT_METRIC_HISTOGRAM_BINS = 25;
export const DEFAULT_CONFIDENCE_LEVEL = 0.95;
// Applied only to newly created organizations; existing orgs keep DEFAULT_CONFIDENCE_LEVEL.
export const NEW_ORG_DEFAULT_CONFIDENCE_LEVEL = 0.975;
export const DEFAULT_P_VALUE_THRESHOLD = 0.05;
export const BAYESIAN_CREDIBLE_INTERVAL_ALPHA = 0.05;
export const DEFAULT_P_VALUE_CORRECTION = null;
export const DEFAULT_P_VALUE_THRESHOLD_FOR_COVARIATE_IMBALANCE = 0.001;
export const DEFAULT_GUARDRAIL_ALPHA = 0.05; //used for early stopping for safe
// Metric defaults
export const DEFAULT_METRIC_WINDOW = "conversion";
export const DEFAULT_FACT_METRIC_WINDOW = "";
export const DEFAULT_METRIC_WINDOW_DELAY_HOURS = 0;
export const DEFAULT_METRIC_WINDOW_HOURS = 72;
export const DEFAULT_METRIC_CAPPING = "";
export const DEFAULT_METRIC_CAPPING_VALUE = 0;
export const DEFAULT_WIN_RISK_THRESHOLD = 0.0025;
export const DEFAULT_LOSE_RISK_THRESHOLD = 0.0125;
export const DEFAULT_MAX_METRIC_SLICE_LEVELS = 20;

// Bayesian prior
export const DEFAULT_PROPER_PRIOR_STDDEV = 0.3;

export const DEFAULT_MAX_PERCENT_CHANGE = 0.5;
export const DEFAULT_MIN_PERCENT_CHANGE = 0.005;
export const DEFAULT_MIN_SAMPLE_SIZE = 150;
export const DEFAULT_TARGET_MDE = 0.1;

// Regression Adjustment (CUPED):
export const DEFAULT_REGRESSION_ADJUSTMENT_ENABLED = false;
export const DEFAULT_REGRESSION_ADJUSTMENT_DAYS = 14;

// Sequential Testing:
export const DEFAULT_SEQUENTIAL_TESTING_ENABLED = false;
export const DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER = 5000;

// Post-Stratification:
export const DEFAULT_POST_STRATIFICATION_ENABLED = true;

// Lookback Override:
export const DEFAULT_LOOKBACK_OVERRIDE_VALUE_UNIT = "days";
export const DEFAULT_LOOKBACK_OVERRIDE_VALUE_DAYS = 14;
export const DEFAULT_TOP_VALUES_LOOKBACK_VALUE = 14;
export const DEFAULT_TOP_VALUES_LOOKBACK_UNIT = "days";
export const MANAGED_WAREHOUSE_MAX_TOP_VALUES_LOOKBACK_DAYS = 7;

// Query settings
export const DEFAULT_TEST_QUERY_DAYS = 30;
export const DEFAULT_USE_STICKY_BUCKETING = false;

export const DEFAULT_STICKY_BUCKETING_ON_BY_DEFAULT = true;

// Dimension name constants:
export const EXPOSURE_DATE_DIMENSION_NAME = "dim_exposure_date";
export const BANDIT_SRM_DIMENSION_NAME = "gb_internal_bandit_srm";

/** SQL column prefix for contextual bandit attributes after bucketing. */
export const ATTR_CB_PREFIX = "attr_cb_";
/** SQL column prefix for first-exposure raw contextual bandit attributes (pre-bucketing). */
export const ATTR_CB_RAW_PREFIX = "attr_cb_raw_";
/** Bucket value for low-traffic / merged contextual bandit attribute slices. */
export const CONTEXTUAL_BANDIT_COMBINED_ATTRIBUTE_VALUE = "Combined";
/**
 * Minimum total units a variation needs to participate in contextual bandit tree
 * construction.
 */
export const MIN_UNITS_PER_VARIATION = 100;
/** Per-variation minimum units applied within a single contextual bandit leaf. */
export const MIN_UNITS_PER_VARIATION_LEAF_GRANULARITY = 100;
export const AUTOMATIC_DIMENSION_OTHER_NAME = "__Other__";
export const NULL_ATTRIBUTE_VALUE = "__NULL_ATTRIBUTE";
export const NULL_DIMENSION_VALUE = "__NULL_DIMENSION";
export const NULL_VARIATION_VALUE = "__NULL_VARIATION";
export const NULL_DIMENSION_DISPLAY = "NULL (unset)";
export const DIMENSION_NULL_LABEL_MAX_LENGTH = 100;
export const PRECOMPUTED_DIMENSION_PREFIX = "precomputed:";
export const MAX_PRECOMPUTED_UNIT_DIMENSIONS = 3;
export const MAX_CLUSTER_SUBUNIT_DIMENSIONS = MAX_PRECOMPUTED_UNIT_DIMENSIONS;

// Max length for entity description fields (features, experiments, metrics, etc.)
export const MAX_DESCRIPTION_LENGTH = 10000;
export const MAX_SAVED_GROUP_DESCRIPTION_LENGTH = 100;
export const FEATURE_KEY_PATTERN = "^[a-zA-Z0-9_.:\\|\\-]+$";
export const FEATURE_KEY_PATTERN_ERROR =
  "Feature keys can only include letters, numbers, and the characters _, -, ., :, and |.";
// Colors:
// export const variant_null = "#999";
// export const variant_0 = "#4f69ff";
// export const variant_1 = "#03d1ca";
// export const variant_2 = "#fd7e14";
// export const variant_3 = "#e83e8c";

export const GROWTHBOOK_SECURE_ATTRIBUTE_SALT = "eg8amUur5GunJXCfgjwB";

export const OWNER_JOB_TITLES = {
  engineer: "Engineer",
  dataScientist: "Data & Analytics",
  projectManager: "PM",
  marketer: "Marketer",
  designer: "Designer",
  other: "Other",
} as const;

export const USAGE_INTENTS = {
  featureFlags: "Feature Flags",
  experiments: "Experiments",
  productAnalytics: "Product Analytics",
} as const;

export const INDUSTRIES = {
  b2bSaas: "B2B SaaS",
  consumerApps: "Consumer Apps",
  ecommerce: "E-commerce",
  education: "Education",
  financialServices: "Financial Services",
  gaming: "Gaming",
  healthcare: "Healthcare",
  marketplace: "Marketplace",
  media: "Media",
  travel: "Travel",
  other: "Other",
} as const;

// Health
export const DEFAULT_MULTIPLE_EXPOSURES_ENOUGH_DATA_THRESHOLD = 10;
export const DEFAULT_MULTIPLE_EXPOSURES_THRESHOLD = 0.01;
// Built-in saved filter on the exposure logs: units that saw several variations
export const MULTIPLE_EXPOSURES_ROW_FILTER_ID = "multiple_exposures";
export const DEFAULT_CLUSTER_ISSUE_THRESHOLD = 0.01;
export const DEFAULT_MIN_CLUSTERS_PER_VARIATION = 20;
export const DEFAULT_MAX_CLUSTER_SHARE = 0.2;

export const DEFAULT_SRM_MINIMINUM_COUNT_PER_VARIATION = 8;
export const DEFAULT_SRM_BANDIT_MINIMINUM_COUNT_PER_VARIATION = 5;
export const DEFAULT_SRM_THRESHOLD = 0.001;

export const DEFAULT_DECISION_FRAMEWORK_ENABLED = false;

// How recent the end date of an experiment's results must be for an update
// that didn't choose a scope to compute only its newly added metrics.
export const DEFAULT_NEW_METRICS_UPDATE_WINDOW_HOURS = 4;

// Default statuses for saved learnings (insights). Orgs can customize the
// list in General Settings → Experiment Settings. Status IDs are persisted
// on each saved learning, so they must remain stable across renames.
export const DEFAULT_LEARNING_STATUSES: LearningStatus[] = [
  { id: "emerging", label: "Emerging", color: "blue" },
  { id: "supported", label: "Supported", color: "amber" },
  { id: "confirmed", label: "Confirmed", color: "green" },
  { id: "rejected", label: "Rejected", color: "red" },
];

// Power
export const DEFAULT_EXPERIMENT_MIN_LENGTH_DAYS = 3;
export const DEFAULT_EXPERIMENT_MAX_LENGTH_DAYS = undefined; // undefined means no limit
export const FALLBACK_EXPERIMENT_MAX_LENGTH_DAYS = 180;

// Safe Rollout
export const SAFE_ROLLOUT_TRACKING_KEY_PREFIX = "srk_";

export const DEFAULT_REQUIRE_PROJECT_FOR_FEATURES = false;
export const DEFAULT_REQUIRE_PROJECT_FOR_SDK_CONNECTIONS = false;

export const DEFAULT_REVISION_CONFIGURATION: ApprovalFlowConfigurations = {
  savedGroups: [
    {
      required: false,
      requireMetadataReview: true,
    },
  ],
};

// Default configuration for Safe Rollout
export const SAFE_ROLLOUT_VARIATIONS = [
  {
    id: "0",
    name: "Control",
    weight: 0.5,
    index: 0,
  },
  {
    id: "1",
    name: "Rollout Value",
    weight: 0.5,
    index: 1,
  },
];

export const UNSUPPORTED_METRIC_EXPLORER_TYPES: readonly FactMetricType[] = [
  "quantile",
  "funnel",
] as const;

export const MANAGED_WAREHOUSE_EVENTS_FACT_TABLE_ID = "ch_events";

export const sdkLanguages = [
  "nocode-webflow",
  "nocode-wordpress",
  "nocode-shopify",
  "nocode-other",
  "javascript",
  "nodejs",
  "nextjs",
  "react",
  "php",
  "ruby",
  "python",
  "go",
  "java",
  "csharp",
  "android",
  "ios",
  "flutter",
  "elixir",
  "edge-cloudflare",
  "edge-fastly",
  "edge-lambda",
  "edge-other",
  "rust",
  "roku",
  "other",
] as const;

export const statsEngines = ["bayesian", "frequentist"] as const;

export const attributeDataTypes = [
  "boolean",
  "string",
  "number",
  "secureString",
  "enum",
  "string[]",
  "number[]",
  "secureString[]",
] as const;

/**
 * Attributes GrowthBook's SDKs set themselves start with this prefix, so they
 * don't collide with customer attributes. Check names with
 * `isInternalAttributeName`.
 */
export const INTERNAL_ATTRIBUTE_PREFIX = "__gb_";

export function isInternalAttributeName(name: string): boolean {
  return name.startsWith(INTERNAL_ATTRIBUTE_PREFIX);
}

/** The attribute SDKs set to the user's remote saved group IDs. */
export const REMOTE_GROUP_IDS_ATTRIBUTE = `${INTERNAL_ATTRIBUTE_PREFIX}remoteGroupIds`;

// Runtime allow-list for discussion parents. Kept here (rather than only as a
// type) so request handlers can validate an incoming parentType.
export const DISCUSSION_PARENT_TYPES = [
  "experiment",
  "idea",
  "metric",
  "feature",
  "learning",
] as const;

// for audits
export const entityEvents = {
  agreement: ["create", "update", "delete"],
  approvalFlow: ["create", "update", "delete"],
  revision: ["create", "update", "delete"],
  aiPrompt: ["create", "update", "delete"],
  aiCredential: ["create", "update", "delete"],
  attribute: ["create", "update", "delete"],
  experiment: [
    "create",
    "update",
    "start",
    "phase",
    "phase",
    "stop",
    "status",
    "archive",
    "unarchive",
    "delete",
    "results",
    "analysis",
    "screenshot",
    "screenshot",
    "refresh",
    "launchChecklist.updated",
    "phase.delete",
    "screenshot.delete",
    "screenshot.create",
  ],
  project: ["create", "update", "delete"],
  environment: ["create", "update", "delete"],
  feature: [
    "create",
    // "revision.publish" and "revision.revert" are intentionally absent here:
    // those lifecycle actions reuse the top-level "feature.publish" / "feature.revert"
    // audit events below rather than emitting a separate revision.* entry.
    "publish",
    "revert",
    "update",
    "toggle",
    "archive",
    "delete",
    "revision.create",
    "revision.update",
    "revision.requestReview",
    "revision.approve",
    "revision.requestChanges",
    "revision.comment",
    "revision.discard",
    "revision.reopen",
    "revision.rebase",
  ],
  featureRevisionLog: ["create", "update", "delete"],
  urlRedirect: ["create", "update", "delete"],
  experimentQaOverride: ["create", "update", "delete"],
  metric: ["autocreate", "create", "update", "delete", "analysis"],
  metricAnalysis: ["create", "update", "delete"],
  metricGroup: ["create", "delete", "update"],
  populationData: ["create", "delete", "update"],
  population: ["create", "update", "delete"],
  datasource: ["create", "update", "delete", "import"],
  comment: ["create", "update", "delete"],
  "sdk-connection": ["create", "update", "delete"],
  user: ["create", "update", "delete", "invite"],
  organization: [
    "create",
    "update",
    "delete",
    "disable",
    "enable",
    "clearAIData",
  ],
  apiKey: [
    "create",
    "update",
    "delete",
    "disable",
    "enable",
    "rotate",
    "confirm",
    "reject",
  ],
  oauthAuthCode: ["create", "update", "delete"],
  oauthGrant: ["create", "update", "delete"],
  oauthRefreshToken: ["create", "update", "delete"],
  installation: ["update"],
  savedGroup: ["created", "deleted", "updated", "uploaded", "uploadDeleted"],
  constant: ["created", "updated", "deleted"],
  config: ["created", "updated", "deleted"],
  segment: ["create", "delete", "update"],
  archetype: ["created", "deleted", "updated"],
  team: ["create", "delete", "update"],
  vercelNativeIntegration: ["create", "update", "delete"],
  factTable: ["autocreate", "create", "update", "delete"],
  customField: ["create", "update", "delete"],
  autoRun: ["create", "update", "delete"],
  experimentTemplate: ["create", "update", "delete"],
  safeRollout: ["create", "update", "delete"],
  decisionCriteria: ["create", "update", "delete"],
  execReport: ["create", "update", "delete"],
  holdout: ["create", "update", "delete"],
  savedQuery: ["create", "update", "delete"],
  dashboard: ["create", "update", "delete"],
  dashboardTemplate: ["create", "update", "delete"],
  incrementalRefresh: ["create", "update", "delete"],
  vector: ["create", "update", "delete"],
  customHook: ["create", "update", "delete", "revert"],
  ssoConnection: ["create", "update", "delete"],
  sqlResultChunk: ["create", "update", "delete"],
  rampSchedule: [
    "create",
    "update",
    "delete",
    "step-approved",
    "approval-bypassed",
    "start-approved",
  ],
  rampScheduleTemplate: ["create", "update", "delete"],
  learning: ["create", "update", "delete"],
  contextualBandit: ["create", "update", "delete", "start", "stop"],
  interleaving: ["create", "update", "delete", "start", "stop"],
  eventForwarderConfig: [
    "create",
    "update",
    "delete",
    "teardownFailure",
    "migrate",
  ],
} as const;

export const entityTypes = Object.keys(entityEvents) as [keyof EntityEvents];

// The only entity types /user/history returns, so Home can't list one it never gets.
export const historyEntityTypes = [
  "experiment",
  "feature",
  "metric",
  "savedGroup",
  "datasource",
] as const satisfies readonly (keyof EntityEvents)[];
export type HistoryEntityType = (typeof historyEntityTypes)[number];

// Audit events GET /activity returns for the experiments and features a user watches.
export const watchedExperimentEvents = [
  "experiment.start",
  "experiment.stop",
  "experiment.phase",
  "experiment.results",
] as const satisfies readonly EventTypes<"experiment">[];
export const watchedFeatureEvents = [
  "feature.publish",
  "feature.update",
  "feature.toggle",
  "feature.create",
  "feature.delete",
] as const satisfies readonly EventTypes<"feature">[];

export const WEBHOOK_CONSECUTIVE_FAILURES_THRESHOLD = 10;
// Default for MAX_WEBHOOK_TIMEOUT_SECONDS; Cloud uses it as is
export const DEFAULT_MAX_WEBHOOK_TIMEOUT_SECONDS = 120;

// SDK Connection settings that add optional data to the SDK payload
export const SDK_OPTIONAL_PAYLOAD_SETTINGS = [
  "includeDraftExperiments",
  "includeVisualExperiments",
  "includeRedirectExperiments",
  "includeProjectIdInMetadata",
  "includeCustomFieldsInMetadata",
  "includeTagsInMetadata",
  "includeExperimentScheduleInMetadata",
] as const;

// ID lists longer than this are treated as opaque by the flag page's rule
// conflict analysis, so their values are never fetched.
export const SAVED_GROUP_CONFLICT_ANALYSIS_MAX_VALUES = 1000;

// The most Fact Table ids GET /fact-tables?ids= takes at once
export const MAX_FACT_TABLE_IDS = 50;
