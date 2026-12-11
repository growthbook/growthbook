import request from "supertest";
import mongoose from "mongoose";
import { getAuthConnection } from "back-end/src/services/auth";

// One middleware instance for the whole process. app.ts captures it at load,
// and each request signs in as the member the test names.
jest.mock("back-end/src/services/auth", () => {
  const actual = jest.requireActual<
    typeof import("back-end/src/services/auth")
  >("back-end/src/services/auth");
  const middleware = jest.fn((req, _res, next) => next());
  return {
    ...actual,
    getAuthConnection: () => ({ middleware }),
  };
});
import { setupApp } from "../api/api.setup";

const ORG_ID = "org_put_revision_comment";
const FEATURE_ID = "described-flag";

const ADMIN = { id: "u_admin", email: "admin@example.com" };
const COMMENTER = { id: "u_commenter", email: "commenter@example.com" };
const DRAFTER = { id: "u_drafter", email: "drafter@example.com" };

/**
 * `PUT /feature/:id/:version/comment` edits the draft's own description, so it
 * takes draft authority rather than the comment permission.
 */
describe("PUT /feature/:id/:version/comment", () => {
  const { app, isReady } = setupApp();

  const revisions = () => mongoose.connection.collection("featurerevisions");

  const revisionDoc = (overrides: Record<string, unknown>) => ({
    organization: ORG_ID,
    featureId: FEATURE_ID,
    baseVersion: 1,
    createdBy: {
      type: "dashboard",
      id: ADMIN.id,
      email: ADMIN.email,
      name: ADMIN.id,
    },
    comment: "",
    rules: {},
    defaultValue: "false",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    ...overrides,
  });

  // The admin's draft, so neither member under test is its author.
  beforeEach(async () => {
    await isReady;

    await mongoose.model("User").create(
      [ADMIN, COMMENTER, DRAFTER].map((member) => ({
        id: member.id,
        email: member.email,
        name: member.id,
        verified: true,
        dateCreated: new Date(),
      })),
    );

    await mongoose.model("Organization").create({
      id: ORG_ID,
      name: "Put Revision Comment",
      ownerEmail: ADMIN.email,
      url: "",
      dateCreated: new Date(),
      invites: [],
      customRoles: [
        {
          id: "commenter",
          description: "",
          policies: ["ReadData", "Comments"],
        },
        {
          id: "drafter",
          description: "",
          policies: ["ReadData", "FlagsEditDrafts"],
        },
      ],
      settings: {
        environments: [{ id: "production", description: "" }],
      },
      members: [
        { id: ADMIN.id, role: "admin" },
        { id: COMMENTER.id, role: "commenter" },
        { id: DRAFTER.id, role: "drafter" },
      ].map((member) => ({
        ...member,
        limitAccessByEnvironment: false,
        environments: [],
      })),
    });

    await mongoose.connection.collection("features").insertOne({
      id: FEATURE_ID,
      organization: ORG_ID,
      valueType: "boolean",
      defaultValue: "false",
      version: 1,
      project: "",
      environmentSettings: { production: { enabled: false, rules: [] } },
      rules: [],
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    await revisions().insertMany([
      revisionDoc({ version: 1, status: "published" }),
      revisionDoc({
        version: 2,
        status: "draft",
        comment: "Admin's description",
        contributors: [ADMIN.id],
      }),
    ]);
  });

  async function putAs(member: { email: string }, comment: string) {
    jest
      .mocked(getAuthConnection().middleware)
      .mockImplementation((req, _res, next) => {
        req.user = { email: member.email, email_verified: true, name: "M" };
        next();
      });
    return request(app)
      .put(`/feature/${FEATURE_ID}/2/comment`)
      .set("x-organization", ORG_ID)
      .send({ comment });
  }

  const draft = () => revisions().findOne({ organization: ORG_ID, version: 2 });

  it("needs draft authority, not just the comment permission", async () => {
    const res = await putAs(COMMENTER, "Commenter's description");

    expect(res.status).toBe(403);
    const after = await draft();
    expect(after?.comment).toBe("Admin's description");
    expect(after?.contributors).toEqual([ADMIN.id]);
  });

  it("lets a member with draft authority edit it, as a contributor", async () => {
    const res = await putAs(DRAFTER, "Drafter's description");

    expect(res.status).toBe(200);
    const after = await draft();
    expect(after?.comment).toBe("Drafter's description");
    expect(after?.contributors).toEqual([ADMIN.id, DRAFTER.id]);
  });
});
