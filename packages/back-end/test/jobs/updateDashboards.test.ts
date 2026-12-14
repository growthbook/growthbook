import mongoose from "mongoose";
import type { OrganizationInterface } from "shared/types/organization";
import { getContextForAgendaJobByOrgObject } from "back-end/src/services/organizations";
import { DashboardModel } from "back-end/src/enterprise/models/DashboardModel";
import { refreshDashboardOnSchedule } from "back-end/src/jobs/updateDashboards";
import { setupApp } from "../api/api.setup";

const ORG_ID = "org_dashboard_auto_refresh";
const DASH_ID = "dash_auto_refresh";
const OWNER = "u_dashboard_owner";
const OTHER_ORG_ID = "org_dashboard_auto_refresh_other";

const org = {
  id: ORG_ID,
  name: "Dashboard Auto Refresh",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  settings: {},
  members: [
    {
      id: OWNER,
      role: "admin",
      limitAccessByEnvironment: false,
      environments: [],
    },
  ],
} as unknown as OrganizationInterface;

const dashboards = () => mongoose.connection.collection("dashboards");
const users = () => mongoose.connection.collection("users");

const dueDashboard = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  uid: id,
  organization: ORG_ID,
  isDefault: false,
  isDeleted: false,
  experimentId: null,
  userId: OWNER,
  editLevel: "published",
  shareLevel: "published",
  enableAutoUpdates: true,
  updateSchedule: { type: "stale", hours: 6 },
  nextUpdate: new Date(Date.now() - 60 * 60 * 1000),
  title: "Dash",
  projects: [],
  blocks: [],
  dateCreated: new Date(),
  dateUpdated: new Date(),
  ...overrides,
});

describe("scheduled dashboard refresh", () => {
  setupApp();

  beforeEach(async () => {
    await dashboards().deleteMany({
      organization: { $in: [ORG_ID, OTHER_ORG_ID] },
    });
    await users().deleteMany({ id: OWNER });
    await users().insertOne({ id: OWNER, email: "owner@test.com", name: "" });
  });

  it("refreshes a private dashboard, which the job reads as no user", async () => {
    await dashboards().insertOne(
      dueDashboard(DASH_ID, { shareLevel: "private", editLevel: "private" }),
    );
    const context = getContextForAgendaJobByOrgObject(org);
    context.hasPremiumFeature = () => true;

    await refreshDashboardOnSchedule(context, DASH_ID);

    const saved = await dashboards().findOne({ id: DASH_ID });
    expect(saved?.enableAutoUpdates).toBe(true);
    expect(saved?.nextUpdate.getTime()).toBeGreaterThan(Date.now());
  });

  it("turns auto-updates off for a private dashboard whose owner has left", async () => {
    await dashboards().insertOne(
      dueDashboard(DASH_ID, {
        shareLevel: "private",
        editLevel: "private",
        userId: "u_departed",
      }),
    );
    const context = getContextForAgendaJobByOrgObject(org);
    context.hasPremiumFeature = () => true;

    await refreshDashboardOnSchedule(context, DASH_ID);

    const saved = await dashboards().findOne({ id: DASH_ID });
    expect(saved?.enableAutoUpdates).toBe(false);
    expect(saved?.lastUpdated).toBeUndefined();
  });

  it("refreshes a private dashboard made by an API key, which has no owner", async () => {
    await dashboards().insertOne(
      dueDashboard(DASH_ID, {
        shareLevel: "private",
        editLevel: "private",
        userId: "",
      }),
    );
    const context = getContextForAgendaJobByOrgObject(org);
    context.hasPremiumFeature = () => true;

    await refreshDashboardOnSchedule(context, DASH_ID);

    const saved = await dashboards().findOne({ id: DASH_ID });
    expect(saved?.enableAutoUpdates).toBe(true);
    expect(saved?.nextUpdate.getTime()).toBeGreaterThan(Date.now());
  });

  it("finds every due dashboard, however many are waiting", async () => {
    await dashboards().insertMany(
      Array.from({ length: 5 }, (_, i) => dueDashboard(`dash_due_${i}`)),
    );
    await dashboards().insertOne(
      dueDashboard("dash_not_due", {
        nextUpdate: new Date(Date.now() + 60 * 60 * 1000),
      }),
    );

    const found: string[] = [];
    for await (const page of DashboardModel.getDashboardsToUpdate({
      pageSize: 2,
    })) {
      found.push(...page.map((d) => d.id));
    }

    expect(found.sort()).toEqual(
      Array.from({ length: 5 }, (_, i) => `dash_due_${i}`),
    );
  });

  it("gives an organization's capped slots to the dashboards waiting longest", async () => {
    const hoursAgo = (hours: number) =>
      new Date(Date.now() - hours * 60 * 60 * 1000);
    // Inserted newest-due first, so insertion order alone would pick the wrong ones.
    await dashboards().insertMany([
      dueDashboard("dash_due_1h", { nextUpdate: hoursAgo(1) }),
      dueDashboard("dash_due_2h", { nextUpdate: hoursAgo(2) }),
      dueDashboard("dash_due_3h", { nextUpdate: hoursAgo(3) }),
      dueDashboard("dash_due_4h", { nextUpdate: hoursAgo(4) }),
      dueDashboard("dash_other_org", { organization: OTHER_ORG_ID }),
    ]);

    const found: string[] = [];
    for await (const page of DashboardModel.getDashboardsToUpdate({
      pageSize: 2,
      maxPerOrganization: 2,
    })) {
      found.push(...page.map((d) => d.id));
    }

    expect(found.sort()).toEqual([
      "dash_due_3h",
      "dash_due_4h",
      "dash_other_org",
    ]);
  });
});
