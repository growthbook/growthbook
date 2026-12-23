import request from "supertest";
import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { runInSandbox } from "back-end/src/enterprise/sandbox/sandbox-pool";
import { collectValidateFeatureHookResults } from "back-end/src/enterprise/sandbox/sandbox-eval";
import {
  createInitialRevision,
  createRevision,
} from "back-end/src/models/FeatureRevisionModel";
import { getFeature } from "back-end/src/models/FeatureModel";
import { setupApp } from "../api.setup";

// Regression tests: a custom-hook rejection on the rule-add endpoint must not orphan a SafeRollout doc

jest.mock("back-end/src/enterprise/sandbox/sandbox-pool", () => ({
  runInSandbox: jest.fn(),
}));

// Field validation needs a real datasource + metrics; return a canned valid shape instead
jest.mock("back-end/src/validators/safe-rollout", () => ({
  validateSafeRolloutFields: jest.fn(async () => ({
    datasourceId: "ds_1",
    exposureQueryId: "q_1",
    guardrailMetricIds: ["met_1"],
    maxDuration: { amount: 3, unit: "days" },
    autoRollback: false,
  })),
}));

const mockRunInSandbox = runInSandbox as jest.MockedFunction<
  typeof runInSandbox
>;

const ORG = {
  id: "org_hooks_test",
  name: "Hooks Test",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [],
  settings: {
    environments: [
      { id: "production", description: "" },
      { id: "dev", description: "" },
    ],
    attributeSchema: [
      { property: "id", datatype: "string" },
      { property: "appVersion", datatype: "string", projects: ["prj_desktop"] },
    ],
  },
} as unknown as OrganizationInterface;

const FEATURE_ID = "feat_hooks_test";

function makeContext(query: Record<string, string> = {}) {
  return new ReqContextClass({
    org: ORG,
    auditUser: { type: "api_key", apiKey: "key_test" },
    role: "admin",
    // context.ignoreWarnings reads req.query
    req: { query, headers: {} } as unknown as Request,
  });
}

async function seedFeature(overrides: Record<string, unknown> = {}) {
  await mongoose.connection.collection("features").insertOne({
    id: FEATURE_ID,
    organization: ORG.id,
    version: 1,
    defaultValue: "false",
    valueType: "boolean",
    owner: "",
    description: "",
    project: "",
    tags: [],
    dateCreated: new Date(),
    dateUpdated: new Date(),
    rules: [],
    environmentSettings: {
      production: { enabled: true },
      dev: { enabled: false },
    },
    archived: false,
    ...overrides,
  });
}

async function seedDraftRevision(context: ReqContextClass) {
  const feature = await getFeature(context, FEATURE_ID);
  if (!feature) throw new Error("seed feature missing");
  // createRevision requires a published base revision for feature.version.
  await createInitialRevision(context, feature, context.auditUser, [
    "production",
    "dev",
  ]);
  return createRevision({
    context,
    feature,
    user: context.auditUser,
    baseVersion: feature.version,
    environments: ["production", "dev"],
    publish: false,
    changes: {},
    org: ORG,
    canBypassApprovalChecks: false,
  });
}

async function seedRevisionHook(
  code = "// behavior comes from the mock",
  hook = "validateFeatureRevision",
  id = "hook_test_1",
) {
  await mongoose.connection.collection("customhooks").insertOne({
    id,
    organization: ORG.id,
    dateCreated: new Date(),
    dateUpdated: new Date(),
    enabled: true,
    projects: [],
    name: "test revision hook",
    hook,
    code,
  });
}

const SAFE_ROLLOUT_RULE_BODY = {
  environment: "production",
  rule: {
    type: "safe-rollout",
    controlValue: "false",
    variationValue: "true",
    hashAttribute: "id",
    safeRolloutFields: {
      datasourceId: "ds_1",
      exposureQueryId: "q_1",
      guardrailMetricIds: ["met_1"],
      maxDuration: { amount: 3, unit: "days" },
    },
  },
};

