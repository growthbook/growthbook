// SCIM member writes must not undo each other. Each SCIM request loads the org
// once at its start (the API-key middleware), so these tests load a separate
// copy per request and then let the saves land in a fixed order.
import { Response } from "express";
import mongoose from "mongoose";
import { Member, OrganizationInterface } from "shared/types/organization";
import { findOrganizationById } from "back-end/src/models/OrganizationModel";
import { putUser } from "back-end/src/scim/users/putUser";
import {
  ScimError,
  ScimUser,
  ScimUserPutRequest,
} from "back-end/types/scim";
import { connectTestMongo, disconnectTestMongo } from "../test-helpers";

const ORG_ID = "org_scim_member_writes";
const TEAM_ID = "team_1";

function makeMember(id: string, teams: string[]): Member {
  return {
    id,
    role: "engineer",
    dateCreated: new Date(),
    limitAccessByEnvironment: false,
    environments: [],
    managedByIdp: true,
    teams,
  };
}

async function seedOrg(members: Member[]) {
  const users = mongoose.connection.collection("users");
  await users.deleteMany({});
  await users.insertMany(
    members.map((m) => ({
      id: m.id,
      email: `${m.id}@example.com`,
      name: m.id,
      verified: true,
    })),
  );
  const organizations = mongoose.connection.collection("organizations");
  await organizations.deleteMany({});
  await organizations.insertOne({
    id: ORG_ID,
    url: "acme",
    name: "Acme",
    ownerEmail: "owner@example.com",
    dateCreated: new Date(),
    members,
    invites: [],
  });
}

async function loadOrg(): Promise<OrganizationInterface> {
  const org = await findOrganizationById(ORG_ID);
  if (!org) throw new Error("organization missing");
  return org;
}

async function storedRole(id: string): Promise<string | undefined> {
  return (await loadOrg()).members.find((m) => m.id === id)?.role;
}

async function scimPutRole(org: OrganizationInterface, userId: string) {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const req = {
    params: { id: userId },
    body: {
      userName: `${userId}@example.com`,
      growthbookRole: "experimenter",
      active: true,
    },
    organization: org,
  } as unknown as ScimUserPutRequest;
  await putUser(req, { status, json } as unknown as Response<
    ScimUser | ScimError
  >);
  return { status: status.mock.calls[0][0], body: json.mock.calls[0][0] };
}

beforeAll(connectTestMongo);
afterAll(disconnectTestMongo);

describe("SCIM member writes", () => {
  it("concurrent SCIM role PUTs for different users must not undo each other", async () => {
    await seedOrg([makeMember("u_1", [TEAM_ID]), makeMember("u_2", [TEAM_ID])]);

    // Both requests have loaded the org before either saves.
    const orgForPut1 = await loadOrg();
    const orgForPut2 = await loadOrg();

    // User 1's save lands first, then user 2's.
    const put1 = await scimPutRole(orgForPut1, "u_1");
    const put2 = await scimPutRole(orgForPut2, "u_2");

    expect(put1.status).toBe(200);
    expect(put1.body.growthbookRole).toBe("experimenter");
    expect(put2.status).toBe(200);
    expect(put2.body.growthbookRole).toBe("experimenter");

    expect(await storedRole("u_2")).toBe("experimenter");
    expect(await storedRole("u_1")).toBe("experimenter");
  });
});
