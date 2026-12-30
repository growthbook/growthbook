import Stripe from "stripe";
import { z } from "zod";
import {
  OWNER_JOB_TITLES,
  USAGE_INTENTS,
  attributeDataTypes,
} from "shared/constants";
import {
  ENV_SCOPED_PERMISSIONS,
  GLOBAL_PERMISSIONS,
  PROJECT_SCOPED_PERMISSIONS,
  Policy,
} from "shared/permissions";
import {
  AccountPlan,
  CommercialFeature,
  LicenseInterface,
  OrgLimits,
  SubscriptionInfo,
} from "shared/enterprise";
import { AIModel, AIProvider, EmbeddingModel, STTModel } from "shared/ai";
import {
  AgreementType,
  dailyUsageByKeyValidator,
  environment,
  expandedMember,
  expandedMemberInfo,
  invite,
  member,
  memberRoleInfo,
  memberRoleWithProjects,
  pendingMember,
  projectMemberRole,
  SdkPayloadSizeAlert,
} from "shared/validators";
import { SSOConnectionInterface } from "shared/types/sso-connection";
import { ApiKeyInterface } from "shared/types/apikey";
import { TeamInterface } from "shared/types/team";
import { AttributionModel, ImplementationType } from "./experiment";
import type { PValueCorrection, StatsEngine } from "./stats";
import {
  MetricCappingSettings,
  MetricPriorSettings,
  MetricWindowSettings,
} from "./fact-table";

export type EnvScopedPermission = (typeof ENV_SCOPED_PERMISSIONS)[number];
export type ProjectScopedPermission =
  (typeof PROJECT_SCOPED_PERMISSIONS)[number];
export type GlobalPermission = (typeof GLOBAL_PERMISSIONS)[number];

export type Permission =
  | GlobalPermission
  | EnvScopedPermission
  | ProjectScopedPermission;

export type PermissionsObject = Partial<Record<Permission, boolean>>;

/** A principal's permissions in one scope, merged across their roles. */
export type UserPermission = {
  /** Union across roles. Legacy fallback — check environments via `envsAllowedBy`. */
  environments: string[];
  limitAccessByEnvironment: boolean;
  permissions: PermissionsObject;
  /**
   * Per role: its env-scoped permissions with its own env restriction, so one
   * role's permission can't borrow another's environments. Absent for roles
   * granting nothing env-scoped, and for payloads predating the field. An
   * intersection (scoped PAT) instead carries one grant per environment set,
   * covering every permission it grants.
   */
  envGrants?: {
    environments: string[];
    limitAccessByEnvironment: boolean;
    permissions: Permission[];
  }[];
};

export type UserPermissions = {
  global: UserPermission;
  projects: { [key: string]: UserPermission };
};
// An absent inheritable field falls back to the all-projects rule. The selector
// (`projects`) and the rule's own switch (`requireReviewOn`) never inherit.
export type RequireReview = {
  requireReviewOn: boolean;
  projects: string[];
  resetReviewOnChange?: boolean;
  environments?: string[];
  featureRequireEnvironmentReview?: boolean;
  featureRequireMetadataReview?: boolean;
  // When true, co-authors (contributors[]) are also blocked from approving, not just the original author.
  blockSelfApproval?: boolean;
  autopublishOnApproval?: boolean;
  // A requirement on the approval SET, not on who may approve. Any ONE of these
  // teams satisfies the rule; a second rule is a separate requirement.
  requiredApproverTeams?: string[];
};

// Whether secondary targeting projects impose their own review requirements
// (strict) or only the primary governs (loose). Most-specific-wins; default strict.
export type TargetingReviewRule = {
  projects: string[];
  mode: "strict" | "loose";
};

export type OwnerJobTitle = keyof typeof OWNER_JOB_TITLES;

export type UsageIntent = keyof typeof USAGE_INTENTS;

export interface DemographicData {
  ownerJobTitle?: OwnerJobTitle;
  ownerUsageIntents?: UsageIntent[];
}

export interface CreateOrganizationPostBody {
  company: string;
  externalId?: string;
  demographicData?: DemographicData;
}

