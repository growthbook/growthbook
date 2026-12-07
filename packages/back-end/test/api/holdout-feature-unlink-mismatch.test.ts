import { createServer, Server } from "http";
import { once } from "events";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import request from "supertest";
import type { OrganizationInterface } from "shared/types/organization";
import type { SDKCapability } from "shared/sdk-versioning";
import { getHoldoutFeatureDefId } from "back-end/src/util/features";
import app from "back-end/src/app";
import mongoInit from "back-end/src/init/mongo";
import { queueInit } from "back-end/src/init/queue";
import { getAgendaInstance } from "back-end/src/services/queueing";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import {
  createOrganization,
  findOrganizationById,
} from "back-end/src/models/OrganizationModel";
import { ReqContextClass } from "back-end/src/services/context";
import { getFeatureDefinitions } from "back-end/src/services/features";
import { JWT_SECRET } from "back-end/src/util/secrets";
import { disconnectTestMongo, testMongoUri } from "back-end/test/test-helpers";

jest.setTimeout(30000);

const FEATURE_ID = "flag_holdout_gate";
const HOLDOUT_A = "hld_real";
const HOLDOUT_B = "hld_other";
const EXPERIMENT_ID = "exp_in_holdout";
const TRACKING_KEY = "exp_in_holdout_key";

type MemberRole = "engineer" | "experimenter";

type SignedInMember = {
  org: OrganizationInterface;
  token: string;
  context: ReqContextClass;
};

function signSession(user: {
  id: string;
  email: string;
  name: string;
}): string {
  // Same claims LocalAuthConnection.generateJWT writes. The secret stays in
  // JWT_SECRET; this value is only handed to the request.
  return jwt.sign(
    {
      scope: "profile openid email",
      email: user.email,
      given_name: user.name,
      email_verified: true,
    },
    JWT_SECRET,
    {
      algorithm: "HS256",
      audience: "https://api.growthbook.io",
      issuer: "https://api.growthbook.io",
      subject: user.id,
      expiresIn: 1800,
    },
  );
}

async function signIn(role: MemberRole): Promise<SignedInMember> {
  const email = `${role}-holdout-unlink@example.com`;
  const name = role;
  const userId = `u_${role}_holdout_unlink`;
  await mongoose.connection.collection("users").insertOne({
    id: userId,
    email,
    name,
    passwordHash: "",
    verified: true,
    superAdmin: false,
    dateCreated: new Date(),
  });
  const created = await createOrganization({
    email,
    userId,
    name: `${role} holdout unlink`,
  });
  await mongoose.connection
    .collection("organizations")
    .updateOne(
      { id: created.id, "members.id": userId },
      { $set: { "members.$.role": role, enterprise: true } },
    );
  const org = await findOrganizationById(created.id);
  if (!org) throw new Error("organization missing after create");
  const context = new ReqContextClass({
    org,
    teams: [],
    user: { id: userId, email, name },
    auditUser: { type: "dashboard", id: userId, email, name },
  });
  return { org, token: signSession({ id: userId, email, name }), context };
}

async function insertRunningExperiment(
  organization: string,
  id: string,
  extra: Record<string, unknown>,
): Promise<void> {
  const now = new Date();
  await mongoose.connection.collection("experiments").insertOne({
    id,
    organization,
    project: "",
    trackingKey: id === EXPERIMENT_ID ? TRACKING_KEY : `${id}_key`,
    name: id,
    type: extra.type ?? "standard",
    status: "running",
    archived: false,
    hashAttribute: "id",
    hashVersion: 2,
    variations: [
      { id: "v0", key: "0", name: "Control" },
      { id: "v1", key: "1", name: "Variation" },
    ],
    phases: [
      {
        dateStarted: now,
        name: "main",
        coverage: 1,
        variationWeights: [0.5, 0.5],
        seed: `${id}-seed`,
      },
    ],
    linkedFeatures: extra.linkedFeatures ?? [],
    dateCreated: now,
    dateUpdated: now,
    ...extra,
  });
}

