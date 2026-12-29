import mongoose from "mongoose";
import type { Response } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import type { FeatureInterface } from "shared/types/feature";
import type { SafeRolloutSnapshotInterface } from "shared/validators";
import { featureMetadataEnvelope } from "shared/util";
import { putSafeRolloutStatus } from "back-end/src/controllers/features";
import { checkAndRollbackSafeRollout } from "back-end/src/enterprise/saferollouts/safeRolloutUtils";
import { getFeature } from "back-end/src/models/FeatureModel";
import { getContextForAgendaJobByOrgObject } from "back-end/src/services/organizations";
import type { ReqContext } from "back-end/types/request";
import { setupApp } from "../api/api.setup";

jest.mock("back-end/src/enterprise", () => ({
  ...jest.requireActual("back-end/src/enterprise"),
  orgHasPremiumFeature: () => true,
}));

// Ending a safe rollout judges review on, and publishes, the draft as
// editFeatureRule returns it: the publish claim is guarded on its dateUpdated.

const ORG_ID = "org_safe_rollout_status";
const FEATURE_ID = "safe-rollout-status-flag";
const SAFE_ROLLOUT_ID = "sr_status_test";

const orgWith = (
  settings: Record<string, unknown>,
  member: Record<string, unknown> = {},
) =>
  ({
    id: ORG_ID,
    name: "Safe Rollout Status",
    ownerEmail: "t@t.co",
    url: "",
    dateCreated: new Date(),
    members: [
      {
        id: "u_admin",
        role: "admin",
        limitAccessByEnvironment: false,
        environments: [],
        ...member,
      },
    ],
    settings: {
      environments: [
        { id: "production", description: "" },
        { id: "staging", description: "" },
      ],
      ...settings,
    },
  }) as unknown as OrganizationInterface;

const rule = {
  id: "fr_safe",
  type: "safe-rollout",
  description: "",
  enabled: true,
  allEnvironments: false,
  environments: ["production"],
  controlValue: "false",
  variationValue: "true",
  safeRolloutId: SAFE_ROLLOUT_ID,
  status: "running",
  hashAttribute: "id",
  seed: "seed",
  trackingKey: "sr-key",
};

const createdBy = {
  type: "dashboard",
  id: "u_admin",
  email: "a@t.co",
  name: "A",
};

