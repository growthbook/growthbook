import type Stripe from "stripe";
import { stringToBoolean } from "../util";

export type AccountPlan = "oss" | "starter" | "pro" | "pro_sso" | "enterprise";
export const accountPlans: Set<AccountPlan> = new Set([
  "oss",
  "starter",
  "pro",
  "pro_sso",
  "enterprise",
]);

export type CommercialFeature =
  | "ai-suggestions"
  | "ai-byok"
  | "scim"
  | "sso"
  | "advanced-permissions"
  | "role-management"
  | "unlimited-projects"
  | "custom-environments"
  | "encrypt-features-endpoint"
  | "schedule-feature-flag"
  | "events-forwarder"
  | "custom-metadata"
  | "override-metrics"
  | "regression-adjustment"
  | "post-stratification"
  | "sequential-testing"
  | "pipeline-mode"
  | "audit-logging"
  | "visual-editor"
  | "archetypes"
  | "simulate"
  | "cloud-proxy"
  | "hash-secure-attributes"
  | "livechat"
  | "json-validation"
  | "remote-evaluation"
  | "multi-org"
  | "custom-launch-checklist"
  | "multi-metric-queries"
  | "no-access-role"
  | "project-admin-role"
  | "teams"
  | "sticky-bucketing"
  | "require-approvals"
  | "code-references"
  | "prerequisites"
  | "prerequisite-targeting"
  | "redirects"
  | "multiple-sdk-webhooks"
  | "custom-roles"
  | "quantile-metrics"
  | "retention-metrics"
  | "funnel-metrics"
  | "compound-metrics"
  | "custom-markdown"
  | "experiment-impact"
  | "metric-populations"
  | "large-saved-groups"
  | "multi-armed-bandits"
  | "metric-groups"
  | "environment-inheritance"
  | "templates"
  | "historical-power"
  | "decision-framework"
  | "unlimited-cdn-usage"
  | "unlimited-managed-warehouse-usage"
  | "unlimited-event-forwarder-usage"
  | "safe-rollout"
  | "require-project-for-features-setting"
  | "require-project-for-sdk-connections-setting"
  | "holdouts"
  | "saveSqlExplorerQueries"
  | "metric-effects"
  | "metric-correlations"
  | "learnings"
  | "dashboards"
  | "product-analytics-dashboards"
  | "precomputed-dimensions"
  | "custom-hooks"
  | "metric-slices"
  | "manage-official-resources"
  | "incremental-refresh"
  | "adv-presentations"
  | "ramp-schedules"
  | "scheduled-revisions"
  | "feature-configs"
  | "releases"
  | "contextual-bandits"
  | "interleaving"
  | "cluster-experiments"
  | "human-in-the-loop"
  | "dimension-findings"
  | "experiment-quality-score";

export type CommercialFeaturesMap = Record<AccountPlan, Set<CommercialFeature>>;

// Missing field/value = unlimited.
export type OrgLimits = {
  maxProjects?: number | null;
  customEnvironments?: boolean;
  roleManagement?: boolean;
};

export type SubscriptionInfo = {
  billingPlatform?: "stripe" | "orb";
  externalId: string;
  trialEnd: Date | null;
  status: "active" | "canceled" | "past_due" | "trialing" | "";
  hasPaymentMethod: boolean;
  nextBillDate: string;
  dateToBeCanceled: string;
  cancelationDate: string;
  pendingCancelation: boolean;
  isVercelIntegration: boolean;
  stripeCustomerId?: string;
  // ISO time the Pro plan ends if this open invoice will cancel it. Orb Pro only.
  pastDueUntil?: string;
};

export interface LicenseInterface {
  id: string; // Unique ID for the license key
  companyName: string; // Name of the organization on the license
  organizationId?: string; // OrganizationId (keys prior to 12/2022 do not contain this field)
  seats: number; // Maximum number of seats on the license
  hardCap: boolean; // True if this license has a hard cap on the number of seats
  dateCreated: string; // Date the license was issued
  dateExpires: string; // Date the license expires
  name: string; // Name of the person who signed up for the license
  email: string; // Billing email of the person who signed up for the license
  emailVerified: boolean; // True if the email has been verified
  isTrial: boolean; // True if this is a trial license
  plan?: AccountPlan; // The assigned plan (pro, enterprise, etc.) for this license
  seatsInUse: number; // Number of seats currently in use
  remoteDowngrade: boolean; // True if the license was downgraded remotely
  // Open Orb Pro card failure. Absent once the invoice is paid or void, or the subscription ends.
  paymentFailure?: {
    invoiceId: string;
    // When the plan is canceled if the invoice stays unpaid. Missing means this failure will not cancel it.
    downgradeAt?: string;
  };
  message?: {
    text: string; // The text to show in the account notice
    className: string; // The class name to apply to the account notice
    tooltipText: string; // The text to show in the tooltip
    showAllUsers: boolean; // True if all users should see the notice rather than just the admins
  };
  vercelInstallationId?: string;
  stripeCustomerId?: string;
  stripeSubscription?: {
    id: string;
    qty: number;
    trialEnd: Date | null;
    status: Stripe.Subscription.Status;
    current_period_end: number;
    cancel_at: number | null;
    canceled_at: number | null;
    cancel_at_period_end: boolean;
    planNickname: string | null;
    priceId?: string;
    price?: number; // The price of the license
    discountAmount?: number; // The amount of the discount
    discountMessage?: string; // The message of the discount
    hasPaymentMethod?: boolean;
  };
  orbSubscription?: {
    id: string;
    customerId: string;
    qty: number;
    trialEnd: Date | null;
    status: Stripe.Subscription.Status;
    current_period_end: number;
    cancel_at: number | null;
    canceled_at: number | null;
    cancel_at_period_end: boolean;
    planId: string;
    hasPaymentMethod: boolean;
  };
  freeTrialDate?: Date; // Date the free trial was started
  installationUsers: {
    [installationId: string]: {
      date: string;
      installationName?: string;
      userHashes: string[];
      licenseUserCodes?: LicenseUserCodes;
    };
  }; // Map of first 7 chars of user email shas to the last time they were in a usage request
  archived: boolean; // True if this license has been deleted/archived
  dateUpdated: string; // Date the license was last updated
  usingMongoCache: boolean; // True if the license data was retrieved from the cache
  firstFailedFetchDate?: Date; // Date of the first failed fetch
  lastFailedFetchDate?: Date; // Date of the last failed fetch
  lastServerErrorMessage?: string; // The last error message from a failed fetch
  signedChecksum: string; // Checksum of the license data signed with the private key
  limits?: OrgLimits; // NOT part of the signed checksum (see verifyLicenseInterface)
}

