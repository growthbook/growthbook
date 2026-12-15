import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import type { DashboardBlockInterface } from "shared/enterprise";
import { ReqContextClass } from "back-end/src/services/context";
import { saveDashboardDraftContent } from "back-end/src/enterprise/services/dashboardVersions";
import { setupApp } from "../api/api.setup";

jest.mock("back-end/src/services/growthbook", () => ({
  ...jest.requireActual("back-end/src/services/growthbook"),
  getBackendFeatureValue: (key: string, fallback: unknown) =>
    key === "new-dashboard-builder" ? true : fallback,
}));

const ORG_ID = "org_dashboard_draft_save";
const DASH_ID = "dash_draft_save";
const ALICE = "u_alice";
const BOB = "u_bob";

const org = {
  id: ORG_ID,
  name: "Dashboard Draft Save",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  settings: {},
  members: [ALICE, BOB].map((id) => ({
    id,
    role: "admin",
    limitAccessByEnvironment: false,
    environments: [],
  })),
} as unknown as OrganizationInterface;

const block = (id: string): DashboardBlockInterface => ({
  organization: ORG_ID,
  id,
  uid: id,
  type: "markdown",
  title: "",
  description: "",
  content: "",
});
const published = block("blk_published");

const contextFor = (userId: string) => {
  const context = new ReqContextClass({
    org,
    user: { id: userId, email: `${userId}@t.co` },
    auditUser: { type: "dashboard", id: userId, email: "", name: "" },
    req: { query: {}, headers: {}, body: {} } as unknown as Request,
  });
  context.hasPremiumFeature = () => true;
  return context;
};

describe("saving a dashboard draft's blocks", () => {
  setupApp();

  beforeEach(async () => {
    for (const name of ["dashboards", "dashboardversions"]) {
      await mongoose.connection
        .collection(name)
        .deleteMany({ organization: ORG_ID });
    }
    await mongoose.connection.collection("dashboards").insertOne({
      id: DASH_ID,
      uid: DASH_ID,
      organization: ORG_ID,
      isDefault: false,
      isDeleted: false,
      userId: ALICE,
      editLevel: "published",
      shareLevel: "published",
      enableAutoUpdates: false,
      title: "Dash",
      projects: [],
      publishedVersion: 1,
      blocks: [published],
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
  });

  it("refuses a save that saw no draft once someone else has edited one", async () => {
    // Both opened the dashboard before it had a draft.
    await saveDashboardDraftContent(
      contextFor(ALICE),
      DASH_ID,
      { blocks: [published, block("blk_alice")] },
      null,
    );
    await expect(
      saveDashboardDraftContent(
        contextFor(BOB),
        DASH_ID,
        { blocks: [published, block("blk_bob")] },
        null,
      ),
    ).rejects.toThrow("This draft changed after you opened it.");
  });
});