describe("putSafeRolloutStatus", () => {
  setupApp();

  beforeEach(async () => {
    for (const c of ["features", "featurerevisions", "saferollout"]) {
      await mongoose.connection
        .collection(c)
        .deleteMany({ organization: ORG_ID });
    }
    const past = new Date(Date.now() - 60_000);
    const feature = {
      id: FEATURE_ID,
      organization: ORG_ID,
      valueType: "boolean",
      defaultValue: "false",
      version: 1,
      project: "",
      environmentSettings: { production: { enabled: true, rules: [] } },
      rules: [rule],
      dateCreated: past,
      dateUpdated: past,
    };
    await mongoose.connection.collection("features").insertOne(feature);
    await mongoose.connection.collection("featurerevisions").insertOne({
      organization: ORG_ID,
      featureId: FEATURE_ID,
      version: 1,
      status: "published",
      baseVersion: 1,
      createdBy,
      comment: "",
      rules: [rule],
      defaultValue: "false",
      environmentsEnabled: { production: true },
      prerequisites: [],
      archived: false,
      holdout: null,
      // As createRevision writes it, so an unedited draft matches live exactly.
      metadata: featureMetadataEnvelope(feature as unknown as FeatureInterface),
      dateCreated: past,
      dateUpdated: past,
    });
    await mongoose.connection.collection("saferollout").insertOne({
      id: SAFE_ROLLOUT_ID,
      organization: ORG_ID,
      featureId: FEATURE_ID,
      datasourceId: "ds_1",
      exposureQueryId: "eq_1",
      guardrailMetricIds: ["met_1"],
      maxDuration: { amount: 7, unit: "days" },
      autoRollback: false,
      autoSnapshots: true,
      status: "running",
      startedAt: past,
      rampUpSchedule: {
        enabled: false,
        step: 0,
        steps: [],
        rampUpCompleted: false,
      },
      dateCreated: past,
      dateUpdated: past,
    });
  });

  const endRollout = async (org: OrganizationInterface, ruleId = rule.id) => {
    const captured: { status?: number; body?: { version: number } } = {};
    const res = {
      locals: { eventAudit: createdBy },
      status(code: number) {
        captured.status = code;
        return this;
      },
      json(payload: { version: number }) {
        captured.body = payload;
        return this;
      },
    } as unknown as Response;
    await putSafeRolloutStatus(
      {
        params: { id: FEATURE_ID },
        body: {
          status: "rolled-back",
          environment: "production",
          ruleId,
        },
        organization: org,
        userId: "u_admin",
        email: "a@t.co",
        name: "A",
        query: {},
        headers: {},
        audit: jest.fn(),
      } as unknown as Parameters<typeof putSafeRolloutStatus>[0],
      res as Parameters<typeof putSafeRolloutStatus>[1],
    );
    return captured;
  };

  const stored = async (version: number) =>
    mongoose.connection
      .collection("featurerevisions")
      .findOne({ organization: ORG_ID, featureId: FEATURE_ID, version });

  const liveRuleStatus = async () =>
    (
      await mongoose.connection
        .collection("features")
        .findOne({ organization: ORG_ID, id: FEATURE_ID })
    )?.rules[0].status;

  const safeRolloutStatus = async () =>
    (
      await mongoose.connection
        .collection("saferollout")
        .findOne({ organization: ORG_ID, id: SAFE_ROLLOUT_ID })
    )?.status;

  it("publishes the status change when no review is required", async () => {
    const res = await endRollout(orgWith({}));

    expect(res.status).toBe(200);
    const revision = await stored(2);
    expect(revision?.status).toBe("published");
    expect(revision?.rules[0].status).toBe("rolled-back");
    expect(await safeRolloutStatus()).toBe("rolled-back");
  });

  it("leaves the status change as a draft when review is required", async () => {
    const res = await endRollout(
      orgWith({
        requireReviews: [
          {
            requireReviewOn: true,
            resetReviewOnChange: false,
            environments: [],
            projects: [],
          },
        ],
      }),
    );

    expect(res.status).toBe(200);
    const revision = await stored(2);
    expect(revision?.status).toBe("draft");
    expect(revision?.rules[0].status).toBe("rolled-back");
    expect(await safeRolloutStatus()).toBe("running");
  });

  it("leaves no draft behind when the rule reaches an environment the user cannot publish to", async () => {
    const bothEnvs = { "rules.0.environments": ["production", "staging"] };
    await mongoose.connection.collection("features").updateOne(
      { organization: ORG_ID, id: FEATURE_ID },
      {
        $set: {
          ...bothEnvs,
          "environmentSettings.staging": { enabled: true, rules: [] },
        },
      },
    );
    await mongoose.connection
      .collection("featurerevisions")
      .updateOne(
        { organization: ORG_ID, featureId: FEATURE_ID, version: 1 },
        { $set: { ...bothEnvs, "environmentsEnabled.staging": true } },
      );

    await expect(
      endRollout(
        orgWith(
          {},
          {
            role: "engineer",
            limitAccessByEnvironment: true,
            environments: ["production"],
          },
        ),
      ),
    ).rejects.toThrow("You do not have permission");

    expect(await stored(2)).toBeNull();
    expect(await safeRolloutStatus()).toBe("running");
  });

  it("refuses an unknown rule without creating a draft", async () => {
    await expect(endRollout(orgWith({}), "fr_missing")).rejects.toThrow(
      "Could not find rule",
    );

    expect(await stored(2)).toBeNull();
  });

  it("auto-rollback publishes the status change, as the snapshot job runs it", async () => {
    const context = getContextForAgendaJobByOrgObject(
      orgWith({}),
    ) as ReqContext;
    const feature = await getFeature(context, FEATURE_ID);
    const safeRollout =
      await context.models.safeRollout.getById(SAFE_ROLLOUT_ID);
    if (!feature || !safeRollout) throw new Error("fixtures missing");

    const status = await checkAndRollbackSafeRollout({
      context,
      updatedSafeRollout: {
        ...safeRollout,
        autoRollback: true,
        // A guardrail that lost under sequential testing is the rollback verdict.
        analysisSummary: {
          snapshotId: "snp_1",
          resultsStatus: {
            variations: [
              {
                variationId: "1",
                guardrailMetrics: { met_1: { status: "lost" } },
              },
            ],
            settings: { sequentialTesting: true },
          },
        },
      },
      safeRolloutSnapshot: {} as SafeRolloutSnapshotInterface,
      ruleId: rule.id,
      feature,
    });

    expect(status).toBe("rolled-back");
    const revision = await stored(2);
    expect(revision?.status).toBe("published");
    expect(revision?.rules[0].status).toBe("rolled-back");
    expect(await liveRuleStatus()).toBe("rolled-back");
    expect(await safeRolloutStatus()).toBe("rolled-back");
  });
});
