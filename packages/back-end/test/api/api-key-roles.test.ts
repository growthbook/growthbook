import mongoose from "mongoose";
import request from "supertest";
import type { ApiKeyInterface } from "shared/types/apikey";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { findOrganizationById } from "back-end/src/models/OrganizationModel";
import { clearCollections } from "back-end/test/test-helpers";
import { setupApp } from "./api.setup";

// SCIM refuses instances that don't log in through SSO.
jest.mock("shared/enterprise", () => ({
  ...jest.requireActual("shared/enterprise"),
  SSO_CONFIG: {},
}));
jest.mock("back-end/src/enterprise", () => ({
  ...jest.requireActual("back-end/src/enterprise"),
  orgHasPremiumFeature: () => true,
}));

const org = {
  id: "org_api_key_roles",
  name: "API key roles",
  ownerEmail: "owner@example.com",
  url: "",
  dateCreated: new Date("2026-01-01"),
  invites: [],
  members: [],
  customRoles: [
    { id: "flag_creator", description: "", policies: ["FlagsCreate"] },
  ],
  settings: { environments: [{ id: "production", description: "" }] },
} as unknown as OrganizationInterface;

const { app, setReqContext } = setupApp();

const rule = (role: string) => ({
  role,
  limitAccessByEnvironment: false,
  environments: [],
});

function adminContext() {
  const context = new ReqContextClass({
    org,
    auditUser: { type: "api_key", apiKey: "key_admin" },
    role: "admin",
  });
  context.hasPremiumFeature = () => true;
  return context;
}

async function actAsKey(
  roleId: string,
  projectRoles?: ApiKeyInterface["projectRoles"],
  keyOrg = org,
) {
  const { apiKey: key } =
    await adminContext().models.apiKeys.createOrganizationApiKey({
      description: roleId,
      roleId,
      projectRoles,
    });
  setReqContext(
    new ReqContextClass({
      org: keyOrg,
      auditUser: { type: "api_key", apiKey: key.id as string },
      apiKey: key.id,
      role: roleId,
      apiKeyData: key,
    }),
  );
}

const get = (path: string) =>
  request(app).get(path).set("Authorization", "Bearer x");
const post = (path: string, body: object) =>
  request(app).post(path).send(body).set("Authorization", "Bearer x");

const submitRefs = (flagKeys: string[], query = "") =>
  post(`/api/v1/code-refs${query}`, {
    branch: "main",
    repoName: "repo",
    refs: flagKeys.map((flagKey) => ({
      filePath: "src/app.ts",
      startingLineNumber: 1,
      lines: "...",
      flagKey,
      contentHash: "abc",
    })),
  });

const collection = (name: string) => mongoose.connection.db!.collection(name);

beforeEach(async () => {
  const seeded = [
    "projects",
    "features",
    "datasources",
    "apikeys",
    "organizations",
    "teams",
    "users",
  ];
  await clearCollections(seeded);
  await collection("organizations").insertOne({ ...org });
  const now = new Date();
  const dates = { dateCreated: now, dateUpdated: now };
  await collection("projects").insertMany(
    ["prj_a", "prj_b"].map((id) => ({
      id,
      organization: org.id,
      name: id,
      ...dates,
    })),
  );
  await collection("features").insertMany(
    [
      { id: "flag_global", project: "" },
      { id: "flag_a", project: "prj_a" },
      { id: "flag_b", project: "prj_b" },
    ].map((feature) => ({
      organization: org.id,
      valueType: "boolean",
      defaultValue: "false",
      version: 1,
      ...dates,
      ...feature,
    })),
  );
  await collection("datasources").insertOne({
    id: "ds_1",
    organization: org.id,
    name: "Warehouse",
    type: "postgres",
    params: "",
    projects: [],
    settings: { userIdTypes: [{ userIdType: "user_id", description: "" }] },
    ...dates,
  });
});

