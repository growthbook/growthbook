import mongoose from "mongoose";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { OrganizationInterface } from "shared/types/organization";
import type { ApiKeyInterface } from "shared/types/apikey";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { getFeature } from "back-end/src/models/FeatureModel";
import { getContextForAgendaJobByOrgObject } from "back-end/src/services/organizations";
import { ReqContextClass } from "back-end/src/services/context";
import {
  evaluateAllFeatures,
  evaluateFeature,
  getFeatureSimulationData,
} from "back-end/src/services/featureSimulation";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

jest.setTimeout(60000);

const NOW = new Date("2026-01-01T00:00:00.000Z");
const org = {
  id: "org_feature_simulation",
  name: "Feature simulation",
  ownerEmail: "owner@example.com",
  url: "",
  dateCreated: NOW,
  members: [],
  invites: [],
  settings: { environments: [{ id: "production", description: "" }] },
} as unknown as OrganizationInterface;

const gate = (id: string) => ({ id, condition: '{"value": true}' });

function feature(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    organization: org.id,
    owner: "",
    description: "",
    project: "prj_team",
    valueType: "string",
    defaultValue: "default",
    version: 1,
    archived: false,
    tags: [],
    prerequisites: [],
    environmentSettings: { production: { enabled: true } },
    rules: [],
    dateCreated: NOW,
    dateUpdated: NOW,
    ...extra,
  };
}

const rule = (id: string, extra: Record<string, unknown>) => ({
  id,
  description: "",
  enabled: true,
  allEnvironments: true,
  type: "force",
  ...extra,
});

// Every level gates on both flags of the one below, so paths double per level
function crossLinked(levels: number) {
  const flags: ReturnType<typeof feature>[] = [];
  let parents: string[] = [];
  for (let level = 1; level <= levels; level++) {
    const ids = [`linked_${level}_a`, `linked_${level}_b`];
    ids.forEach((id) => flags.push(boolFeature(id, parents)));
    parents = ids;
  }
  return [
    ...flags,
    feature("cross_linked", { prerequisites: parents.map(gate) }),
  ];
}

function chain(id: string, levels: number) {
  const ids = [...Array(levels)].map((_, i) => `${id}_${i}`);
  return [...ids, id].map((flag, i) => boolFeature(flag, ids.slice(i - 1, i)));
}

const boolFeature = (id: string, parents: string[]) =>
  feature(id, {
    valueType: "boolean",
    defaultValue: "true",
    prerequisites: parents.map(gate),
  });

const experimentRule = (id: string, value: string) =>
  rule(id, {
    type: "experiment-ref",
    experimentId: "exp_shared",
    variations: [
      { variationId: "0", value },
      { variationId: "1", value },
    ],
  });

const frenchOnly = {
  valueType: "boolean",
  defaultValue: "false",
  rules: [rule("fr", { value: "true", condition: '{"country":"FR"}' })],
};

let context: ReturnType<typeof getContextForAgendaJobByOrgObject>;

function teamOnlyContext() {
  return new ReqContextClass({
    org,
    auditUser: { type: "api_key", apiKey: "key_team" },
    apiKey: "key_team",
    role: "noaccess",
    apiKeyData: {
      id: "key_team",
      organization: org.id,
      role: "noaccess",
      projectRoles: [
        {
          project: "prj_team",
          role: "readonly",
          limitAccessByEnvironment: false,
          environments: [],
        },
      ],
    } as unknown as ApiKeyInterface,
  });
}