// If adding new default roles, please prefix the role with "gbDefault_" to reduce the risk of collision with custom roles that organizations may have created
export type DefaultMemberRole =
  | "noaccess"
  | "readonly"
  | "collaborator"
  | "visualEditor"
  | "analyst"
  | "engineer"
  | "experimenter"
  | "gbDefault_projectAdmin"
  | "admin";

/** Custom role IDs defined by orgs in org.customRoles */
export type CustomRole = string;

/** A member's role is either a built-in default or a custom role ID */
export type MemberRole = DefaultMemberRole | CustomRole;

export type Role = {
  id: string;
  description: string;
  policies: Policy[];
  displayName?: string;
};

export type MemberRoleInfo = z.infer<typeof memberRoleInfo>;

export type ProjectMemberRole = z.infer<typeof projectMemberRole>;

export type MemberRoleWithProjects = z.infer<typeof memberRoleWithProjects>;

export type Invite = z.infer<typeof invite>;

export type PendingMember = z.infer<typeof pendingMember>;

export type Member = z.infer<typeof member>;

export type ExpandedMemberInfo = z.infer<
  z.ZodObject<typeof expandedMemberInfo>
>;

export type ExpandedMember = z.infer<typeof expandedMember>;

export interface NorthStarMetric {
  //enabled: boolean;
  title: string;
  metricIds: string[];
  target?: number | number[];
  window?: string;
  resolution?: string;
  startDate?: Date;
}

export interface MetricDefaults {
  minimumSampleSize?: number;
  maxPercentageChange?: number;
  minPercentageChange?: number;
  windowSettings?: MetricWindowSettings;
  cappingSettings?: MetricCappingSettings;
  priorSettings?: MetricPriorSettings;
  targetMDE?: number;
}

export type NamespaceFormat = NonNullable<Namespaces["format"]>;

export interface NamespaceBase {
  name: string;
  label: string;
  description: string;
  status: "active" | "inactive";
}

export interface LegacyNamespace extends NamespaceBase {
  format?: "legacy";
}

export interface MultiRangeNamespace extends NamespaceBase {
  format: "multiRange";
  hashAttribute: string;
  seed: string;
}

export type Namespaces = LegacyNamespace | MultiRangeNamespace;

export type SDKAttributeFormat = "" | "version" | "date" | "isoCountryCode";

export type SDKAttributeType = (typeof attributeDataTypes)[number];

export type SDKAttribute = {
  property: string;
  datatype: SDKAttributeType;
  description?: string;
  hashAttribute?: boolean;
  enum?: string;
  archived?: boolean;
  format?: SDKAttributeFormat;
  projects?: string[];
  disableEqualityConditions?: boolean;
  tags?: string[];
  customFields?: Record<string, string>;
};

export type SDKAttributeSchema = SDKAttribute[];

export type ExperimentUpdateSchedule = {
  type: "cron" | "never" | "stale";
  cron?: string;
  hours?: number;
  analysisEndDateMode?: "runTime" | "lag" | "fixedTime";
  analysisEndDateLagHours?: number;
  // "HH:MM" in UTC; only used with a cron schedule
  analysisEndDateTime?: string;
};

export type Environment = z.infer<typeof environment>;

export type ApprovalFlowConfiguration = {
  // Selector; empty (or absent, on rows predating the field) = all projects.
  projects?: string[];
  required: boolean;
  // Inherited from the all-projects rule when absent, as in RequireReview.
  requireMetadataReview?: boolean;
  // Same meaning as the flag family's: a requirement on the approval SET.
  requiredApproverTeams?: string[];
  // When true, anyone listed in `revision.contributors` (including the author)
  // is blocked from approving the revision. A separate, non-contributor
  // reviewer is required.
  blockSelfApproval?: boolean;
  autopublishOnApproval?: boolean;
  resetReviewOnChange?: boolean;
  // SDK connections only. Empty or omitted means all.
  environments?: string[];
};

export type ApprovalFlowConfigurations = {
  savedGroups: ApprovalFlowConfiguration[];
  sdkConnections?: ApprovalFlowConfiguration[];
};

