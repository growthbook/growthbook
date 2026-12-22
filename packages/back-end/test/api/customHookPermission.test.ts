import mongoose from "mongoose";
import request from "supertest";
import type { OrganizationInterface } from "shared/types/organization";
import type { CustomHookInterface } from "shared/validators";
import { setupApp } from "./api.setup";
import { makePersonaContext } from "./permission-personas.fixture";

const { app, setReqContext } = setupApp();

const ROLES = {
  flag_editor: ["ReadData", "FlagsEditDrafts"],
  flag_hooks: ["ReadData", "FlagsCustomHooks"],
  exp_editor: ["ReadData", "ExperimentsEdit"],
  exp_hooks: ["ReadData", "ExperimentsCustomHooks"],
  all_hooks: ["ReadData", "CustomHooksFullAccess"],
} as const;

const org = {
  id: "org_custom_hook_permission",
  name: "Custom Hook Permission",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  customRoles: Object.entries(ROLES).map(([id, policies]) => ({
    id,
    description: "",
    policies,
  })),
  members: Object.keys(ROLES).map((role) => ({
    id: `u_${role}`,
    role,
    limitAccessByEnvironment: false,
    environments: [],
  })),
  settings: { environments: [{ id: "production", description: "" }] },
} as unknown as OrganizationInterface;

const as = (role: string) => {
  const context = makePersonaContext(org, role, `u_${role}`);
  setReqContext(context);
  return context;
};

const post = (path: string, body: Record<string, unknown>) =>
  request(app).post(path).send(body).set("Authorization", "Bearer x");

const collection = (name: string) => mongoose.connection.collection(name);

const HOOKS = {
  feature: { hook: "validateFeature", entityId: "feat_hooked" },
  experiment: { hook: "validateExperiment", entityId: "exp_hooked" },
} as const;
type Entity = keyof typeof HOOKS;

const hookBody = (entity: Entity) => ({
  name: "Require a description",
  code: "",
  entityType: entity,
  ...HOOKS[entity],
});

const seedHook = async (entity: Entity) => {
  const hook = {
    ...hookBody(entity),
    id: `hook_${entity}`,
    organization: org.id,
    dateCreated: new Date(),
    dateUpdated: new Date(),
    enabled: true,
    projects: [],
  };
  await collection("customhooks").insertOne({ ...hook });
  return hook as CustomHookInterface;
};

beforeEach(async () => {
  const base = {
    organization: org.id,
    project: "",
    owner: "",
    tags: [],
    description: "",
    archived: false,
    dateCreated: new Date(),
    dateUpdated: new Date(),
  };
  await collection("features").insertOne({
    ...base,
    id: HOOKS.feature.entityId,
    version: 1,
    valueType: "boolean",
    defaultValue: "false",
    rules: [],
    environmentSettings: {},
  });
  await collection("experiments").insertOne({
    ...base,
    id: HOOKS.experiment.entityId,
    uid: "uidhooked",
    trackingKey: "hooked",
    name: "Hooked",
    status: "draft",
    hashAttribute: "id",
    hashVersion: 2,
    variations: [],
    phases: [],
    goalMetrics: [],
    secondaryMetrics: [],
    guardrailMetrics: [],
  });
});

afterEach(async () => {
  for (const name of ["features", "experiments", "customhooks"]) {
    await collection(name).deleteMany({ organization: org.id });
  }
});

describe("managing a hook scoped to one entity", () => {
  it.each([
    ["feature", "flag_editor", 403],
    ["feature", "flag_hooks", 200],
    ["experiment", "exp_editor", 403],
    ["experiment", "exp_hooks", 200],
  ] as const)("%s hook as %s: %i", async (entity, role, status) => {
    const hook = await seedHook(entity);
    as(role);

    const created = await post("/api/v1/custom-hooks", hookBody(entity));
    const updated = await post(`/api/v1/custom-hooks/${hook.id}`, {
      enabled: false,
    });
    const tested = await post("/api/v1/custom-hooks/test", {
      functionBody: "",
      entityType: entity,
      entityId: HOOKS[entity].entityId,
    });
    const deleted = await request(app)
      .delete(`/api/v1/custom-hooks/${hook.id}`)
      .set("Authorization", "Bearer x");

    expect({
      created: created.status,
      updated: updated.status,
      tested: tested.status,
      deleted: deleted.status,
    }).toEqual({
      created: status,
      updated: status,
      tested: status,
      deleted: status,
    });
  });

  it.each([
    ["feature", "flag_hooks", 403],
    ["experiment", "exp_hooks", 403],
    ["feature", "all_hooks", 200],
  ] as const)(
    "widening a %s hook to Global as %s: %i",
    async (entity, role, status) => {
      const hook = await seedHook(entity);
      as(role);

      const res = await post(`/api/v1/custom-hooks/${hook.id}`, {
        entityType: null,
        entityId: null,
      });

      expect(res.status).toBe(status);
    },
  );

  it("records a run for someone who cannot manage the hook", async () => {
    const hook = await seedHook("feature");
    as("flag_editor").models.customHooks.logFailure(hook);

    const deadline = Date.now() + 5000;
    let stored = null;
    while (!stored && Date.now() < deadline) {
      stored = await collection("customhooks").findOne({
        id: hook.id,
        lastFailure: { $exists: true },
      });
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(stored).not.toBeNull();
  });
});