beforeAll(async () => {
  await connectTestMongo();
  const features = [
    feature("grandparent", frenchOnly),
    feature("parent", {
      valueType: "boolean",
      defaultValue: "true",
      prerequisites: [gate("grandparent")],
    }),
    feature("off", { valueType: "boolean", defaultValue: "false" }),
    feature("gated", { prerequisites: [gate("parent")] }),
    feature("gated_off", { prerequisites: [gate("off")] }),
    feature("rule_gated", {
      rules: [rule("r", { value: "ruled", prerequisites: [gate("parent")] })],
    }),
    feature("held", { holdout: { id: "hld_1", value: "held out" } }),
    feature("held_private", {
      valueType: "boolean",
      defaultValue: "true",
      holdout: { id: "hld_private", value: "false" },
    }),
    feature("held_private_child", { prerequisites: [gate("held_private")] }),
    feature("plain"),
    feature("archived", { archived: true }),
    feature("disabled", {
      environmentSettings: { production: { enabled: false } },
    }),
    feature("private", {
      project: "prj_private",
      valueType: "boolean",
      defaultValue: "true",
    }),
    feature("unavailable_gated", {
      prerequisites: ["archived", "disabled", "private", "deleted"].map(gate),
    }),
    feature("remote_parent", {
      valueType: "boolean",
      defaultValue: "false",
      rules: [
        rule("m", {
          value: "true",
          savedGroups: [{ match: "all", ids: ["grp_remote"] }],
        }),
      ],
    }),
    feature("reads_private", {
      valueType: "boolean",
      defaultValue: "true",
      prerequisites: [gate("private")],
    }),
    feature("reads_private_child", { prerequisites: [gate("reads_private")] }),
    feature("experiment_parent", {
      valueType: "boolean",
      defaultValue: "false",
      rules: [experimentRule("p", "true")],
    }),
    feature("experiment_child", {
      prerequisites: [gate("experiment_parent"), gate("off")],
      rules: [experimentRule("c", "tested")],
    }),
    feature("private_experiment_parent", {
      defaultValue: "off",
      rules: [
        rule("p", {
          type: "experiment-ref",
          experimentId: "exp_private",
          variations: [
            { variationId: "0", value: "on" },
            { variationId: "1", value: "on" },
          ],
        }),
      ],
    }),
    feature("private_experiment_child", {
      rules: [
        rule("r", {
          value: "ruled",
          prerequisites: [
            { id: "private_experiment_parent", condition: '{"value": "on"}' },
          ],
        }),
      ],
    }),
    feature("remote_gated", { prerequisites: [gate("remote_parent")] }),
    ...crossLinked(40),
    ...chain("deep", 100),
    ...chain("too_deep", 101),
    boolFeature("cycle_a", ["cycle_b"]),
    boolFeature("cycle_b", ["cycle_a"]),
    feature("on_cycle", { prerequisites: [gate("cycle_a")] }),
  ];
  const db = mongoose.connection.db!;
  await db.collection("features").insertMany(features);
  await db.collection("featurerevisions").insertMany(
    features.map((f) => ({
      organization: org.id,
      featureId: f.id,
      version: 1,
      baseVersion: 0,
      status: "published",
      defaultValue: f.defaultValue,
      rules: f.rules,
      dateCreated: NOW,
      dateUpdated: NOW,
    })),
  );
  context = getContextForAgendaJobByOrgObject(org);
  await db.collection("savedgroups").insertOne({
    id: "grp_remote",
    organization: org.id,
    groupName: "Beta testers",
    owner: "",
    type: "remote",
    attributeKey: "id",
    projects: [],
    dateCreated: NOW,
    dateUpdated: NOW,
  });
  const holdout = (id: string, linkedFeatures: Record<string, unknown>) => ({
    id,
    organization: org.id,
    name: id,
    projects: [],
    experimentId: `exp_${id}`,
    linkedExperiments: {},
    linkedFeatures,
    environmentSettings: { production: { enabled: true } },
    dateCreated: NOW,
    dateUpdated: NOW,
  });
  const holdouts = [
    holdout("hld_1", { held: { id: "held", dateAdded: NOW } }),
    holdout("hld_unlinked", {}),
    {
      ...holdout("hld_private", {
        held_private: { id: "held_private", dateAdded: NOW },
      }),
      projects: ["prj_private"],
    },
    holdout("hld_remote", { other: { id: "other", dateAdded: NOW } }),
  ];
  await db.collection("holdouts").insertMany(holdouts);
  await db.collection("experiments").insertMany(
    holdouts.map((h) => ({
      id: h.experimentId,
      organization: org.id,
      type: "holdout",
      name: h.id,
      trackingKey: h.id,
      hashAttribute: "id",
      status: "running",
      archived: false,
      variations: [
        { id: "0", key: "0", name: "Holdout" },
        { id: "1", key: "1", name: "Treatment" },
      ],
      phases: [
        {
          name: "Main",
          dateStarted: NOW,
          coverage: 1,
          seed: "s",
          variationWeights: [1, 0],
          condition: '{"country":"FR"}',
          ...(h.id === "hld_remote" && {
            savedGroups: [{ match: "all", ids: ["grp_remote"] }],
          }),
        },
      ],
      dateCreated: NOW,
      dateUpdated: NOW,
    })),
  );
  const experiment = {
    id: "exp_shared",
    organization: org.id,
    project: "prj_team",
    type: "standard",
    name: "Shared",
    trackingKey: "shared",
    hashAttribute: "id",
    status: "running",
    archived: false,
    linkedFeatures: ["experiment_parent", "experiment_child"],
    variations: [
      { id: "0", key: "0", name: "Control" },
      { id: "1", key: "1", name: "Treatment" },
    ],
    phases: [
      {
        name: "Main",
        dateStarted: NOW,
        coverage: 1,
        seed: "s",
        variationWeights: [0.5, 0.5],
        condition: "{}",
      },
    ],
    dateCreated: NOW,
    dateUpdated: NOW,
  };
  await db.collection("experiments").insertMany([
    experiment,
    {
      ...experiment,
      id: "exp_private",
      project: "prj_private",
      name: "Secret launch",
      trackingKey: "secret-launch",
      linkedFeatures: ["private_experiment_parent"],
    },
  ]);
});

