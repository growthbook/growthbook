import mongoose from "mongoose";
import type { Response } from "express";
import type { FeaturePrerequisite } from "shared/types/feature";
import type { OrganizationInterface } from "shared/types/organization";
import { putPrerequisites } from "back-end/src/controllers/features";
import { setupApp } from "../api/api.setup";

const ORG_ID = "org_put_prerequisites";
const FEATURE_ID = "gated-flag";

const org = {
  id: ORG_ID,
  name: "Put Prerequisites",
  ownerEmail: "t@t.co",
  url: "",
  dateCreated: new Date(),
  members: [
    {
      id: "u_admin",
      role: "admin",
      limitAccessByEnvironment: false,
      environments: [],
    },
  ],
  settings: { environments: [{ id: "production", description: "" }] },
} as unknown as OrganizationInterface;

const user = { type: "dashboard", id: "u_admin", email: "a@t.co", name: "A" };
const on = (id: string): FeaturePrerequisite => ({
  id,
  condition: '{"value": true}',
});

describe("putPrerequisites", () => {
  setupApp();

  const save = async (body: {
    prerequisites: FeaturePrerequisite[];
    baseline?: FeaturePrerequisite[];
  }) => {
    const captured: { status?: number; body?: unknown } = {};
    const res = {
      locals: { eventAudit: user },
      status(code: number) {
        captured.status = code;
        return this;
      },
      json(payload: unknown) {
        captured.body = payload;
        return this;
      },
    } as unknown as Response;
    await putPrerequisites(
      {
        params: { id: FEATURE_ID },
        body: { ...body, targetDraftVersion: 2 },
        organization: org,
        userId: user.id,
        email: user.email,
        name: user.name,
        query: {},
        headers: {},
        audit: jest.fn(),
      } as unknown as Parameters<typeof putPrerequisites>[0],
      res,
    );
    return captured;
  };

  const seed = async (draftPrerequisites: FeaturePrerequisite[]) => {
    for (const c of ["features", "featurerevisions"]) {
      await mongoose.connection
        .collection(c)
        .deleteMany({ organization: ORG_ID });
    }
    const flag = {
      organization: ORG_ID,
      valueType: "boolean",
      defaultValue: "true",
      version: 1,
      project: "",
      environmentSettings: { production: { enabled: true, rules: [] } },
      rules: [],
      dateCreated: new Date(),
      dateUpdated: new Date(),
    };
    await mongoose.connection.collection("features").insertMany([
      { ...flag, id: FEATURE_ID },
      { ...flag, id: "a" },
      { ...flag, id: "b" },
      { ...flag, id: "retired", archived: true },
    ]);
    await mongoose.connection.collection("featurerevisions").insertMany(
      [
        { version: 1, status: "published", prerequisites: [] },
        { version: 2, status: "draft", prerequisites: draftPrerequisites },
      ].map((revision) => ({
        ...revision,
        organization: ORG_ID,
        featureId: FEATURE_ID,
        baseVersion: 1,
        createdBy: user,
        comment: "",
        rules: [],
        defaultValue: "true",
        dateCreated: new Date(),
        dateUpdated: new Date(),
      })),
    );
  };

  const stored = async () =>
    (
      await mongoose.connection
        .collection("featurerevisions")
        .findOne({ organization: ORG_ID, featureId: FEATURE_ID, version: 2 })
    )?.prerequisites;

  it("adds and removes in one save, keeping an archived parent left alone", async () => {
    const baseline = [on("retired"), on("a")];
    await seed(baseline);
    const prerequisites = [on("retired"), on("b")];
    const { status } = await save({ prerequisites, baseline });
    expect(status).toBe(200);
    expect(await stored()).toEqual(prerequisites);
  });

  it("refuses to add an archived parent", async () => {
    await seed([]);
    await expect(
      save({ prerequisites: [on("retired")], baseline: [] }),
    ).rejects.toThrow(/archived/);
    expect(await stored()).toEqual([]);
  });

  it("removes a stored entry the schema no longer accepts, or saves around it", async () => {
    const malformed = { id: "a" } as FeaturePrerequisite;
    await seed([malformed]);
    const added = [malformed, on("b")];
    expect(
      (await save({ prerequisites: added, baseline: [malformed] })).status,
    ).toBe(200);
    expect(await stored()).toEqual(added);
    expect(
      (await save({ prerequisites: [on("b")], baseline: added })).status,
    ).toBe(200);
    expect(await stored()).toEqual([on("b")]);
  });

  it("refuses to add a malformed entry", async () => {
    await seed([]);
    await expect(
      save({
        prerequisites: [{ id: "a" } as FeaturePrerequisite],
        baseline: [],
      }),
    ).rejects.toThrow(/^\[condition\] /);
  });

  it("rejects a body without its baseline, rather than calling it a conflict", async () => {
    await seed([]);
    await expect(save({ prerequisites: [on("a")] })).rejects.toThrow(
      /^\[baseline\] /,
    );
  });

  it("409s with the draft's list, writing nothing, when it isn't the baseline", async () => {
    await seed([on("a")]);
    const { status, body } = await save({
      prerequisites: [on("b")],
      baseline: [],
    });
    expect(status).toBe(409);
    expect(body).toMatchObject({
      conflict: { current: { prerequisites: [on("a")] } },
    });
    expect(await stored()).toEqual([on("a")]);
  });
});