// Team requirements are deliberately absent here: a multi-project entity has
// several governing rules, and flattening their teams turns "A and B" into "A or B".
export type ApprovalFlowPolicy = Omit<
  ApprovalFlowConfiguration,
  "projects" | "requiredApproverTeams"
>;

export type AutoExperimentFeature =
  | "visualEditor"
  | "urlRedirects"
  | "customJs"
  | "crossOriginRedirects";

export interface OrganizationSettings {
  // Opt-ins for experiments that SDKs apply to pages on their own. A feature
  // left unset is on: the organization predates the opt-in.
  autoExperiments?: Partial<Record<AutoExperimentFeature, boolean>>;
  confidenceLevel?: number;
  northStar?: NorthStarMetric;
  namespaces?: Namespaces[];
  metricDefaults?: MetricDefaults;
  datasources?: string[];
  techsources?: string[];
  pastExperimentsMinLength?: number;
  metricAnalysisDays?: number;
  updateSchedule?: ExperimentUpdateSchedule;
  attributeSchema?: SDKAttributeSchema;
  environments?: Environment[];
  sdkInstructionsViewed?: boolean;
  videoInstructionsViewed?: boolean;
  multipleExposureMinPercent?: number;
  // Cluster experiments: share of clusters with mixed assignment, or of
  // subunits in more than one cluster, that triggers a health warning.
  clusterIssueMinPercent?: number;
  defaultRole?: MemberRoleWithProjects;
  statsEngine?: StatsEngine;
  pValueThreshold?: number;
  pValueCorrection?: PValueCorrection;
  regressionAdjustmentEnabled?: boolean;
  regressionAdjustmentDays?: number;
  runHealthTrafficQuery?: boolean;
  srmThreshold?: number;
  aiEnabled?: boolean;
  // Opt-in: removes Product Analytics query results 30 days after they run.
  productAnalyticsResultRetentionEnabled?: boolean;
  aiAskDataEnabled?: boolean;
  /** Inline suggestions in the AI Assistant composer. Unset means on. */
  aiAutocompleteEnabled?: boolean;
  // Unset resolves to the cheapest tier in getAISettingsForOrg.
  aiAutocompleteModel?: AIModel;
  // AI Assistant skill names turned off for this org, so new skills start enabled.
  disabledAgentSkills?: string[];
  defaultAIModel?: AIModel;
  embeddingModel?: EmbeddingModel;
  // Voice dictation. Unset resolves in getAISettingsForOrg.
  sttModel?: STTModel;
  /** @deprecated */
  openAIDefaultModel?: AIModel;
  // Per-surface overrides for the Visual Editor. Image model is a free
  // string (not AIModel) because Gemini image-model ids live in their
  // own namespace and rev independently of the text-model union.
  visualEditorAIModel?: AIModel;
  visualEditorImageModel?: string;
  // Free-text brand guidelines appended to the Visual Editor AI system
  // prompt (e.g. tone, brand colors, button casing).
  visualEditorAIContext?: string;
  implementationTypes?: ImplementationType[];
  attributionModel?: AttributionModel;
  sequentialTestingEnabled?: boolean;
  sequentialTestingTuningParameter?: number;
  displayCurrency?: string;
  secureAttributeSalt?: string;
  /** @deprecated */
  killswitchConfirmation?: boolean;
  requireReviews?: boolean | RequireReview[];
  // Reviewers must hold review rights in every environment a draft touches.
  // Project-scoped rules; absent/no-match = strict.
  targetingReviewMode?: TargetingReviewRule[];
  // Default extensibility for newly authored configs. When true (default),
  // base configs allow child configs / feature rules to add extra keys unless
  // a config explicitly opts out via its own `extensible` flag.
  configsExtensibleByDefault?: boolean;
  /** Shows Feature Diagnostics' evaluations visualizations. Unset means on. */
  enableFeatureDiagnostics?: boolean;
  // Default value of the per-config "experiment guard" for newly created configs.
  // The guard soft-blocks publishing a config whose value is served to a running
  // experiment. Seeded onto each config at creation (a concrete per-config flag),
  // so changing this default doesn't retroactively affect existing configs.
  // Absent = off.
  configExperimentGuardDefault?: boolean;
  // Whether publishing a revision is BLOCKED when its values don't match the
  // JSON schema (features and configs). Per-write validation always runs (opt
  // out per request with ?skipSchemaValidation=true); this governs the re-check
  // at publish, which catches values that became invalid after the fact (e.g. a
  // schema change, an ancestor-config change, or a value staged with the skip
  // flag). true (default) blocks the publish; false surfaces a bypassable soft
  // warning instead. Absent = true.
  blockPublishOnSchemaError?: boolean;
  // When enabled, a draft whose base version is behind the current
  // live version (or whose approval has gone stale) must be rebased
  // ("Rebase with live") before it can be published.
  requireRebaseBeforePublish?: boolean;
  // When enabled, anyone with publish permission can revert to a previously
  // published revision and publish it immediately, even when approvals are
  // otherwise required. Reverts restore an already-reviewed state, so the
  // revert UI defaults to "Publish now". Applies to every revisioned entity.
  revertsBypassApproval?: boolean;
  // Soft cap on active (unpublished, non-discarded) drafts per feature.
  // Advisory only: the UI warns and asks for confirmation, REST returns an
  // escapable 409 (`overrideDraftLimit=true`), and automated processes
  // (ramps, experiment linkages, reverts, reopens) ignore it entirely.
  // 0 or absent = no cap.
  maxConcurrentDrafts?: number;
  restApiBypassesReviews?: boolean;
  defaultDataSource?: string;
  testQueryDays?: number;
  disablePrecomputedDimensions?: boolean;
  // Whether experiment results show each variation's value by default. Unset
  // (orgs from before the setting) means shown.
  showExperimentResultsValues?: boolean;
  useStickyBucketing?: boolean;
  stickyBucketingOnByDefault?: boolean;
  useFallbackAttributes?: boolean;
  codeReferencesEnabled?: boolean;
  codeRefsBranchesToFilter?: string[];
  codeRefsPlatformUrl?: string;
  featureKeyExample?: string; // Example Key of feature flag (e.g. "feature-20240201-name")
  featureRegexValidator?: string; // Regex to validate feature flag name (e.g. ^.+-\d{8}-.+$)
  // When enabled, new JSON feature-flag rules start in "sparse patch" mode (the
  // rule value is a partial object merged onto the feature's default value).
  // The rule editor opens already in sparse mode with a clean-slate value.
  // Only affects new rules on eligible JSON features; off by default.
  sparseJSONRulesByDefault?: boolean;
  requireProjectForFeatures?: boolean;
  // New Feature Flag rules for all environments and all projects need an explicit override.
  requireScopedFeatureRules?: boolean;
  requireProjectForSdkConnections?: boolean;
  // When true, saving a feature rule or experiment rejects hashAttribute,
  // fallbackAttribute, or condition keys that don't appear (unarchived) in
  // attributeSchema. Prevents typo'd attributes silently never matching at
  // eval time. Mirrors the existing saved-group "Unknown attributeKey" check.
  // Two-toggle gate for the opt-in attribute registration check. Stored as
  // an object so we can split the "must be a registered attribute" check
  // from the stricter "must also be scoped to this project" check. The
  // legacy boolean shape is still accepted on read for back-compat —
  // `getRequireRegisteredAttributesSettings` normalizes both into the
  // canonical { isOn, requireProjectScoping } pair.
  requireRegisteredAttributes?:
    | boolean
    | { isOn: boolean; requireProjectScoping: boolean };
  // A scoped attribute must be in every Project a rule reaches, not just one.
  matchAttributesToAllProjects?: boolean;
  featureListMarkdown?: string;
  featurePageMarkdown?: string;
  experimentListMarkdown?: string;
  experimentPageMarkdown?: string;
  metricListMarkdown?: string;
  metricPageMarkdown?: string;
  preferredEnvironment?: string | null; // null (or undefined) means "remember previous environment"
  maxMetricSliceLevels?: number;
  topValuesLookbackValue?: number;
  topValuesLookbackUnit?: "days";
  banditScheduleValue?: number;
  banditScheduleUnit?: "hours" | "days";
  banditBurnInValue?: number;
  banditBurnInUnit?: "hours" | "days";
  banditPeriodWeighting?: boolean;
  requireExperimentTemplates?: boolean;
  disableResultsUpdateForStoppedExperiments?: boolean;
  disableResultsUpdateForStoppedExperimentGraceHours?: number;
  // 0 turns the default new-metrics update off.
  newMetricsUpdateWindowHours?: number;
  requireUniqueExperimentTrackingKeys?: boolean;
  experimentKeyExample?: string;
  experimentKeyRegexValidator?: string; // Enforced on user-entered keys only; system-generated keys are exempt
  experimentMinLengthDays?: number;
  experimentMaxLengthDays?: number;
  decisionFrameworkEnabled?: boolean;
  defaultDecisionCriteriaId?: string;
  disableLegacyMetricCreation?: boolean;
  blockFileUploads?: boolean;
  // Kill switch: public links stop resolving; shareLevel is left as-is.
  disablePublicSharing?: boolean;
  savedGroupSizeLimit?: number;
  // Opt-in validation of Saved Group scope at consuming Feature Flags.
  enforceSavedGroupProjectScope?: boolean;
  /** @deprecated Use postStratificationEnabled instead */
  postStratificationDisabled?: boolean;
  postStratificationEnabled?: boolean;
  approvalFlows?: ApprovalFlowConfigurations;
  learningStatuses?: LearningStatus[];
  // When true, members can't create user-attributed API tokens and existing
  // ones are rejected at authentication. Covers Personal Access Tokens and
  // OAuth-issued access tokens; app-issued Visual Editor keys are unaffected.
  disablePersonalAccessTokens?: boolean;
  // Maximum lifetime, in days, for newly issued tokens of each kind. Unset
  // means expiry is optional. Kept separate because a PAT expiring inconveniences
  // one member, while a secret key expiring takes down an integration.
  maxPatLifetimeDays?: number | null;
  maxApiKeyLifetimeDays?: number | null;
}