describe("the Code References role", () => {
  it("does what the CI job needs", async () => {
    await actAsKey("gbDefault_codeRefs");

    for (const version of ["v1", "v2"]) {
      const keys = await get(`/api/${version}/feature-keys`);
      expect(keys.body.sort()).toEqual(["flag_a", "flag_b", "flag_global"]);
    }

    expect((await submitRefs(["flag_global", "flag_a"])).status).toBe(200);
    const res = await submitRefs(["flag_a"], "?deleteMissing=true");
    expect(res.status).toBe(200);
    expect(res.body.featuresUpdated.sort()).toEqual(["flag_a", "flag_global"]);
  });

  it("can't read or change Feature Flags", async () => {
    await actAsKey("gbDefault_codeRefs");
    await submitRefs(["flag_a"]);

    expect((await get("/api/v2/features")).body.features).toEqual([]);
    expect((await get("/api/v1/code-refs")).body.codeRefs).toEqual([]);
    expect((await get("/api/v1/code-refs/flag_a")).status).toBe(404);
    const created = await post("/api/v1/features", {
      id: "new_flag",
      owner: "",
      valueType: "boolean",
      defaultValue: "false",
    });
    expect(created.status).toBe(403);
  });

  it("stays inside the Project it is limited to", async () => {
    await actAsKey("noaccess", [
      { project: "prj_a", ...rule("gbDefault_codeRefs") },
    ]);

    expect((await get("/api/v1/feature-keys")).body).toEqual(["flag_a"]);
    expect((await submitRefs(["flag_a"])).status).toBe(200);
    expect((await submitRefs(["flag_a", "flag_b"])).status).toBe(403);
    expect((await submitRefs(["not_a_flag"])).status).toBe(403);
  });

  it("clears missing references only for flags the key can manage", async () => {
    await actAsKey("gbDefault_codeRefs");
    await submitRefs(["flag_global", "flag_a", "flag_b", "deleted_flag"]);
    const clearAll = async () => {
      const res = await submitRefs([], "?deleteMissing=true");
      const stored = await collection("featurecoderefs")
        .find({ "refs.0": { $exists: true } })
        .toArray();
      return {
        cleared: res.body.featuresUpdated,
        kept: stored.map(({ feature }) => feature).sort(),
      };
    };
    const kept = ["deleted_flag", "flag_b", "flag_global"];

    await actAsKey("noaccess", [
      { project: "prj_a", ...rule("gbDefault_codeRefs") },
    ]);
    expect(await clearAll()).toEqual({
      cleared: ["flag_a"],
      kept,
    });

    await actAsKey("readonly");
    expect(await clearAll()).toEqual({ cleared: [], kept });
  });

  it("can't submit unknown flags when a Project is off limits", async () => {
    await actAsKey("gbDefault_codeRefs");
    expect((await submitRefs(["not_a_flag"])).status).toBe(200);

    await actAsKey("gbDefault_codeRefs", [
      { project: "prj_b", ...rule("noaccess") },
    ]);
    expect((await submitRefs(["flag_a"])).status).toBe(200);
    expect((await submitRefs(["not_a_flag"])).status).toBe(403);
  });
});

it("a key that can only create Feature Flags can submit unknown ones", async () => {
  await actAsKey("flag_creator");
  expect((await submitRefs(["not_a_flag"])).status).toBe(200);
  expect((await submitRefs(["flag_a"])).status).toBe(403);
});

it("a read-only key can't submit code references", async () => {
  await actAsKey("readonly");
  expect((await submitRefs(["flag_a"])).status).toBe(403);
});

