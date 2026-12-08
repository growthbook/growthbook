import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { getDraftDates } from "back-end/src/services/featureStaleGraph";
import { setupApp } from "../api/api.setup";

const ORG_ID = "org_stale_draft_dates";

const org = {
  id: ORG_ID,
  name: "Stale Draft Dates",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [],
  settings: { environments: [{ id: "production", description: "" }] },
} as unknown as OrganizationInterface;

const day = (d: number) => new Date(2026, 0, d);

describe("getDraftDates", () => {
  setupApp();
  let context: ReqContextClass;

  const storeRevision = (
    featureId: string,
    version: number,
    status: string,
    dateUpdated: Date,
  ) =>
    mongoose.connection.collection("featurerevisions").insertOne({
      organization: ORG_ID,
      featureId,
      version,
      baseVersion: 1,
      status,
      dateCreated: dateUpdated,
      dateUpdated,
      comment: "",
      createdBy: null,
    });

  beforeEach(async () => {
    context = new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_test" },
      role: "admin",
      req: { query: {}, headers: {} } as unknown as Request,
    });
    await mongoose.connection
      .collection("featurerevisions")
      .deleteMany({ organization: ORG_ID });
  });

  it("loads active drafts for flags not yet loaded and keeps each flag's latest", async () => {
    await storeRevision("dependent", 2, "draft", day(4));
    await storeRevision("dependent", 3, "draft", day(6));
    await storeRevision("dependent", 4, "published", day(9));

    const dates = await getDraftDates(
      context,
      ["requested", "dependent"],
      [{ featureId: "requested", dateUpdated: day(2) }],
      ["requested"],
    );

    expect(dates).toEqual(
      new Map([
        ["requested", day(2)],
        ["dependent", day(6)],
      ]),
    );
  });
});
