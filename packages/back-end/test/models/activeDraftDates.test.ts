import mongoose from "mongoose";
import { getActiveDraftDates } from "back-end/src/models/FeatureRevisionModel";
import { setupApp } from "../api/api.setup";

const ORG_ID = "org_active_draft_dates";
const day = (d: number) => new Date(2026, 0, d);

describe("getActiveDraftDates", () => {
  setupApp();

  const storeRevision = (
    featureId: string,
    version: number,
    status: string,
    dateUpdated: Date,
    organization = ORG_ID,
  ) =>
    mongoose.connection.collection("featurerevisions").insertOne({
      organization,
      featureId,
      version,
      baseVersion: 1,
      status,
      dateCreated: dateUpdated,
      dateUpdated,
    });

  beforeEach(async () => {
    await mongoose.connection.collection("featurerevisions").deleteMany({});
  });

  it("returns each requested flag's latest active draft date", async () => {
    await storeRevision("a", 2, "draft", day(4));
    await storeRevision("a", 3, "pending-review", day(6));
    await storeRevision("a", 4, "published", day(9));
    await storeRevision("b", 2, "draft", day(2));
    await storeRevision("c", 2, "draft", day(3));
    await storeRevision("b", 3, "draft", day(8), "org_other");

    const dates = await getActiveDraftDates(ORG_ID, ["a", "b"]);

    expect(dates).toEqual(
      new Map([
        ["a", day(6)],
        ["b", day(2)],
      ]),
    );
  });
});
