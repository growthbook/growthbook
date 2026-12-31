// Synthetic notification events for previews and test sends.
import type { PreviewNotificationEventName } from "shared/notifications";
import { DiffResult } from "shared/types/events/diff";
import { NotificationEvent } from "shared/types/events/notification-events";
import {
  ApiExperiment,
  EventUser,
  FeatureRevisionWebhookPayload,
  FeatureWebhookPayload,
  RampScheduleStartedPayload,
} from "shared/validators";
import { ReqContext } from "back-end/types/request";
type SampleContext = Pick<ReqContext, "userId" | "email" | "userName">;

const API_VERSION = "2024-07-31" as const;
const TEST_PROJECT = "notification-test-project";
const TEST_ENVIRONMENT = "production";
const TEST_TAG = "notification-test";

const testUser = (context: SampleContext): EventUser => ({
  type: "dashboard",
  id: context.userId || "notification-test-user",
  email: context.email || "notification-test@example.com",
  name: context.userName || "Notification Test User",
});

const nowIso = () => new Date().toISOString();
const daysAgoIso = (days: number) =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

const sampleFeature = (
  overrides: Partial<FeatureWebhookPayload> = {},
): FeatureWebhookPayload => ({
  id: "checkout-banner",
  dateCreated: nowIso(),
  dateUpdated: nowIso(),
  archived: false,
  description: "Controls the checkout banner treatment",
  owner: "GrowthBook",
  project: TEST_PROJECT,
  valueType: "boolean",
  defaultValue: "false",
  tags: [TEST_TAG],
  environments: {
    [TEST_ENVIRONMENT]: {
      enabled: true,
      defaultValue: "false",
      rules: [
        {
          id: "rule-rollout",
          type: "rollout",
          value: "true",
          coverage: 0.5,
          condition: '{"country":"US"}',
        },
      ],
    },
  },
  prerequisites: [],
  revision: {
    version: 3,
    comment: "Testing notification formatting",
    date: nowIso(),
    createdBy: "Notification Test User",
    publishedBy: "Notification Test User",
  },
  ...overrides,
});

const sampleExperiment = (
  overrides: Partial<ApiExperiment> = {},
): ApiExperiment => ({
  id: "exp_checkout_cta",
  trackingKey: "checkout-cta",
  dateCreated: nowIso(),
  dateUpdated: nowIso(),
  name: "Checkout CTA",
  type: "standard",
  project: TEST_PROJECT,
  hypothesis: "A clearer CTA will increase checkout starts",
  description: "Synthetic notification formatting test experiment",
  tags: [TEST_TAG],
  owner: "GrowthBook",
  ownerEmail: "notification-test@example.com",
  archived: false,
  status: "running",
  autoRefresh: true,
  hashAttribute: "id",
  hashVersion: 2,
  variations: [
    {
      variationId: "var_control",
      key: "control",
      name: "Control",
      description: "Existing CTA",
      screenshots: [],
    },
    {
      variationId: "var_treatment",
      key: "treatment",
      name: "Treatment",
      description: "High contrast CTA",
      screenshots: [],
    },
  ],
  phases: [
    {
      key: "ph_2CaYDxMweieUAr1YaiBC2d",
      name: "Main phase",
      dateStarted: daysAgoIso(204),
      dateEnded: "",
      reasonForStopping: "",
      seed: "checkout-cta",
      coverage: 0.8,
      trafficSplit: [
        { variationId: "var_control", weight: 0.5 },
        { variationId: "var_treatment", weight: 0.5 },
      ],
      targetingCondition: "",
    },
  ],
  settings: {
    datasourceId: "ds_notification_test",
    assignmentQuery: { id: "user_id", identifierType: "user_id" },
    assignmentQueryId: "user_id",
    experimentId: "checkout-cta",
    segmentId: "",
    queryFilter: "",
    inProgressConversions: "include",
    attributionModel: "firstExposure",
    statsEngine: "bayesian",
    regressionAdjustmentEnabled: false,
    sequentialTestingEnabled: false,
    goals: [{ metricId: "met_checkout_start", overrides: {} }],
    secondaryMetrics: [{ metricId: "met_revenue", overrides: {} }],
    guardrails: [{ metricId: "met_refund", overrides: {} }],
  },
  resultSummary: {
    status: "running",
    winner: "",
    conclusions: "",
    releasedVariationId: "",
    excludeFromPayload: false,
  },
  ...overrides,
});

