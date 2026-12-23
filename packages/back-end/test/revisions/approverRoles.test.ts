import mongoose from "mongoose";
import type { Context } from "back-end/src/models/BaseModel";
import { getRevisionApproverRoles } from "back-end/src/revisions/approverRoles";
import { setupApp } from "../api/api.setup";

const admin = {
  id: "u_admin",
  role: "admin",
  limitAccessByEnvironment: false,
  environments: [],
  teams: ["team_a"],
  projectRoles: [],
  dateCreated: new Date(),
  lastLoginDate: new Date(),
};
const engineer = { ...admin, id: "u_eng", role: "engineer", teams: [] };

const context = {
  org: { id: "org_approvers", members: [admin, engineer] },
  teams: [
    { id: "team_a", name: "A", role: "admin", members: ["u_admin"] },
    { id: "team_b", name: "B", role: "engineer", members: ["u_eng"] },
  ],
} as unknown as Context;

const review = (userId: string) => ({
  userId,
  user: { type: "dashboard" as const, id: userId, email: "", name: "" },
});

describe("getRevisionApproverRoles", () => {
  setupApp();
  const insertKey = (fields: Record<string, unknown>) =>
    mongoose.connection.collection("apikeys").insertOne({
      organization: "org_approvers",
      key: `secret_${fields.id}`,
      secret: true,
      description: "",
      environments: [],
      dateCreated: new Date(),
      dateUpdated: new Date(),
      ...fields,
    });

  it("returns roles only for requested ids that reviewed the revision", async () => {
    const result = await getRevisionApproverRoles(
      context,
      [review("u_admin")],
      ["u_admin", "u_eng"],
    );
    expect(Object.keys(result.roles)).toEqual(["u_admin"]);
  });

  it("returns only role fields for a member", async () => {
    const result = await getRevisionApproverRoles(
      context,
      [review("u_admin")],
      ["u_admin"],
    );
    expect(result.roles.u_admin).toEqual({
      role: "admin",
      limitAccessByEnvironment: false,
      environments: [],
      teams: ["team_a"],
      additionalRoles: undefined,
      projectRoles: [],
    });
  });

  it("returns the reviewers' teams without their member lists", async () => {
    const result = await getRevisionApproverRoles(
      context,
      [review("u_admin")],
      ["u_admin"],
    );
    expect(result.teams).toEqual([{ id: "team_a", name: "A", role: "admin" }]);
  });

  it("returns a key's own role, and null for a disabled key", async () => {
    await insertKey({ id: "key_live", role: "engineer" });
    await insertKey({ id: "key_off", role: "admin", disabled: true });
    const result = await getRevisionApproverRoles(
      context,
      [review("key_live"), review("key_off")],
      ["key_live", "key_off"],
    );
    expect(result.roles.key_live?.role).toBe("engineer");
    expect(result.roles.key_off).toBeNull();
  });

  it("returns nothing when no requested id reviewed", async () => {
    await insertKey({ id: "key_live", role: "engineer" });
    const result = await getRevisionApproverRoles(
      context,
      [review("key_live")],
      ["u_admin"],
    );
    expect(result).toEqual({ roles: {}, teams: [] });
  });
});
