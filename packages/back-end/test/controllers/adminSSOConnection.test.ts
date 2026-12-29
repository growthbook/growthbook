import { Response } from "express";
import { SSOConnectionInterface } from "shared/types/sso-connection";
import { _dangerousAdminUpsertSSOConnection } from "back-end/src/controllers/admin";
import { getAuditHistory, insertAudit } from "back-end/src/models/AuditModel";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { _dangerousCreateSSOConnection } from "back-end/src/models/SSOConnectionModel";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getCollection } from "back-end/src/util/mongo.util";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

jest.mock("back-end/src/util/secrets", () => ({
  ...jest.requireActual("back-end/src/util/secrets"),
  IS_CLOUD: true,
}));

beforeAll(connectTestMongo);
afterAll(async () => {
  await waitForIndexes();
  await disconnectTestMongo();
});

async function updateSecret(organization: string, clientSecret: string) {
  const connection: SSOConnectionInterface = {
    id: `sso_${organization}`,
    organization,
    clientId: "client",
    clientSecret: "old-secret",
    metadata: { issuer: "https://idp.example.com" },
  };
  await getCollection("organizations").insertOne({
    id: organization,
    name: organization,
    members: [],
    invites: [],
  });
  await _dangerousCreateSSOConnection(connection);

  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await _dangerousAdminUpsertSSOConnection(
    {
      superAdmin: true,
      body: { ...connection, clientSecret },
      audit: (data: Parameters<AuthRequest["audit"]>[0]) =>
        insertAudit({
          ...data,
          organization,
          user: { id: "u_1", email: "admin@example.com", name: "Admin" },
          dateCreated: new Date(),
        }),
    } as unknown as AuthRequest<SSOConnectionInterface>,
    res as unknown as Response,
  );
  expect(res.status).toHaveBeenCalledWith(200);

  const { events } = await getAuditHistory(
    organization,
    "ssoConnection",
    undefined,
    50,
  );
  expect(events).toHaveLength(1);
  return events[0].details || "";
}

it.each([
  { change: "a new secret", clientSecret: "new-secret", changed: true },
  { change: "a blank secret", clientSecret: "", changed: false },
  { change: "the same secret", clientSecret: "old-secret", changed: false },
])(
  "records whether the client secret changed, never its value: $change",
  async ({ change, clientSecret, changed }) => {
    const details = await updateSecret(
      `org_${change.replace(/ /g, "_")}`,
      clientSecret,
    );
    expect(JSON.parse(details).context).toEqual({
      clientSecretChanged: changed,
    });
    expect(details).not.toMatch(/(old|new)-secret/);
  },
);
