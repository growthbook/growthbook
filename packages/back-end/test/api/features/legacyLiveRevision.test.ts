import request from "supertest";
import mongoose from "mongoose";
import type { Request, Response } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { getFeature } from "back-end/src/models/FeatureModel";
import { getFeatureById } from "back-end/src/controllers/features";
import { setupApp } from "../api.setup";

// A flag older than revisions has no stored revision for its live version

const ORG_ID = "org_legacy_live_revision";
const FLAG = "legacy-flag";
const org = {
  id: ORG_ID,
  name: "Legacy Live Revision",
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
  settings: {
    environments: [
      { id: "production", description: "" },
      { id: "dev", description: "" },
    ],
  },
} as unknown as OrganizationInterface;

const { app, setReqContext } = setupApp();

describe("a flag older than revisions", () => {
  const created = new Date("2022-10-10T02:49:25.353Z");
  const rule = {
    type: "force",
    description: "",
    id: "fr_1",
    value: "true",
    enabled: true,
    condition: '{"id": {"$in": ["a"]}}',
  };

  const openPage = async () => {
    let body: {
      feature: { version: number };
      revisions: { version: number; defaultValue: string }[];
    } | null = null;
    const res = {
      locals: {},
      status() {
        return this;
      },
      json(payload: typeof body) {
        body = payload;
        return this;
      },
    } as unknown as Response;
    await getFeatureById(
      {
        params: { id: FLAG },
        query: {},
        headers: {},
        organization: org,
        userId: "u_admin",
        email: "a@t.co",
        name: "A",
        audit: jest.fn(),
        log: { warn: jest.fn() },
      } as unknown as Parameters<typeof getFeatureById>[0],
      res,
    );
    if (!body) throw new Error("no response");
    return body as NonNullable<typeof body>;
  };

  const storedVersions = async () =>
    (
      await mongoose.connection
        .collection("featurerevisions")
        .find({ organization: ORG_ID, featureId: FLAG })
        .toArray()
    )
      .map((r) => r.version)
      .sort();

  const storedFlag = () =>
    mongoose.connection
      .collection("features")
      .findOne({ organization: ORG_ID, id: FLAG });

  beforeEach(async () => {
    await mongoose.connection.collection("features").insertOne({
      id: FLAG,
      organization: ORG_ID,
      owner: "",
      description: "",
      project: "",
      tags: [],
      valueType: "boolean",
      defaultValue: "true",
      archived: false,
      environments: [],
      rules: [],
      environmentSettings: {
        production: { enabled: true, rules: [rule] },
        dev: { enabled: false, rules: [] },
      },
      revision: { version: 5, comment: "", date: created },
      draft: { active: false },
      dateCreated: created,
      dateUpdated: created,
    });
  });

  it("stores the live revision at the flag's live version, leaving the flag as it was", async () => {
    const before = await storedFlag();
    const page = await openPage();

    expect(page.feature.version).toBe(5);
    expect(page.revisions.map((r) => r.version)).toEqual([5]);
    expect(page.revisions[0].defaultValue).toBe("true");
    expect(await storedVersions()).toEqual([5]);
    expect(await storedFlag()).toEqual(before);
  });

  it("stores it beside an earlier revision 1 that was backfilled", async () => {
    await mongoose.connection.collection("featurerevisions").insertOne({
      organization: ORG_ID,
      featureId: FLAG,
      version: 1,
      baseVersion: 0,
      status: "published",
      comment: "",
      defaultValue: "true",
      rules: { production: [rule], dev: [] },
      dateCreated: created,
      dateUpdated: new Date("2025-02-12T11:19:24.441Z"),
      log: [],
    });

    const page = await openPage();

    expect(page.revisions.map((r) => r.version)).toEqual([5]);
    expect(await storedVersions()).toEqual([1, 5]);
    // Opening it again finds the stored revision rather than adding another
    expect((await openPage()).revisions.map((r) => r.version)).toEqual([5]);
    expect(await storedVersions()).toEqual([1, 5]);
  });

  const apiContext = () =>
    new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_admin" },
      role: "admin",
      req: { query: {}, headers: {}, body: {} } as unknown as Request,
    });

  it("stores one live revision when two reads find it missing at once", async () => {
    const context = apiContext();
    const read = await Promise.all([
      getFeature(context, FLAG),
      getFeature(context, FLAG),
    ]);

    expect(read.map((f) => f?.version)).toEqual([5, 5]);
    expect(await storedVersions()).toEqual([5]);
  });

  it("takes a write before its page was ever opened", async () => {
    setReqContext(apiContext());

    const res = await request(app)
      .post(`/api/v1/features/${FLAG}/toggle`)
      .send({ environments: { production: false } })
      .set("Authorization", "Bearer foo");

    expect(res.status).toBe(200);
    expect(await storedVersions()).toEqual([5, 6]);
    expect((await storedFlag())?.version).toBe(6);
  });
});