it("the Metric Sync role can run a bulk import but not create Feature Flags", async () => {
  await actAsKey("gbDefault_metricSync");

  const factTables = [
    {
      id: "orders",
      data: {
        name: "Orders",
        datasource: "ds_1",
        userIdTypes: ["user_id"],
        sql: "SELECT user_id, timestamp FROM orders",
        columns: [
          { column: "user_id", datatype: "string" },
          { column: "timestamp", datatype: "date" },
        ],
      },
    },
  ];
  const factMetrics = [
    {
      id: "fact__orders",
      data: {
        name: "Placed an order",
        metricType: "proportion",
        numerator: { factTableId: "orders" },
      },
    },
  ];
  for (const expected of [{ factMetricsAdded: 1 }, { factMetricsUpdated: 1 }]) {
    const res = await post("/api/v1/bulk-import/facts", {
      factTables,
      factMetrics,
    });
    expect(res.body).toMatchObject(expected);
  }
  expect(
    (await get("/api/v1/fact-metrics/fact__orders")).body.factMetric.managedBy,
  ).toBe("api");

  const created = await post("/api/v1/features", {
    id: "new_flag",
    owner: "",
    valueType: "boolean",
    defaultValue: "false",
  });
  expect(created.status).toBe(403);
});

describe("the SCIM Provisioning role", () => {
  const storedOrg = async () =>
    (await findOrganizationById(org.id)) as OrganizationInterface;

  // The real middleware loads the organization on every request.
  async function scim(
    method: "get" | "post" | "patch" | "put" | "delete",
    path: string,
    body?: object,
  ) {
    await actAsKey("gbDefault_scim", undefined, await storedOrg());
    const req = request(app)[method](`/scim/v2${path}`);
    return req
      .type("application/scim+json")
      .set("Authorization", "Bearer x")
      .send(body);
  }

  const newUser = (growthbookRole: string) => ({
    displayName: "Casey",
    userName: "casey@example.com",
    growthbookRole,
  });

  it("does what the identity provider needs", async () => {
    const user = await scim("post", "/users", newUser("engineer"));
    expect(user.status).toBe(201);
    const { id } = user.body;
    expect((await scim("get", "/users")).body.totalResults).toBe(1);

    const promoted = await scim("put", `/users/${id}`, newUser("admin"));
    expect(promoted.status).toBe(200);
    expect((await storedOrg()).members).toMatchObject([{ id, role: "admin" }]);
    await scim("put", `/users/${id}`, newUser("engineer"));

    const group = await scim("post", "/groups", {
      displayName: "Growth",
      members: [{ value: id }],
    });
    expect(group.status).toBe(201);
    const groupPath = `/groups/${group.body.id}`;
    const renamed = await scim("patch", groupPath, {
      Operations: [{ op: "replace", value: { displayName: "Growth team" } }],
    });
    expect(renamed.status).toBe(204);
    expect((await scim("get", groupPath)).body).toMatchObject({
      displayName: "Growth team",
      members: [{ value: id }],
    });
    expect((await scim("delete", groupPath)).status).toBe(204);

    const deactivated = await scim("patch", `/users/${id}`, {
      Operations: [{ op: "replace", value: { active: false } }],
    });
    expect(deactivated.status).toBe(200);
    expect((await storedOrg()).members).toEqual([]);
  });

  it("can't read or change anything outside members and teams", async () => {
    await actAsKey("gbDefault_scim");

    expect((await get("/api/v2/features")).body.features).toEqual([]);
    expect((await get("/api/v1/feature-keys")).body).toEqual([]);
    expect((await get("/api/v1/projects")).body.projects).toEqual([]);
    expect((await get("/api/v1/data-sources")).body.dataSources).toEqual([]);
    const created = await post("/api/v1/features", {
      id: "new_flag",
      owner: "",
      valueType: "boolean",
      defaultValue: "false",
    });
    expect(created.status).toBe(403);
  });

  it("can't manage members or teams through the REST API", async () => {
    const id = "u_local";
    const members = [{ id, ...rule("engineer"), projectRoles: [], teams: [] }];
    await collection("organizations").updateOne(
      { id: org.id },
      { $set: { members } },
    );
    await actAsKey("gbDefault_scim", undefined, await storedOrg());

    expect((await get("/api/v1/members")).status).toBe(403);
    const promoted = await post(`/api/v1/members/${id}/role`, {
      member: { role: "admin" },
    });
    expect(promoted.status).toBe(403);
    const removed = await request(app)
      .delete(`/api/v1/members/${id}`)
      .set("Authorization", "Bearer x");
    expect(removed.status).toBe(403);
    const team = await post("/api/v1/teams", {
      name: "Team",
      description: "",
      role: "admin",
      limitAccessByEnvironment: false,
      environments: [],
    });
    expect(team.status).toBe(403);
    expect((await storedOrg()).members).toMatchObject([
      { id, role: "engineer" },
    ]);
  });

  it("can't create an API key with more access", async () => {
    const context = new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_scim" },
      role: "gbDefault_scim",
    });
    context.hasPremiumFeature = () => true;
    await expect(
      context.models.apiKeys.createOrganizationApiKey({
        description: "",
        roleId: "admin",
      }),
    ).rejects.toThrow("You do not have access to create this resource");
  });
});