async function seedHoldoutFeature(orgId: string): Promise<void> {
  const now = new Date();
  await insertRunningExperiment(orgId, `exp_${HOLDOUT_A}`, {
    type: "holdout",
    name: "Holdout A experiment",
    linkedFeatures: [],
  });
  await insertRunningExperiment(orgId, `exp_${HOLDOUT_B}`, {
    type: "holdout",
    name: "Holdout B experiment",
    linkedFeatures: [],
  });
  await insertRunningExperiment(orgId, EXPERIMENT_ID, {
    name: "Checkout experiment",
    holdoutId: HOLDOUT_A,
    linkedFeatures: [FEATURE_ID],
  });
  await mongoose.connection.collection("holdouts").insertMany([
    {
      id: HOLDOUT_A,
      organization: orgId,
      name: "Holdout A",
      projects: [],
      experimentId: `exp_${HOLDOUT_A}`,
      linkedExperiments: {
        [EXPERIMENT_ID]: { id: EXPERIMENT_ID, dateAdded: now },
      },
      linkedFeatures: {
        [FEATURE_ID]: { id: FEATURE_ID, dateAdded: now },
      },
      environmentSettings: { production: { enabled: true } },
      dateCreated: now,
      dateUpdated: now,
    },
    {
      id: HOLDOUT_B,
      organization: orgId,
      name: "Holdout B",
      projects: [],
      experimentId: `exp_${HOLDOUT_B}`,
      linkedExperiments: {},
      linkedFeatures: {},
      environmentSettings: { production: { enabled: true } },
      dateCreated: now,
      dateUpdated: now,
    },
  ]);
  await mongoose.connection.collection("features").insertOne({
    id: FEATURE_ID,
    organization: orgId,
    owner: "",
    description: "",
    project: "",
    valueType: "boolean",
    defaultValue: "false",
    version: 1,
    archived: false,
    tags: [],
    holdout: { id: HOLDOUT_A, value: "false" },
    rules: [
      {
        id: "fr_checkout",
        type: "experiment-ref",
        enabled: true,
        allEnvironments: true,
        experimentId: EXPERIMENT_ID,
        variations: [
          { variationId: "v0", value: "false" },
          { variationId: "v1", value: "true" },
        ],
      },
    ],
    environmentSettings: { production: { enabled: true } },
    prerequisites: [],
    dateCreated: now,
    dateUpdated: now,
  });
  await mongoose.connection.collection("featurerevisions").insertOne({
    id: `frev_${FEATURE_ID}_1`,
    organization: orgId,
    featureId: FEATURE_ID,
    version: 1,
    baseVersion: 0,
    status: "published",
    createdBy: {
      type: "dashboard",
      id: "seed",
      email: "seed@example.com",
      name: "seed",
    },
    comment: "",
    defaultValue: "false",
    holdout: { id: HOLDOUT_A, value: "false" },
    rules: [
      {
        id: "fr_checkout",
        type: "experiment-ref",
        enabled: true,
        allEnvironments: true,
        experimentId: EXPERIMENT_ID,
        variations: [
          { variationId: "v0", value: "false" },
          { variationId: "v1", value: "true" },
        ],
      },
    ],
    dateCreated: now,
    dateUpdated: now,
    datePublished: now,
  });
}

function authed(server: Server, member: SignedInMember) {
  return (method: "delete" | "post" | "put", path: string) => {
    const req = request(server)[method](path);
    return req
      .set("Authorization", `Bearer ${member.token}`)
      .set("x-organization", member.org.id);
  };
}

async function liveFeatureHoldout(): Promise<string | undefined> {
  const doc = await mongoose.connection
    .collection("features")
    .findOne({ id: FEATURE_ID });
  return (doc?.holdout as { id?: string } | undefined)?.id;
}

async function sdkRules(member: SignedInMember) {
  const payload = await getFeatureDefinitions({
    context: member.context,
    environment: "production",
    projects: [],
    capabilities: ["prerequisites"] as SDKCapability[],
  });
  return payload.features[FEATURE_ID]?.rules ?? [];
}

