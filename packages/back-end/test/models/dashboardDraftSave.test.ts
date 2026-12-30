import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import type { DashboardBlockInterface } from "shared/enterprise";
import { ReqContextClass } from "back-end/src/services/context";
import {
  addDashboardDraftBlock,
  buildStop,
  getDashboardDraft,
  saveDashboardDraftContent,
} from "back-end/src/enterprise/services/dashboardVersions";
import { setupApp } from "../api/api.setup";

// The warehouse query behind a chart block.
const mockRunExploration = jest.fn();
jest.mock("back-end/src/enterprise/services/product-analytics", () => ({
  ...jest.requireActual("back-end/src/enterprise/services/product-analytics"),
  runProductAnalyticsExploration: (...args: unknown[]) =>
    mockRunExploration(...args),
}));

jest.mock("back-end/src/services/growthbook", () => ({
  ...jest.requireActual("back-end/src/services/growthbook"),
  getBackendFeatureValue: (key: string, fallback: unknown) =>
    key === "new-dashboard-builder" ? true : fallback,
}));

const ORG_ID = "org_dashboard_draft_save";
const DASH_ID = "dash_draft_save";
const ALICE = "u_alice";
const BOB = "u_bob";
const READER = "u_reader";

const org = {
  id: ORG_ID,
  name: "Dashboard Draft Save",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  settings: {},
  members: [ALICE, BOB, READER].map((id) => ({
    id,
    role: id === READER ? "readonly" : "admin",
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

const chart = (title: string) => ({
  type: "metric-exploration" as const,
  title,
  description: "",
  config: {
    type: "metric" as const,
    datasource: "ds_abc",
    chartType: "line" as const,
    dateRange: { predefined: "last7Days" as const },
    dimensions: [],
    dataset: {
      type: "metric" as const,
      values: [
        {
          type: "metric" as const,
          name: "Revenue",
          metricId: "fact__rev",
          unit: "user_id",
          denominatorUnit: null,
          rowFilters: [],
        },
      ],
    },
  },
});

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

  it("lands blocks added together in the order asked for, whichever chart finishes first", async () => {
    const alice = contextFor(ALICE);
    // The draft exists before the row is added, as it does once the builder has set filters.
    await addDashboardDraftBlock(alice, DASH_ID, {
      type: "markdown",
      title: "Intro",
      description: "",
      content: "hi",
    });
    mockRunExploration
      .mockImplementationOnce(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ id: "expl_slow" }), 50),
          ),
      )
      .mockResolvedValueOnce({ id: "expl_fast" });

    const [, fast] = await Promise.all([
      addDashboardDraftBlock(alice, DASH_ID, chart("Slow")),
      addDashboardDraftBlock(alice, DASH_ID, chart("Fast")),
    ]);

    expect(fast.draft.content.blocks.map((b) => b.title).slice(-2)).toEqual([
      "Slow",
      "Fast",
    ]);
  });

  it("keeps the order of the adds around one that fails, and drops an add once its turn is stopped", async () => {
    const alice = contextFor(ALICE);
    await addDashboardDraftBlock(alice, DASH_ID, {
      type: "markdown",
      title: "Intro",
      description: "",
      content: "hi",
    });
    mockRunExploration
      .mockImplementationOnce(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ id: "expl_slow" }), 50),
          ),
      )
      .mockResolvedValueOnce({ id: "expl_fast" });
    const [, failed, fast] = await Promise.allSettled([
      addDashboardDraftBlock(alice, DASH_ID, chart("Slow")),
      // Someone who cannot edit: refused before its turn comes.
      addDashboardDraftBlock(contextFor(READER), DASH_ID, chart("Fails")),
      addDashboardDraftBlock(alice, DASH_ID, chart("Fast")),
    ]);
    expect(failed.status).toBe("rejected");
    if (fast.status !== "fulfilled") throw fast.reason;
    expect(
      fast.value.draft.content.blocks.map((b) => b.title).slice(-2),
    ).toEqual(["Slow", "Fast"]);

    const stop = new AbortController();
    mockRunExploration.mockImplementationOnce(async () => {
      stop.abort();
      return { id: "expl_late" };
    });
    await expect(
      buildStop.run(stop.signal, () =>
        addDashboardDraftBlock(alice, DASH_ID, chart("Late")),
      ),
    ).rejects.toThrow("The build was stopped.");
    const draft = await getDashboardDraft(alice, DASH_ID);
    expect(draft?.content.blocks.map((b) => b.title)).not.toContain("Late");
  });
});