describe("rule-add custom hook prevalidation", () => {
  const { app, setReqContext } = setupApp();

  let premiumSpy: jest.SpyInstance;

  beforeEach(() => {
    premiumSpy = jest
      .spyOn(ReqContextClass.prototype, "hasPremiumFeature")
      .mockReturnValue(true);
    mockRunInSandbox.mockResolvedValue({ ok: true, warnings: [] });
  });

  afterEach(() => {
    premiumSpy.mockRestore();
  });

  async function setup() {
    const context = makeContext();
    setReqContext(context);
    await seedFeature();
    const revision = await seedDraftRevision(context);
    await seedRevisionHook();
    return { context, revision };
  }

  it("does not create a safeRollout doc when a hook rejects the revision", async () => {
    const { revision } = await setup();
    mockRunInSandbox.mockResolvedValue({
      ok: false,
      rejected: true,
      error: "Rejected by hook",
      warnings: [],
    });

    const response = await request(app)
      .post(
        `/api/v1/features/${FEATURE_ID}/revisions/${revision.version}/rules`,
      )
      .set("Authorization", "Bearer foo")
      .send(SAFE_ROLLOUT_RULE_BODY);

    expect(response.status).toBe(400);
    expect(response.body.message).toContain("Rejected by hook");

    // No orphaned safeRollout doc
    expect(
      await mongoose.connection.collection("saferollout").countDocuments(),
    ).toBe(0);

    // Revision untouched
    const revisionDoc = await mongoose.connection
      .collection("featurerevisions")
      .findOne({ featureId: FEATURE_ID, version: revision.version });
    expect(revisionDoc?.rules ?? []).toHaveLength(0);
  });

  it("does not create a safeRollout doc on an unacknowledged soft warning, and creates exactly one on the ignoreWarnings retry", async () => {
    const { revision } = await setup();
    mockRunInSandbox.mockResolvedValue({
      ok: true,
      warnings: ["check this"],
    });

    const warned = await request(app)
      .post(
        `/api/v1/features/${FEATURE_ID}/revisions/${revision.version}/rules`,
      )
      .set("Authorization", "Bearer foo")
      .send(SAFE_ROLLOUT_RULE_BODY);

    expect(warned.status).toBe(422);
    expect(warned.body.warnings).toEqual(["check this"]);
    expect(
      await mongoose.connection.collection("saferollout").countDocuments(),
    ).toBe(0);

    // Pre-fix, the ignoreWarnings retry produced a second safeRollout doc; now exactly one
    setReqContext(makeContext({ ignoreWarnings: "true" }));
    const retried = await request(app)
      .post(
        `/api/v1/features/${FEATURE_ID}/revisions/${revision.version}/rules?ignoreWarnings=true`,
      )
      .set("Authorization", "Bearer foo")
      .send(SAFE_ROLLOUT_RULE_BODY);

    expect(retried.status).toBe(200);
    expect(
      await mongoose.connection.collection("saferollout").countDocuments(),
    ).toBe(1);
  });

  it("double-fires hooks on a successful save (prevalidate + authoritative)", async () => {
    const { revision } = await setup();
    mockRunInSandbox.mockResolvedValue({ ok: true, warnings: [] });

    const response = await request(app)
      .post(
        `/api/v1/features/${FEATURE_ID}/revisions/${revision.version}/rules`,
      )
      .set("Authorization", "Bearer foo")
      .send(SAFE_ROLLOUT_RULE_BODY);

    expect(response.status).toBe(200);
    // One from prevalidateRevisionUpdate, one from updateRevision
    expect(mockRunInSandbox).toHaveBeenCalledTimes(2);
    expect(
      await mongoose.connection.collection("saferollout").countDocuments(),
    ).toBe(1);

    const revisionDoc = await mongoose.connection
      .collection("featurerevisions")
      .findOne({ featureId: FEATURE_ID, version: revision.version });
    expect(revisionDoc?.rules).toHaveLength(1);
    expect(revisionDoc?.rules[0].type).toBe("safe-rollout");
  });

  const GATE = [{ id: "placeholder", condition: '{"value": true}' }];
  const gateOn = (id: string) => [{ ...GATE[0], id }];

  async function addRuleWithHook(code: string) {
    const context = makeContext();
    setReqContext(context);
    await seedFeature({ id: "grandparent", project: "prj_web" });
    await seedFeature({
      id: "parent",
      project: "prj_web",
      targetingProjects: ["prj_desktop"],
      prerequisites: gateOn("grandparent"),
      rules: [
        {
          id: "fr_parent",
          type: "force",
          description: "",
          value: "true",
          enabled: true,
          allEnvironments: true,
          condition: '{"appVersion":"2"}',
          savedGroups: [{ match: "any", ids: ["grp_outer"] }],
        },
      ],
    });
    await seedFeature({ prerequisites: gateOn("parent") });
    await seedFeature({
      id: "child",
      project: "prj_desktop",
      prerequisites: gateOn(FEATURE_ID),
    });
    await seedFeature({
      id: "grandchild",
      rules: [
        {
          id: "fr_grandchild",
          type: "force",
          description: "",
          value: "true",
          enabled: true,
          allEnvironments: true,
          prerequisites: gateOn("child"),
        },
      ],
    });
    await seedFeature({ id: "unrelated" });
    const group = {
      organization: ORG.id,
      owner: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      projects: [],
    };
    await mongoose.connection.collection("savedgroups").insertMany([
      {
        ...group,
        id: "grp_outer",
        groupName: "Outer",
        type: "condition",
        condition: '{"$savedGroups":["grp_inner"]}',
      },
      {
        ...group,
        id: "grp_inner",
        groupName: "Inner",
        type: "list",
        attributeKey: "id",
        values: ["secret-id"],
      },
    ]);
    const experiment = {
      organization: ORG.id,
      project: "prj_desktop",
      status: "running",
      variations: [],
    };
    const gatedOn = (id: string) => ({ prerequisites: gateOn(id) });
    await mongoose.connection.collection("experiments").insertMany([
      {
        ...experiment,
        id: "exp_direct",
        name: "Direct",
        phases: [gatedOn(FEATURE_ID)],
      },
      {
        ...experiment,
        id: "exp_indirect",
        name: "Indirect",
        phases: [gatedOn("grandchild")],
      },
      {
        ...experiment,
        id: "exp_earlier_phase",
        name: "Earlier phase",
        phases: [gatedOn(FEATURE_ID), gatedOn("unrelated")],
      },
      {
        ...experiment,
        id: "exp_archived",
        name: "Archived",
        archived: true,
        phases: [gatedOn(FEATURE_ID)],
      },
    ]);
    const revision = await seedDraftRevision(context);
    await seedRevisionHook(code);

    const response = await request(app)
      .post(
        `/api/v1/features/${FEATURE_ID}/revisions/${revision.version}/rules`,
      )
      .set("Authorization", "Bearer foo")
      .send({
        environment: "production",
        rule: { type: "force", value: "true" },
      });
    expect(response.status).toBe(200);
    return mockRunInSandbox.mock.calls[0][1];
  }

  it("gives a feature hook the context its code names", async () => {
    const args = await addRuleWithHook(
      "return [attributes, savedGroups, prerequisites, dependents, dependentExperiments];",
    );

    expect(args.attributes).toEqual([
      { property: "id", datatype: "string", projects: [], archived: false },
      {
        property: "appVersion",
        datatype: "string",
        projects: ["prj_desktop"],
        archived: false,
      },
    ]);
    expect(args.prerequisites).toEqual([
      {
        id: "parent",
        project: "prj_web",
        targetingProjects: ["prj_desktop"],
        targetingAllProjects: false,
        archived: false,
        prerequisites: gateOn("grandparent"),
        rules: [
          {
            id: "fr_parent",
            type: "force",
            description: "",
            enabled: true,
            allEnvironments: true,
            condition: '{"appVersion":"2"}',
            savedGroups: [{ match: "any", ids: ["grp_outer"] }],
          },
        ],
      },
      expect.objectContaining({ id: "grandparent", rules: [] }),
    ]);
    expect(args.dependents).toEqual([
      {
        id: "child",
        project: "prj_desktop",
        targetingProjects: [],
        targetingAllProjects: false,
      },
      expect.objectContaining({ id: "grandchild" }),
    ]);
    expect(args.dependentExperiments).toEqual([
      {
        id: "exp_direct",
        name: "Direct",
        project: "prj_desktop",
        status: "running",
        prerequisites: [FEATURE_ID],
      },
      expect.objectContaining({ id: "exp_indirect" }),
    ]);
    expect(args.savedGroups).toEqual([
      {
        id: "grp_outer",
        groupName: "Outer",
        type: "condition",
        condition: '{"$savedGroups":["grp_inner"]}',
        projects: [],
      },
      {
        id: "grp_inner",
        groupName: "Inner",
        type: "list",
        attributeKey: "id",
        projects: [],
      },
    ]);
  });

  it("loads only what the code names, and not a property of the same name", async () => {
    const args = await addRuleWithHook(
      "return [feature.prerequisites, feature?.savedGroups, ...dependents];",
    );

    expect(Object.keys(args).sort()).toEqual([
      "dependents",
      "feature",
      "revision",
    ]);
  });

  it("keeps one hook's context from a hook that does not name it", async () => {
    const plain = "return feature.id;";
    await seedRevisionHook(plain, "validateFeatureRevision", "hook_test_2");
    await addRuleWithHook("return dependents;");

    // The last run is the save itself, where both hooks match.
    const plainArgs = mockRunInSandbox.mock.calls
      .filter(([code]) => code === plain)
      .pop()?.[1];
    expect(Object.keys(plainArgs ?? {}).sort()).toEqual([
      "feature",
      "revision",
    ]);
  });

  it("reads another item's proposed state during a bulk publish", async () => {
    const context = makeContext();
    await seedFeature({ id: "parent", project: "prj_web" });
    await seedFeature({ prerequisites: gateOn("parent") });
    await seedRevisionHook("return prerequisites;", "validateFeature");
    const feature = await getFeature(context, FEATURE_ID);
    const parent = await getFeature(context, "parent");
    if (!feature || !parent) throw new Error("seed features missing");

    const scanContext = makeContext();
    scanContext.featureScanOverlay = new Map([
      ["parent", { ...parent, targetingProjects: ["prj_proposed"] }],
    ]);
    context.scanContextOverride = scanContext;
    await collectValidateFeatureHookResults({
      context,
      feature,
      original: null,
    });

    expect(mockRunInSandbox.mock.calls[0][1].prerequisites).toEqual([
      expect.objectContaining({
        id: "parent",
        targetingProjects: ["prj_proposed"],
      }),
    ]);
  });
});