export type LearningStatusColor =
  | "gray"
  | "blue"
  | "cyan"
  | "indigo"
  | "violet"
  | "purple"
  | "amber"
  | "orange"
  | "yellow"
  | "green"
  | "teal"
  | "red"
  | "pink";

export interface LearningStatus {
  id: string;
  label: string;
  color?: LearningStatusColor;
}

export interface OrganizationConnections {
  slack?: SlackConnection;
}

export interface SlackConnection {
  team: string;
  token: string;
}

export interface VercelConnection {
  token: string;
  configurationId: string;
  teamId: string | null;
}

/**
 * The type for the global organization message component
 */
export type OrganizationMessage = {
  message: string;
  level: "info" | "danger" | "warning";
};

// The type used to get member data to calculate usage counts for licenses
export type OrgMemberInfo = {
  id: string;
  licenseKey?: string;
  invites: { email: string }[];
  members: {
    id: string;
    role: string;
    projectRoles?: { role: string }[];
    teams?: string[];
  }[];
};

export interface OrganizationInterface {
  id: string;
  url: string;
  dateCreated: Date;
  verifiedDomain?: string;
  externalId?: string;
  name: string;
  ownerEmail: string;
  demographicData?: DemographicData;
  /** @deprecated */
  stripeCustomerId?: string;
  restrictLoginMethod?: string;
  restrictAuthSubPrefix?: string;
  isVercelIntegration?: boolean;
  freeSeats?: number;
  discountCode?: string;
  priceId?: string;
  disableSelfServeBilling?: boolean;
  freeTrialDate?: Date;
  enterprise?: boolean;
  /** @deprecated */
  subscription?: {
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
    hasPaymentMethod?: boolean;
  };
  licenseKey?: string;
  installationName?: string;
  autoApproveMembers?: boolean;
  members: Member[];
  invites: Invite[];
  pendingMembers?: PendingMember[];
  connections?: OrganizationConnections;
  settings?: OrganizationSettings;
  messages?: OrganizationMessage[];
  getStartedChecklistItems?: string[];
  customRoles?: Role[];
  deactivatedRoles?: string[];
  disabled?: boolean;
  suspended?: boolean;
  setupEventTracker?: string;
  limits?: OrgLimits;
}