const sampleFeatureDiff: DiffResult = {
  added: {},
  removed: {},
  modified: [
    {
      key: "defaultValue",
      oldValue: "false",
      newValue: "true",
    },
    {
      key: "description",
      oldValue: "Controls the checkout banner treatment",
      newValue: "Controls the checkout banner and copy treatment",
    },
  ],
};

const sampleExperimentDiff: DiffResult = {
  added: {},
  removed: {},
  modified: [
    {
      key: "status",
      oldValue: "draft",
      newValue: "running",
    },
    {
      key: "resultSummary",
      oldValue: {
        status: "running",
        winner: "",
        conclusions: "",
        releasedVariationId: "",
        excludeFromPayload: false,
      },
      newValue: {
        status: "ship-now",
        winner: "var_treatment",
        conclusions: "Treatment increased checkout starts.",
        releasedVariationId: "var_treatment",
        excludeFromPayload: false,
      },
    },
  ],
};

const sampleRevision = (): FeatureRevisionWebhookPayload => ({
  id: "frev_notification_test",
  version: 3,
  baseVersion: 2,
  status: "draft",
  title: "Adjust checkout banner copy",
  comment: "Shorter banner copy for mobile",
  dateCreated: "2026-01-01T00:00:00.000Z",
  dateUpdated: "2026-01-01T00:00:00.000Z",
  authorId: "u_notification_test",
  author: {
    type: "dashboard",
    id: "u_notification_test",
    name: "Notification Test User",
    email: "notifications@example.com",
  },
  feature: { id: "checkout-banner" },
  featureId: "checkout-banner",
  date: "2026-01-01T00:00:00.000Z",
  createdBy: "Notification Test User",
  defaultValue: "true",
  rules: { production: [] },
});

const sampleRamp = (): RampScheduleStartedPayload => ({
  rampScheduleId: "ramp_checkout_banner",
  rampName: "Checkout banner ramp",
  orgId: "org_notification_test",
  currentStepIndex: 1,
  status: "running",
});

