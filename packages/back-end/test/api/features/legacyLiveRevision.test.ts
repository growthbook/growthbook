import mongoose from "mongoose";
import type { Response } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { getFeatureById } from "back-end/src/controllers/features";
import { setupApp } from "../api.setup";

// A flag older than revisions keeps its live version in an embedded `revision`
// and has no stored revision for it. The flag page needs one to open.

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

setupApp();

describe("flag page for a flag older than revisions", () => {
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

  it("stores the live revision at the flag's live version", async () => {
    const page = await openPage();

    expect(page.feature.version).toBe(5);
    expect(page.revisions.map((r) => r.version)).toEqual([5]);
    expect(page.revisions[0].defaultValue).toBe("true");
    expect(await storedVersions()).toEqual([5]);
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
});
