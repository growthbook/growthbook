import mongoose from "mongoose";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { getContextForAgendaJobByOrgObject } from "back-end/src/services/organizations";
import { DashboardModel } from "back-end/src/enterprise/models/DashboardModel";
import { refreshDashboardOnSchedule } from "back-end/src/jobs/updateDashboards";
import { setupApp } from "../api/api.setup";

const ORG_ID = "org_dashboard_auto_refresh";
const DASH_ID = "dash_auto_refresh";
const OWNER = "u_dashboard_owner";
const VIEWER = "u_dashboard_viewer";
const NO_ACCESS = "u_dashboard_no_access";
const DATASOURCE_ID = "ds_dashboard_auto_refresh";
const SAVED_QUERY_ID = "sq_dashboard_auto_refresh";
const OTHER_ORG_ID = "org_dashboard_auto_refresh_other";

const org = {
  id: ORG_ID,
  name: "Dashboard Auto Refresh",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  settings: {},
  members: [
    { id: OWNER, role: "admin" },
    { id: VIEWER, role: "readonly" },
    { id: NO_ACCESS, role: "noaccess" },
  ].map((member) => ({
    ...member,
    limitAccessByEnvironment: false,
    environments: [],
  })),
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
    const members = [OWNER, VIEWER, NO_ACCESS];
    await users().deleteMany({ id: { $in: members } });
    await users().insertMany(
      members.map((id) => ({ id, email: `${id}@test.com`, name: "" })),
    );
    // The job builds the owner's context itself, so the plan is set for all of them.
    jest
      .spyOn(ReqContextClass.prototype, "hasPremiumFeature")
      .mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("refreshes a private dashboard, which the job reads as no user", async () => {
    await dashboards().insertOne(
      dueDashboard(DASH_ID, { shareLevel: "private", editLevel: "private" }),
    );
    const context = getContextForAgendaJobByOrgObject(org);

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

    await refreshDashboardOnSchedule(context, DASH_ID);

    const saved = await dashboards().findOne({ id: DASH_ID });
    expect(saved?.enableAutoUpdates).toBe(false);
    expect(saved?.lastUpdated).toBeUndefined();
  });

  it("turns auto-updates off for a private dashboard its owner can no longer read", async () => {
    await dashboards().insertOne(
      dueDashboard(DASH_ID, {
        shareLevel: "private",
        editLevel: "private",
        userId: NO_ACCESS,
      }),
    );

    await refreshDashboardOnSchedule(
      getContextForAgendaJobByOrgObject(org),
      DASH_ID,
    );

    const saved = await dashboards().findOne({ id: DASH_ID });
    expect(saved?.enableAutoUpdates).toBe(false);
    expect(saved?.lastUpdated).toBeUndefined();
  });

  it("runs a private dashboard's queries with the access its owner holds now", async () => {
    const db = mongoose.connection;
    await db.collection("datasources").deleteMany({ id: DATASOURCE_ID });
    await db.collection("savedqueries").deleteMany({ id: SAVED_QUERY_ID });
    await db.collection("datasources").insertOne({
      id: DATASOURCE_ID,
      organization: ORG_ID,
      name: DATASOURCE_ID,
      type: "snowflake",
      params: "",
      projects: [],
      settings: {},
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    await db.collection("savedqueries").insertOne({
      id: SAVED_QUERY_ID,
      organization: ORG_ID,
      datasourceId: DATASOURCE_ID,
      name: "Query",
      // Refused as not read-only, so no run reaches a warehouse.
      sql: "DROP TABLE events",
      dateLastRan: new Date(),
      results: { results: [] },
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    await dashboards().insertOne(
      dueDashboard(DASH_ID, {
        shareLevel: "private",
        editLevel: "private",
        // A read-only member may not run SQL explorer queries.
        userId: VIEWER,
        blocks: [
          {
            organization: ORG_ID,
            id: "blk_sql",
            uid: "blk_sql",
            type: "sql-explorer",
            title: "",
            description: "",
            savedQueryId: SAVED_QUERY_ID,
            blockConfig: [],
          },
        ],
      }),
    );

    await refreshDashboardOnSchedule(
      getContextForAgendaJobByOrgObject(org),
      DASH_ID,
    );

    const saved = await dashboards().findOne({ id: DASH_ID });
    expect(saved?.enableAutoUpdates).toBe(false);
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

    await refreshDashboardOnSchedule(context, DASH_ID);

    const saved = await dashboards().findOne({ id: DASH_ID });
    expect(saved?.enableAutoUpdates).toBe(true);
    expect(saved?.nextUpdate.getTime()).toBeGreaterThan(Date.now());
  });

  it("finds every due dashboard, however many are waiting", async () => {
    const due = Array.from({ length: 101 }, (_, i) => `dash_due_${i}`);
    await dashboards().insertMany(due.map((id) => dueDashboard(id)));
    await dashboards().insertOne(
      dueDashboard("dash_not_due", {
        nextUpdate: new Date(Date.now() + 60 * 60 * 1000),
      }),
    );

    const found = await DashboardModel.getDashboardsToUpdate({
      maxPerOrganization: 200,
    });

    expect(found.map((d) => d.id).sort()).toEqual(due.sort());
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

    const found = await DashboardModel.getDashboardsToUpdate({
      maxPerOrganization: 2,
    });

    expect(found.map((d) => d.id).sort()).toEqual([
      "dash_due_3h",
      "dash_due_4h",
      "dash_other_org",
    ]);
  });
});