afterAll(async () => {
  await waitForIndexes();
  await disconnectTestMongo();
});

async function simulate(
  id: string,
  country: string,
  ctx = context,
  draft?: Partial<FeatureRevisionInterface>,
) {
  const live = (await getFeature(ctx, id)) as FeatureInterface;
  const revision = {
    featureId: id,
    version: draft ? 2 : 1,
    defaultValue: live.defaultValue,
    rules: live.rules,
    ...draft,
  } as FeatureRevisionInterface;
  const [result] = evaluateFeature({
    ...(await getFeatureSimulationData(ctx, live, revision)),
    attributes: { id: "u1", country },
  });
  return result;
}

async function simulateList(id: string, country: string, ctx = context) {
  const results = await evaluateAllFeatures({
    context: ctx,
    features: [(await getFeature(ctx, id)) as FeatureInterface],
    attributeValues: { id: "u1", country },
    environments: org.settings?.environments ?? [],
  });
  return results?.[0][id];
}

describe.each([
  { name: "a feature's simulation", run: simulate },
  { name: "the simulation of all features", run: simulateList },
])("$name", ({ run }) => {
  it.each([
    ["gated", "FR", "default", "defaultValue"],
    ["gated", "US", null, "prerequisite"],
    ["gated_off", "FR", null, "prerequisite"],
    ["rule_gated", "FR", "ruled", "force"],
    ["rule_gated", "US", "default", "defaultValue"],
    ["held", "FR", "held out", "force"],
    ["held", "US", "default", "defaultValue"],
  ])(
    "evaluates what %s is gated on for %s",
    async (id, country, value, src) => {
      const res = await run(id, country);
      expect(res?.enabled).toBe(true);
      expect(res?.result).toMatchObject({ value, source: src });
    },
  );

  it("evaluates prerequisites shared by many flags once", async () => {
    expect((await run("cross_linked", "FR"))?.result?.value).toBe("default");
  }, 10000);

  it("limits how deep prerequisites can be nested", async () => {
    expect((await run("deep", "FR"))?.result?.value).toBe(true);
    await expect(run("too_deep", "FR")).rejects.toThrow("100 levels");
  });

  it("reports prerequisites that form a cycle", async () => {
    for (const id of ["cycle_a", "on_cycle"]) {
      expect((await run(id, "FR"))?.result).toMatchObject({
        value: null,
        source: "cyclicPrerequisite",
      });
    }
  });

  it("reports null for prerequisites that aren't served", async () => {
    const result = await run("unavailable_gated", "FR", teamOnlyContext());
    expect(result?.prerequisites).toEqual([
      { id: "archived", value: null },
      { id: "disabled", value: null },
      { id: "private", hidden: true },
      { id: "deleted", hidden: true },
    ]);
  });

  it("gives everyone the same result, whatever they can read", async () => {
    for (const id of [
      "reads_private",
      "reads_private_child",
      "held_private",
      "held_private_child",
      "private_experiment_child",
    ]) {
      const restricted = await run(id, "FR", teamOnlyContext());
      const { result, inHoldout } = (await run(id, "FR")) ?? {};
      expect(restricted).toMatchObject({ result });
      expect(restricted?.inHoldout).toBe(inHoldout);
    }
  });

  it("hides the values of prerequisites the user can't fully read", async () => {
    const team = teamOnlyContext();
    expect((await run("reads_private", "FR", team))?.prerequisites).toEqual([
      { id: "private", hidden: true },
    ]);
    expect(
      (await run("reads_private_child", "FR", team))?.prerequisites,
    ).toEqual([{ id: "reads_private", value: true }]);
    const child = await run("private_experiment_child", "FR", team);
    expect(child?.result?.value).toBe("ruled");
    expect(child?.prerequisites).toEqual([
      { id: "private_experiment_parent", hidden: true },
    ]);
    expect(
      (await run("private_experiment_child", "FR"))?.prerequisites,
    ).toEqual([{ id: "private_experiment_parent", value: "on" }]);
  });

  it("returns nothing about an experiment the user can't read", async () => {
    const team = teamOnlyContext();
    for (const id of [
      "private_experiment_parent",
      "private_experiment_child",
    ]) {
      const response = JSON.stringify(await run(id, "FR", team));
      expect(response).not.toMatch(/secret/i);
    }
    expect(
      JSON.stringify(await run("private_experiment_parent", "FR")),
    ).toMatch(/secret-launch/);
  });

  it("leaves out a prerequisite's own steps when they share an experiment", async () => {
    const result = await run("experiment_child", "FR");
    expect(result?.prerequisites?.[0].value).toBe(true);
    expect(result?.log?.map(([msg]) => msg)).toEqual([
      "Skip invalid rule",
      "Feature blocked by prerequisite",
    ]);
  });

  it("reports the values of prerequisites and the holdout", async () => {
    const gated = await run("gated", "US");
    expect(gated?.prerequisites).toEqual([{ id: "parent", value: null }]);
    expect(gated?.log?.map(([msg]) => msg)).toEqual([
      "Feature blocked by prerequisite",
    ]);
    expect((await run("held", "FR"))?.inHoldout).toBe(true);
    expect((await run("held", "US"))?.inHoldout).toBe(false);
  });
});