const sampleEvents = {
  "feature.created": () => ({
    event: "feature.created",
    object: "feature",
    data: { object: sampleFeature() },
  }),
  "feature.updated": () => ({
    event: "feature.updated",
    object: "feature",
    data: {
      object: sampleFeature({
        defaultValue: "true",
        description: "Controls the checkout banner and copy treatment",
      }),
      previous_attributes: {
        defaultValue: "false",
        description: "Controls the checkout banner treatment",
      },
      changes: sampleFeatureDiff,
    },
  }),
  "feature.deleted": () => ({
    event: "feature.deleted",
    object: "feature",
    data: { object: sampleFeature({ archived: true }) },
  }),
  "feature.saferollout.ship": () => ({
    event: "feature.saferollout.ship",
    object: "feature",
    data: {
      object: {
        featureId: "checkout-banner",
        safeRolloutId: "sr_checkout_banner",
        environment: TEST_ENVIRONMENT,
      },
    },
  }),
  "feature.saferollout.rollback": () => ({
    event: "feature.saferollout.rollback",
    object: "feature",
    data: {
      object: {
        featureId: "checkout-banner",
        safeRolloutId: "sr_checkout_banner",
        environment: TEST_ENVIRONMENT,
      },
    },
  }),
  "feature.saferollout.unhealthy": () => ({
    event: "feature.saferollout.unhealthy",
    object: "feature",
    data: {
      object: {
        featureId: "checkout-banner",
        safeRolloutId: "sr_checkout_banner",
        environment: TEST_ENVIRONMENT,
        unhealthyReason: ["srm", "multipleExposures"],
      },
    },
  }),
  "feature.rampSchedule.created": () => ({
    event: "feature.rampSchedule.created",
    object: "feature",
    data: {
      object: {
        rampScheduleId: "ramp_checkout_banner",
        rampName: "Checkout banner ramp",
        orgId: "org_notification_test",
        entityType: "feature",
        entityId: "checkout-banner",
      },
    },
  }),
  "feature.rampSchedule.deleted": () => ({
    event: "feature.rampSchedule.deleted",
    object: "feature",
    data: {
      object: {
        rampScheduleId: "ramp_checkout_banner",
        rampName: "Checkout banner ramp",
        orgId: "org_notification_test",
      },
    },
  }),
  "feature.rampSchedule.actions.started": () => ({
    event: "feature.rampSchedule.actions.started",
    object: "feature",
    data: { object: sampleRamp() },
  }),
  "feature.rampSchedule.actions.completed": () => ({
    event: "feature.rampSchedule.actions.completed",
    object: "feature",
    data: { object: sampleRamp() },
  }),
  "feature.rampSchedule.actions.step.advanced": () => ({
    event: "feature.rampSchedule.actions.step.advanced",
    object: "feature",
    data: { object: sampleRamp() },
  }),
  "feature.rampSchedule.actions.rolledBack": () => ({
    event: "feature.rampSchedule.actions.rolledBack",
    object: "feature",
    data: { object: { ...sampleRamp(), targetStepIndex: 0 } },
  }),
  "feature.rampSchedule.actions.jumped": () => ({
    event: "feature.rampSchedule.actions.jumped",
    object: "feature",
    data: { object: { ...sampleRamp(), targetStepIndex: 0 } },
  }),
  "feature.rampSchedule.actions.errorPaused": () => ({
    event: "feature.rampSchedule.actions.errorPaused",
    object: "feature",
    data: {
      object: {
        ...sampleRamp(),
        status: "paused",
        reason:
          'Rule "fr_banner" on "checkout-banner" is a force rule with no hash attribute, so this ramp cannot control its coverage.',
      },
    },
  }),
  "feature.rampSchedule.actions.stepHeld": () => ({
    event: "feature.rampSchedule.actions.stepHeld",
    object: "feature",
    data: {
      object: {
        ...sampleRamp(),
        reason: "Experiment health: SRM check failed — holding step (p=0.0004)",
      },
    },
  }),
  "feature.rampSchedule.actions.stepRetrying": () => ({
    event: "feature.rampSchedule.actions.stepRetrying",
    object: "feature",
    data: {
      object: {
        ...sampleRamp(),
        reason:
          "Operation `featurerevisions.findOne()` buffering timed out after 10000ms",
        attempts: 1,
        maxAttempts: 10,
        nextAttemptAt: "2026-01-01T00:00:05.000Z",
      },
    },
  }),
  "feature.rampSchedule.actions.stepRecovered": () => ({
    event: "feature.rampSchedule.actions.stepRecovered",
    object: "feature",
    data: { object: { ...sampleRamp(), attempts: 3 } },
  }),
  "feature.rampSchedule.actions.paused": () => ({
    event: "feature.rampSchedule.actions.paused",
    object: "feature",
    data: { object: { ...sampleRamp(), status: "paused" } },
  }),
  "feature.rampSchedule.actions.resumed": () => ({
    event: "feature.rampSchedule.actions.resumed",
    object: "feature",
    data: { object: sampleRamp() },
  }),
  "feature.rampSchedule.actions.step.approvalRequired": () => ({
    event: "feature.rampSchedule.actions.step.approvalRequired",
    object: "feature",
    data: {
      object: {
        ...sampleRamp(),
        approvalNotes: "Please confirm guardrail metrics before advancing.",
      },
    },
  }),
  "feature.revision.created": () => ({
    event: "feature.revision.created",
    object: "feature",
    data: { object: sampleRevision() },
  }),
  "feature.revision.discarded": () => ({
    event: "feature.revision.discarded",
    object: "feature",
    data: { object: sampleRevision() },
  }),
  "feature.revision.rebased": () => ({
    event: "feature.revision.rebased",
    object: "feature",
    data: { object: sampleRevision() },
  }),
  "feature.revision.published": () => ({
    event: "feature.revision.published",
    object: "feature",
    data: { object: sampleRevision() },
  }),
  "feature.revision.updated": () => ({
    event: "feature.revision.updated",
    object: "feature",
    data: {
      object: {
        ...sampleRevision(),
        change: "rule.update",
        environments: [TEST_ENVIRONMENT],
      },
    },
  }),
  "feature.revision.reviewRequested": () => ({
    event: "feature.revision.reviewRequested",
    object: "feature",
    data: {
      object: {
        ...sampleRevision(),
        reviewComment: "Ready for design review.",
      },
    },
  }),
  "feature.revision.approved": () => ({
    event: "feature.revision.approved",
    object: "feature",
    data: {
      object: {
        ...sampleRevision(),
        reviewer: {
          type: "dashboard",
          id: "reviewer-notification-test",
          name: "Review Bot",
          email: "review@example.com",
        },
        reviewComment: "Looks good for the test.",
      },
    },
  }),
  "feature.revision.changesRequested": () => ({
    event: "feature.revision.changesRequested",
    object: "feature",
    data: {
      object: {
        ...sampleRevision(),
        reviewer: {
          type: "dashboard",
          id: "reviewer-notification-test",
          name: "Review Bot",
          email: "review@example.com",
        },
        reviewComment: "Looks good for the test.",
      },
    },
  }),
  "feature.revision.commented": () => ({
    event: "feature.revision.commented",
    object: "feature",
    data: {
      object: {
        ...sampleRevision(),
        reviewer: {
          type: "dashboard",
          id: "reviewer-notification-test",
          name: "Review Bot",
          email: "review@example.com",
        },
        reviewComment: "Can we tighten the rollout condition?",
      },
    },
  }),
  "feature.revision.reverted": () => ({
    event: "feature.revision.reverted",
    object: "feature",
    data: {
      object: { ...sampleRevision(), revertedToVersion: 2 },
    },
  }),
  "experiment.created": () => ({
    event: "experiment.created",
    object: "experiment",
    data: { object: sampleExperiment() },
  }),
  "experiment.updated": () => ({
    event: "experiment.updated",
    object: "experiment",
    data: {
      object: sampleExperiment({
        resultSummary: {
          status: "ship-now",
          winner: "var_treatment",
          conclusions: "Treatment increased checkout starts.",
          releasedVariationId: "var_treatment",
          excludeFromPayload: false,
        },
      }),
      previous_attributes: {
        status: "draft",
        resultSummary: {
          status: "running",
          winner: "",
          conclusions: "",
          releasedVariationId: "",
          excludeFromPayload: false,
        },
      },
      changes: sampleExperimentDiff,
    },
  }),
  "experiment.deleted": () => ({
    event: "experiment.deleted",
    object: "experiment",
    data: { object: sampleExperiment({ archived: true }) },
  }),
  "experiment.warning": () => ({
    event: "experiment.warning",
    object: "experiment",
    data: {
      object: {
        type: "srm",
        experimentName: "Checkout CTA",
        ownerEmail: "notification-test@example.com",
        experimentId: "exp_checkout_cta",
        threshold: 0.001,
        // A 62/38 split on a 50/50 phase: clearly beyond the threshold.
        pValue: 0.00042,
        durationDays: 12,
        variations: [
          { name: "Control", users: 6213, weight: 0.5 },
          { name: "Treatment", users: 3787, weight: 0.5 },
        ],
      },
    },
  }),
  "experiment.status.started": () => ({
    event: "experiment.status.started",
    object: "experiment",
    data: {
      object: {
        type: "started",
        experimentId: "exp_checkout_cta",
        experimentName: "Checkout CTA",
        ownerEmail: "notification-test@example.com",
        phaseName: "Main",
        goalMetricNames: ["Checkout starts", "Revenue per visitor"],
        linkedFeatureCount: 1,
        visualChangesetCount: 0,
        urlRedirectCount: 0,
      },
    },
  }),
  "experiment.status.stopped": () => ({
    event: "experiment.status.stopped",
    object: "experiment",
    data: {
      object: {
        type: "stopped",
        experimentId: "exp_checkout_cta",
        experimentName: "Checkout CTA",
        ownerEmail: "notification-test@example.com",
        results: "won",
        enableTemporaryRollout: true,
        releasedVariationName: "Treatment",
        reason: "Treatment increased checkout starts.",
        winningVariationName: "Treatment",
        winningVariationIndex: 1,
        totalUsers: 48200,
        durationDays: 21,
        goalMetric: {
          metricId: "met_checkout_start",
          metricName: "Checkout starts",
          snapshotId: "snp_sample",
          statsEngine: "bayesian",
          differenceType: "relative",
          control: {
            variationId: "var_control",
            variationName: "Control",
            users: 24100,
            value: 0.051,
          },
          variations: [
            {
              variationId: "var_treatment",
              variationName: "Treatment",
              variationIndex: 1,
              users: 24100,
              value: 0.0541,
              uplift: 0.061,
              upliftStddev: 0.012,
              ci: [0.038, 0.084],
              chanceToWin: 0.991,
              significant: true,
            },
          ],
        },
      },
    },
  }),
  "experiment.info.significance": () => ({
    event: "experiment.info.significance",
    object: "experiment",
    data: {
      object: {
        experimentName: "Checkout CTA",
        ownerEmail: "notification-test@example.com",
        experimentId: "exp_checkout_cta",
        variationId: "var_treatment",
        variationName: "Treatment",
        metricName: "Checkout starts",
        metricId: "met_checkout_start",
        statsEngine: "bayesian",
        criticalValue: 0.97,
        winning: true,
      },
    },
  }),
  "experiment.decision.ship": () => ({
    event: "experiment.decision.ship",
    object: "experiment",
    data: {
      object: {
        source: "analysis",
        experimentName: "Checkout CTA",
        ownerEmail: "notification-test@example.com",
        experimentId: "exp_checkout_cta",
        decisionDescription: "The treatment is above the decision threshold.",
      },
    },
  }),
  "experiment.decision.rollback": () => ({
    event: "experiment.decision.rollback",
    object: "experiment",
    data: {
      object: {
        source: "analysis",
        experimentName: "Checkout CTA",
        ownerEmail: "notification-test@example.com",
        experimentId: "exp_checkout_cta",
        decisionDescription: "The treatment is underperforming the baseline.",
      },
    },
  }),
  "experiment.decision.review": () => ({
    event: "experiment.decision.review",
    object: "experiment",
    data: {
      object: {
        source: "analysis",
        experimentName: "Checkout CTA",
        ownerEmail: "notification-test@example.com",
        experimentId: "exp_checkout_cta",
        decisionDescription:
          "The result reached power but needs stakeholder review.",
      },
    },
  }),
} satisfies {
  [Name in PreviewNotificationEventName]: () => Pick<
    Extract<NotificationEvent, { event: Name }>,
    "event" | "object" | "data"
  >;
};

export const sampleNotificationEventNames = Object.keys(sampleEvents);

export const getSampleEventPayload = ({
  context,
  eventName,
}: {
  context: SampleContext;
  eventName: PreviewNotificationEventName;
}): NotificationEvent => ({
  ...sampleEvents[eventName](),
  api_version: API_VERSION,
  created: Date.now(),
  projects: [TEST_PROJECT],
  tags: [TEST_TAG],
  environments: [TEST_ENVIRONMENT],
  containsSecrets: false,
  user: testUser(context),
});