export type NamespaceUsage = Record<
  string,
  {
    link: string;
    name: string;
    id: string;
    trackingKey: string;
    environment: string;
    start: number;
    end: number;
  }[]
>;

export type GetOrganizationResponse = {
  status: 200;
  organization: OrganizationInterface;
  members: ExpandedMember[];
  seatsInUse: number;
  roles: Role[];
  agreements: AgreementType[];
  enterpriseSSO: Partial<SSOConnectionInterface> | null;
  accountPlan: AccountPlan;
  effectiveAccountPlan: AccountPlan;
  commercialFeatureLowestPlan?: Partial<Record<CommercialFeature, AccountPlan>>;
  licenseError: string;
  commercialFeatures: CommercialFeature[];
  license: Partial<LicenseInterface> | null;
  installationName: string | null;
  subscription: SubscriptionInfo | null;
  licenseKey?: string;
  currentUserPermissions: UserPermissions;
  teams: TeamInterface[];
  watching: {
    experiments: string[];
    features: string[];
  };
  usage: OrganizationUsage;
  // SDK Connections the viewer manages whose payload is large enough to warn about
  sdkPayloadSizeAlerts: SdkPayloadSizeAlert[];
  // The viewer's own PATs that lapse within a week, or lapsed but are still in use
  expiringPersonalAccessTokens: Pick<
    ApiKeyInterface,
    "id" | "description" | "expiresAt" | "lastUsed"
  >[];
  // The organization's API keys in the same state, for members who manage API keys
  expiringApiKeys: GetOrganizationResponse["expiringPersonalAccessTokens"];
  // Set for self-hosted admins when the next driver upgrade will refuse their database
  outdatedMongoVersion: string | null;
  // Providers with a usable key, stored or inherited from the environment.
  // Non-secret, and rides along here so AI gating needs no separate request.
  aiKeyProviders: AIProvider[];
  // The new-app-shell flag for this org, evaluated here so the app knows
  // which shell to render as soon as the org loads.
  newAppShell: boolean;
  // Feature Diagnostics for this org: `available` is the cloud feature flag
  // (always true on self-hosted), `enabled` also needs the org setting. The
  // server's cache times are in minutes, for the Data Source page's select.
  featureDiagnostics: {
    available: boolean;
    enabled: boolean;
    defaultCacheMinutes: number;
    minCacheMinutes: number;
  };
  // Resolved dictation model, null when unavailable. Hides the mic button.
  sttModel: STTModel | null;
};