it("other API key roles can't use SCIM", async () => {
  await actAsKey("gbDefault_metricSync");
  expect((await get("/scim/v2/users")).body.detail).toBe(
    "You do not have permission to use SCIM.",
  );
});

it.each([
  { slot: "role", roles: rule("gbDefault_codeRefs") },
  {
    slot: "additional role",
    roles: {
      ...rule("readonly"),
      additionalRoles: [rule("gbDefault_codeRefs")],
    },
  },
  {
    slot: "Project role",
    roles: {
      ...rule("readonly"),
      projectRoles: [{ project: "prj_a", ...rule("gbDefault_codeRefs") }],
    },
  },
])("a team can't hold an API key role as its $slot", async ({ roles }) => {
  await expect(
    adminContext().models.teams.create({
      name: "Team",
      description: "",
      createdBy: "",
      managedByIdp: false,
      ...roles,
    }),
  ).rejects.toThrow("Invalid role");
});

it("a team holding a role that no longer exists can still be renamed", async () => {
  const { teams } = adminContext().models;
  const team = await teams.create({
    name: "Team",
    description: "",
    createdBy: "",
    managedByIdp: false,
    ...rule("readonly"),
  });
  const additionalRoles = [rule("deleted_role")];
  await collection("teams").updateOne(
    { id: team.id },
    { $set: { additionalRoles } },
  );
  const stored = (await teams.getById(team.id))!;

  const renamed = await teams.update(stored, { name: "Renamed" });
  expect(renamed).toMatchObject({ name: "Renamed", additionalRoles });
  await expect(
    teams.update(renamed, { additionalRoles: [rule("other_deleted_role")] }),
  ).rejects.toThrow("Invalid role");
});

it("rotating a key again needs the current stop time of its previous secret", async () => {
  const { apiKeys } = adminContext().models;
  const {
    apiKey: { id, key: first },
  } = await apiKeys.createOrganizationApiKey({
    description: "CI",
    roleId: "readonly",
  });
  const { after } = await apiKeys.rotateSecret(id as string, 24);
  expect(after.previousKey).toBe(first);

  await expect(apiKeys.rotateSecret(id as string, 24)).rejects.toThrow(
    "its previous secret still works",
  );
  expect(await collection("apikeys").findOne({ id })).toMatchObject({
    key: after.key,
    previousKey: first,
  });

  const seen = after.previousKeyExpiresAt?.toISOString();
  const again = await apiKeys.rotateSecret(id as string, 24, seen);
  expect(again.after.previousKey).toBe(after.key);
  await expect(apiKeys.rotateSecret(id as string, 24, seen)).rejects.toThrow(
    "its previous secret still works",
  );

  await apiKeys.revokePreviousKey(id as string);
  await expect(apiKeys.rotateSecret(id as string, 24)).resolves.toBeTruthy();
});