describe("holdout feature unlink must name the feature's holdout", () => {
  let server: Server;

  beforeAll(async () => {
    // Holdouts are an enterprise feature. The plan check reads this env at
    // call time; cloud login rules use the value captured when the server
    // started, which stays off.
    process.env.IS_CLOUD = "true";
    process.env.MONGO_URL = testMongoUri();
    await mongoInit();
    await queueInit();
    new ReqContextClass({
      org: {
        id: "org_dummy_for_setup",
        name: "Dummy",
        ownerEmail: "test@example.com",
        url: "",
        dateCreated: new Date(),
        members: [],
      },
      auditUser: { id: "dummy", email: "test@example.com", name: "Test" },
      teams: [],
      user: {
        id: "dummy",
        email: "test@example.com",
        name: "Test",
        superAdmin: true,
      },
    });
    await waitForIndexes();
    server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }, 60000);

  afterAll(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await getAgendaInstance().stop();
    await disconnectTestMongo();
  });

  afterEach(async () => {
    const collections = mongoose.connection.collections;
    for (const key in collections) {
      await collections[key].deleteMany({});
    }
  });

  it.each(["engineer", "experimenter"] as const)(
    "DELETE /holdout/:other/feature/:id does not drop the live holdout (%s)",
    async (role) => {
      const member = await signIn(role);
      await seedHoldoutFeature(member.org.id);

      // The caller can publish the flag and can read the other holdout.
      // Only the experimenter can edit a holdout. Neither may strip this
      // flag while the experiment rule still belongs to holdout A.
      expect(
        member.context.permissions.canPublishFeature({ project: "" }, [
          "production",
        ]),
      ).toBe(true);
      expect(member.context.permissions.canReadMultiProjectResource([])).toBe(
        true,
      );
      expect(
        member.context.permissions.canUpdateHoldout(
          { projects: [] },
          { projects: [] },
        ),
      ).toBe(role === "experimenter");

      const matched = await authed(server, member)(
        "delete",
        `/holdout/${HOLDOUT_A}/feature/${FEATURE_ID}`,
      );
      expect(matched.status).toBe(400);
      expect(matched.body.message).toMatch(/holdout/i);
      expect(await liveFeatureHoldout()).toBe(HOLDOUT_A);

      const mismatched = await authed(server, member)(
        "delete",
        `/holdout/${HOLDOUT_B}/feature/${FEATURE_ID}`,
      );
      // Stored state, not only the status: a check against holdout B that
      // still unsets the feature fails this assertion.
      const rules = await sdkRules(member);
      const holdoutRuleId = getHoldoutFeatureDefId(HOLDOUT_A);
      const experiment = await mongoose.connection
        .collection("experiments")
        .findOne({ id: EXPERIMENT_ID });
      const holdoutA = await mongoose.connection
        .collection("holdouts")
        .findOne({ id: HOLDOUT_A });
      expect({
        status: mismatched.status,
        message: mismatched.body.message as string,
        holdout: await liveFeatureHoldout(),
        experimentHoldout: experiment?.holdoutId,
        holdoutStillListsFeature: !!holdoutA?.linkedFeatures?.[FEATURE_ID],
        payloadKeepsHoldoutRule: rules.some((rule) =>
          rule.parentConditions?.some(
            (condition) => condition.id === holdoutRuleId,
          ),
        ),
        payloadKeepsExperimentRule: rules.some(
          (rule) => rule.key === TRACKING_KEY,
        ),
      }).toEqual({
        status: 400,
        message: expect.stringMatching(/holdout/i),
        holdout: HOLDOUT_A,
        experimentHoldout: HOLDOUT_A,
        holdoutStillListsFeature: true,
        payloadKeepsHoldoutRule: true,
        payloadKeepsExperimentRule: true,
      });
    },
  );

  it("publishing a draft that clears the holdout leaves the live holdout in place", async () => {
    const member = await signIn("engineer");
    await seedHoldoutFeature(member.org.id);

    const draft = await authed(server, member)(
      "put",
      `/api/v2/features/${FEATURE_ID}/revisions/new/holdout`,
    ).send({ holdout: null });
    expect([draft.status, draft.body?.message ?? null]).toEqual([200, null]);
    const version = draft.body.revision.version as number;

    const published = await authed(server, member)(
      "post",
      `/api/v2/features/${FEATURE_ID}/revisions/${version}/publish`,
    ).send({});
    expect(published.status).toBeGreaterThanOrEqual(400);
    expect(published.body?.message as string).toMatch(/holdout/i);
    expect(await liveFeatureHoldout()).toBe(HOLDOUT_A);

    const rules = await sdkRules(member);
    expect(rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          parentConditions: [
            expect.objectContaining({
              id: getHoldoutFeatureDefId(HOLDOUT_A),
            }),
          ],
        }),
        expect.objectContaining({ key: TRACKING_KEY }),
      ]),
    );
  });

  it("a running linked experiment cannot be taken out of its holdout", async () => {
    const member = await signIn("experimenter");
    await seedHoldoutFeature(member.org.id);

    const res = await authed(server, member)(
      "post",
      `/experiment/${EXPERIMENT_ID}`,
    ).send({ holdoutId: "" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const experiment = await mongoose.connection
      .collection("experiments")
      .findOne({ id: EXPERIMENT_ID });
    expect(experiment?.holdoutId).toBe(HOLDOUT_A);
    expect(await liveFeatureHoldout()).toBe(HOLDOUT_A);
  });
});
