import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { FeatureRule, RampStep } from "shared/validators";
import { ReqContextClass } from "back-end/src/services/context";
import { finalizeRampActionsAfterPublish } from "back-end/src/models/FeatureModel";
import { getStartActionsFromRules } from "back-end/src/services/rampSchedule";
import { setupApp } from "../api/api.setup";

const ORG_ID = "org_ramp_update_isolation";
const FLAG = "flag_ramp_update_isolation";
const org = {
  id: ORG_ID,
  name: "Ramp Update Isolation",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [],
  settings: { environments: [{ id: "production" }] },
} as unknown as OrganizationInterface;

const rule = (id: string) => ({
  type: "rollout",
  id,
  description: "",
  value: "true",
  coverage: 1,
  hashAttribute: "id",
  enabled: true,
  allEnvironments: false,
  environments: ["production"],
});

const step = (ruleId: string, targetId: string, coverage: number) =>
  ({
    interval: 3600,
    actions: [
      {
        targetType: "feature-rule",
        targetId,
        patch: { ruleId, coverage },
      },
    ],
  }) as RampStep;

describe("ramp update actions applied after publish", () => {
  setupApp();
  let ctx: ReqContextClass;

  beforeEach(() => {
    ctx = new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_admin" },
      role: "admin",
      req: { query: {}, headers: {}, body: {} } as unknown as Request,
    });
    ctx.hasPremiumFeature = () => true;
  });

  it("applies the others when one is refused", async () => {
    const schedule = (
      name: string,
      ruleId: string,
      status: "running" | "pending",
      steps: RampStep[],
    ) =>
      ctx.models.rampSchedules.create({
        name,
        status,
        currentStepIndex: status === "running" ? 1 : -1,
        entityType: "feature",
        entityId: FLAG,
        targets: [
          {
            id: `t_${ruleId}`,
            entityType: "feature",
            entityId: FLAG,
            ruleId,
            status: "active",
          },
        ],
        startActions: getStartActionsFromRules({
          rules: [rule(ruleId)] as FeatureRule[],
          targetId: `t_${ruleId}`,
          ruleId,
        }),
        steps,
        endActions: [],
      });
    // Already on its second step, so an update cutting it to one is refused.
    const refused = await schedule("refused", "fr_a", "running", [
      step("fr_a", "t_fr_a", 0.25),
      step("fr_a", "t_fr_a", 0.5),
      step("fr_a", "t_fr_a", 1),
    ]);
    const applied = await schedule("applied", "fr_b", "pending", [
      step("fr_b", "t_fr_b", 0.25),
    ]);

    const feature = {
      id: FLAG,
      organization: ORG_ID,
      valueType: "boolean",
      defaultValue: "false",
      rules: [rule("fr_a"), rule("fr_b")],
    } as unknown as FeatureInterface;
    await mongoose.connection.collection("features").insertOne({ ...feature });
    const revision = {
      organization: ORG_ID,
      featureId: FLAG,
      version: 2,
      rampActions: [
        {
          mode: "update",
          rampScheduleId: refused.id,
          ruleId: "fr_a",
          steps: [step("fr_a", "t_fr_a", 0.1)],
        },
        {
          mode: "update",
          rampScheduleId: applied.id,
          ruleId: "fr_b",
          steps: [step("fr_b", "t_fr_b", 0.3)],
        },
      ],
    } as unknown as FeatureRevisionInterface;

    await finalizeRampActionsAfterPublish(
      ctx,
      feature,
      feature,
      revision,
      { rules: feature.rules },
      [],
    );

    const after = await ctx.models.rampSchedules.getById(applied.id);
    expect(after?.steps[0].actions[0].patch.coverage).toBe(0.3);
    const untouched = await ctx.models.rampSchedules.getById(refused.id);
    expect(untouched?.steps).toHaveLength(3);
  });
});