it("evaluates prerequisites a draft adds", async () => {
  const draft = { prerequisites: [gate("parent")] };
  expect((await simulate("plain", "FR", context, draft)).result?.value).toBe(
    "default",
  );
  expect((await simulate("plain", "US", context, draft)).result?.source).toBe(
    "prerequisite",
  );
});

it("evaluates a holdout only a draft uses", async () => {
  const draft = { holdout: { id: "hld_unlinked", value: "held out" } };
  expect((await simulate("plain", "FR", context, draft)).result?.value).toBe(
    "held out",
  );
  expect((await simulate("plain", "US", context, draft)).result?.value).toBe(
    "default",
  );
});

it("lists the remote groups a prerequisite targets", async () => {
  const live = (await getFeature(context, "remote_gated")) as FeatureInterface;
  const { remoteGroups } = await getFeatureSimulationData(context, live, {
    featureId: live.id,
    version: 1,
    defaultValue: live.defaultValue,
    rules: live.rules,
  } as FeatureRevisionInterface);
  expect(remoteGroups).toEqual([{ id: "grp_remote", name: "Beta testers" }]);
});

it("lists no remote groups the user can't read", async () => {
  await mongoose.connection
    .db!.collection("savedgroups")
    .updateOne({ id: "grp_remote" }, { $set: { projects: ["prj_private"] } });
  const team = teamOnlyContext();
  const live = (await getFeature(team, "remote_gated")) as FeatureInterface;
  const { remoteGroups } = await getFeatureSimulationData(team, live, {
    featureId: live.id,
    version: 1,
    defaultValue: live.defaultValue,
    rules: live.rules,
  } as FeatureRevisionInterface);
  expect(remoteGroups).toEqual([]);
});

it("lists no remote groups of holdouts the feature isn't in", async () => {
  const live = (await getFeature(context, "held")) as FeatureInterface;
  const { remoteGroups } = await getFeatureSimulationData(context, live, {
    featureId: live.id,
    version: 1,
    defaultValue: live.defaultValue,
    rules: live.rules,
  } as FeatureRevisionInterface);
  expect(remoteGroups).toEqual([]);
});