export type DailyUsage = {
  date: string;
  requests: number;
  bandwidth: number;
  managedClickhouseEvents: number;
  eventForwarderEvents: number;
};

// One row per day, SDK key and request type; empty key is image traffic.
export type DailyUsageByKey = z.infer<typeof dailyUsageByKeyValidator>;

type UsageLimit = number | "unlimited";

export type UsageLimits = {
  cdnRequests: UsageLimit;
  cdnBandwidth: UsageLimit;
  managedClickhouseEvents?: UsageLimit;
  eventForwarderEvents?: UsageLimit;
};

export type OrganizationUsage = {
  limits: {
    requests: UsageLimit;
    bandwidth: UsageLimit;
    managedClickhouseEvents?: UsageLimit;
    tracesBytes?: UsageLimit;
    eventForwarderEvents?: UsageLimit;
  };
  cdn: {
    lastUpdated: Date;
    status: "under" | "approaching" | "over";
  };
  managedClickhouse?: {
    lastUpdated: Date;
    status: "under" | "approaching" | "over";
  };
  traces?: {
    lastUpdated: Date;
    status: "under" | "approaching" | "over";
  };
  eventForwarder?: {
    lastUpdated: Date;
    status: "under" | "approaching" | "over";
    // Past the license server's hidden hard limit; forwarding has stopped
    blocked?: boolean;
  };
};