// Old/Airgapped style license keys where the license data is encrypted in the key itself
export type LicenseData = {
  // Unique id for the license key
  ref: string;
  // Name of organization on the license
  sub: string;
  // Organization ID (keys prior to 12/2022 do not contain this field)
  org?: string;
  // Max number of seats
  qty: number;
  // True if this license has a hard cap on the number of seats (keys prior to 03/2024 do not contain this field)
  hardCap?: boolean;
  // Date issued
  iat: string;
  // Expiration date
  exp: string;
  // If it's a trial or not
  trial: boolean;
  // The plan (pro, enterprise, etc.)
  plan: AccountPlan;
  /**
   * Expiration date (old style)
   * @deprecated
   */
  eat?: string;
};

const commercialFeaturesPro: CommercialFeature[] = [
  "advanced-permissions",
  "role-management",
  "encrypt-features-endpoint",
  "schedule-feature-flag",
  "events-forwarder",
  "override-metrics",
  "regression-adjustment",
  "sequential-testing",
  "visual-editor",
  "archetypes",
  "simulate",
  "cloud-proxy",
  "hash-secure-attributes",
  "livechat",
  "remote-evaluation",
  "sticky-bucketing",
  "code-references",
  "prerequisites",
  "redirects",
  "multiple-sdk-webhooks",
  "quantile-metrics",
  "retention-metrics",
  "funnel-metrics",
  "compound-metrics",
  "metric-populations",
  "multi-armed-bandits",
  "historical-power",
  "decision-framework",
  "safe-rollout",
  "ramp-schedules",
  "unlimited-managed-warehouse-usage",
  "unlimited-event-forwarder-usage",
  "saveSqlExplorerQueries",
  "precomputed-dimensions",
  "product-analytics-dashboards",
  "cluster-experiments",
];

const commercialFeaturesProSso: CommercialFeature[] = [
  ...commercialFeaturesPro,
  "sso",
];

const commercialFeaturesEnterpriseOnly: CommercialFeature[] = [
  "ai-suggestions",
  "unlimited-projects",
  "custom-environments",
  "ai-byok",
  "scim",
  "audit-logging",
  "custom-metadata",
  "post-stratification",
  "pipeline-mode",
  "multi-metric-queries",
  "json-validation",
  "multi-org",
  "teams",
  "custom-launch-checklist",
  "no-access-role",
  "require-approvals",
  "prerequisite-targeting",
  "custom-roles",
  "project-admin-role",
  "custom-markdown",
  "experiment-impact",
  "large-saved-groups",
  "metric-groups",
  "environment-inheritance",
  "templates",
  "require-project-for-features-setting",
  "require-project-for-sdk-connections-setting",
  "holdouts",
  "metric-effects",
  "metric-correlations",
  "learnings",
  "dashboards",
  "custom-hooks",
  "metric-slices",
  "manage-official-resources",
  "incremental-refresh",
  "adv-presentations",
  "contextual-bandits",
  "interleaving",
  "scheduled-revisions",
  "feature-configs",
  "releases",
  "human-in-the-loop",
  "experiment-quality-score",
  "dimension-findings",
];

const commercialFeaturesEnterprise: CommercialFeature[] = [
  ...commercialFeaturesProSso,
  ...commercialFeaturesEnterpriseOnly,
];

export const accountFeatures: CommercialFeaturesMap = {
  oss: new Set<CommercialFeature>([]),
  // Metered on cloud (license-server STARTER_USAGE_LIMITS)
  starter: new Set<CommercialFeature>(["events-forwarder"]),
  pro: new Set<CommercialFeature>(commercialFeaturesPro),
  pro_sso: new Set<CommercialFeature>(commercialFeaturesProSso),
  enterprise: new Set<CommercialFeature>(commercialFeaturesEnterprise),
};

if (stringToBoolean(process.env.IS_CLOUD)) {
  Object.values(accountFeatures).forEach((features) => {
    features.add("ai-suggestions"); // All plans on cloud have ai-suggestions, though the usage limits vary
  });
}

export interface LicenseUserCodes {
  invites: string[];
  fullMembers: string[];
  readOnlyMembers: string[];
}

export interface LicenseMetaData {
  installationId: string;
  installationName?: string;
  gitSha: string;
  gitCommitDate: string;
  sdkLanguages: string[];
  dataSourceTypes: string[];
  eventTrackers: string[];
  isCloud: boolean;
}
