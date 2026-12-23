import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { ReqContextClass } from "back-end/src/services/context";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { getCollection } from "back-end/src/util/mongo.util";

let mongo: MongoMemoryServer;
const grants = () =>
  new ReqContextClass({
    org: {
      id: "org",
      name: "Org",
      ownerEmail: "admin@example.com",
      url: "",
      dateCreated: new Date(),
      members: [{ id: "u1", role: "admin" }],
    },
    user: { id: "u1", email: "u1@example.com" },
    auditUser: { id: "u1", email: "u1@example.com", name: "U1" },
  }).models.oauthGrants;
const tick = () => new Promise((r) => setTimeout(r, 5));
const consent = (consentedAt: Date) => ({
  clientId: "client",
  userId: "u1",
  permissions: null,
  consentedAt,
});

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
}, 30000);
afterAll(async () => {
  await waitForIndexes();
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  await getCollection("oauthgrants").deleteMany({});
});
afterEach(() => {
  jest.restoreAllMocks();
});

test("a revoke that lands while a consent is re-arming the grant wins", async () => {
  await grants().startGrant(consent(new Date()));
  await grants().markRevoked("client", "u1");
  await tick();
  const consentedAt = new Date();
  const stale = await grants().getGrant("client", "u1");

  // Another sign-in re-arms the grant, then an admin revokes it again.
  await grants().startGrant(consent(new Date()));
  await tick();
  await grants().markRevoked("client", "u1");

  const model = grants();
  jest.spyOn(model, "getGrant").mockResolvedValueOnce(stale);
  expect(await model.startGrant(consent(consentedAt))).toBeNull();
  expect((await grants().getGrant("client", "u1"))?.revoked).toBe(true);
});
