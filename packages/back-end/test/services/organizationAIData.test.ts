import { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import {
  countOrganizationAIData,
  dangerousClearOrganizationAIData,
} from "back-end/src/services/organizationAIData";
import { findAuditByOrganization } from "back-end/src/models/AuditModel";
import { findOrganizationById } from "back-end/src/models/OrganizationModel";
import { getCollection } from "back-end/src/util/mongo.util";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

const orgDoc = (id: string): OrganizationInterface => ({
  id,
  name: id,
  ownerEmail: "admin@example.com",
  url: "",
  dateCreated: new Date(),
  members: [
    {
      id: "admin",
      role: "admin",
      limitAccessByEnvironment: false,
      environments: [],
    },
  ],
  invites: [],
});

const createConversation = (context: ReqContextClass) =>
  context.models.aiConversations.create({
    userId: "admin",
    agentType: "product-analytics",
    title: "Chat",
    messages: [],
    isStreaming: false,
    lastStreamedAt: new Date(),
    lastAccessedAt: new Date(),
    messageCount: 0,
    preview: "",
  });

async function seedOrg(id: string) {
  await getCollection("organizations").insertOne({
    ...orgDoc(id),
    settings: { aiEnabled: true, confidenceLevel: 0.9 },
  });
  const context = new ReqContextClass({
    org: orgDoc(id),
    user: { id: "admin", email: "admin@example.com" },
    auditUser: {
      type: "dashboard",
      id: "admin",
      email: "admin@example.com",
      name: "Admin",
    },
  });
  await createConversation(context);
  await context.models.vectors.create({
    joinId: "exp_1",
    type: "experiment",
    embeddings: [0.1, 0.2],
  });
  await context.auditLog({
    event: "experiment.create",
    entity: { object: "experiment", id: "exp_1" },
    details: "",
  });
  return context;
}

async function getOrg(id: string) {
  const org = await findOrganizationById(id);
  if (!org) throw new Error(`missing org ${id}`);
  return org;
}

beforeAll(connectTestMongo);
afterAll(async () => {
  await waitForIndexes();
  await disconnectTestMongo();
});

test("turns off AI, then clears one org's conversations, embeddings and their audit copies", async () => {
  await seedOrg("org_a");
  await seedOrg("org_b");
  const seeded = {
    conversations: 1,
    embeddings: 1,
    embeddingAuditEntries: 1,
  };
  expect(await countOrganizationAIData("org_a")).toEqual(seeded);

  expect(await dangerousClearOrganizationAIData(await getOrg("org_a"))).toEqual(
    { turnedOffAI: true, deleted: seeded },
  );

  expect(await countOrganizationAIData("org_a")).toEqual({
    conversations: 0,
    embeddings: 0,
    embeddingAuditEntries: 0,
  });
  expect((await findAuditByOrganization("org_a")).map((a) => a.event)).toEqual([
    "experiment.create",
  ]);
  expect((await getOrg("org_a")).settings).toMatchObject({
    aiEnabled: false,
    confidenceLevel: 0.9,
  });

  expect(await countOrganizationAIData("org_b")).toEqual(seeded);
  expect((await getOrg("org_b")).settings?.aiEnabled).toBe(true);
});

test("requests that started before the clear can't write AI data after it", async () => {
  const cleared = await seedOrg("org_c");
  const stillOn = await seedOrg("org_d");
  await dangerousClearOrganizationAIData(await getOrg("org_c"));

  await expect(createConversation(cleared)).rejects.toThrow(
    "AI is turned off for this organization.",
  );
  await cleared.models.vectors.addOrUpdateExperimentVector("exp_2", {
    embeddings: [0.3],
  });
  await createConversation(stillOn);
  await stillOn.models.vectors.addOrUpdateExperimentVector("exp_2", {
    embeddings: [0.3],
  });

  expect(await countOrganizationAIData("org_c")).toEqual({
    conversations: 0,
    embeddings: 0,
    embeddingAuditEntries: 0,
  });
  expect(await countOrganizationAIData("org_d")).toEqual({
    conversations: 2,
    embeddings: 2,
    embeddingAuditEntries: 2,
  });
});
