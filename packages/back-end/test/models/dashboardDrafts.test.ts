import omit from "lodash/omit";
import sortBy from "lodash/sortBy";
import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import type { DashboardBlockInterface } from "shared/enterprise";
import { ReqContextClass } from "back-end/src/services/context";
import {
  addDashboardDraftBlock,
  buildStop,
  editDashboardDraft,
  getDashboardDraft,
  getDashboardVersion,
  getOrCreateDashboardDraft,
  publishDashboardDraft,
  restoreDashboardVersion,
  saveDashboardDraftContent,
} from "back-end/src/enterprise/services/dashboardVersions";
import { reviewAuthorityOnRow } from "back-end/src/revisions/revisionAuthority";
import { createOrUpdateRevision } from "back-end/src/revisions/util";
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

const insertDashboard = (extra: Record<string, unknown> = {}) =>
  mongoose.connection.collection("dashboards").insertOne({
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
    blocks: [published],
    dateCreated: new Date(),
    dateUpdated: new Date(),
    ...extra,
  });
const live = async () => {
  const dashboard = await contextFor(ALICE).models.dashboards.getById(DASH_ID);
  if (!dashboard) throw new Error("no dashboard");
  return dashboard;
};
const ids = (items: { id: string }[]) => items.map((b) => b.id);
const note = (id: string, userId: string, text = id) => ({
  id,
  date: "2026-09-01",
  text,
  userId,
});

describe("dashboard drafts as revisions", () => {
  setupApp();

  beforeEach(async () => {
    for (const name of ["dashboards", "revisions"]) {
      await mongoose.connection
        .collection(name)
        .deleteMany({ organization: ORG_ID });
    }
  });

  it("gives each editor a draft that publishes over what the other published", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    const bob = contextFor(BOB);
    await editDashboardDraft(alice, DASH_ID, {
      op: "add-block",
      block: block("blk_alice"),
    });
    const bobs = await editDashboardDraft(bob, DASH_ID, {
      op: "add-block",
      block: block("blk_bob"),
    });
    expect(ids(bobs.content.blocks)).toEqual(["blk_published", "blk_bob"]);

    await publishDashboardDraft(bob, DASH_ID);
    // Alice's draft now shows Bob's block under hers, and publishing keeps both.
    const alices = await getDashboardDraft(alice, DASH_ID);
    expect(ids(alices?.content.blocks ?? []).sort()).toEqual([
      "blk_alice",
      "blk_bob",
      "blk_published",
    ]);
    await publishDashboardDraft(alice, DASH_ID);
    expect(ids((await live()).blocks).sort()).toEqual([
      "blk_alice",
      "blk_bob",
      "blk_published",
    ]);
    // The baseline, then one version each.
    const revisions = await alice.models.revisions.getByTarget(
      "dashboard",
      DASH_ID,
    );
    expect(revisions.map((r) => r.status)).toEqual([
      "merged",
      "merged",
      "merged",
    ]);
  });

  it("keeps the annotation each of two editors added in their own draft", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    const bob = contextFor(BOB);
    await saveDashboardDraftContent(alice, DASH_ID, {
      annotations: [note("ann_alice", ALICE)],
    });
    await saveDashboardDraftContent(bob, DASH_ID, {
      annotations: [note("ann_bob", BOB)],
    });
    await publishDashboardDraft(alice, DASH_ID);

    // Bob's draft shows Alice's beside his; saving his own leaves hers the dashboard's.
    const bobs = await getDashboardDraft(bob, DASH_ID);
    expect(ids(bobs?.content.annotations ?? []).sort()).toEqual([
      "ann_alice",
      "ann_bob",
    ]);
    await saveDashboardDraftContent(bob, DASH_ID, {
      annotations: [note("ann_alice", ALICE), note("ann_bob", BOB, "Bob's")],
    });
    await saveDashboardDraftContent(alice, DASH_ID, {
      annotations: [note("ann_alice", ALICE, "Alice's")],
    });
    await publishDashboardDraft(alice, DASH_ID);
    await publishDashboardDraft(bob, DASH_ID);

    expect(sortBy((await live()).annotations, "id")).toEqual([
      note("ann_alice", ALICE, "Alice's"),
      note("ann_bob", BOB, "Bob's"),
    ]);
  });

  it("keeps a removed block's annotations in the draft and drops them on publish", async () => {
    const everywhere = note("ann_all", ALICE);
    await insertDashboard({
      annotations: [
        { ...note("ann_block", ALICE), blockId: published.id },
        everywhere,
      ],
    });
    const alice = contextFor(ALICE);
    const draft = await editDashboardDraft(alice, DASH_ID, {
      op: "remove-block",
      blockId: published.id,
    });
    expect(draft.content.annotations).toHaveLength(2);

    const { dashboard, version } = await publishDashboardDraft(alice, DASH_ID);
    expect(dashboard.annotations).toEqual([everywhere]);
    // The version's record still lists the dropped one; restoring it does not bring it back.
    const restored = await restoreDashboardVersion(
      alice,
      DASH_ID,
      version.version,
    );
    expect(restored.content.annotations).toEqual([everywhere]);
  });

  it("publishes over a results refresh of the live dashboard", async () => {
    const chart = { ...block("blk_chart"), snapshotId: "snp_old" };
    await insertDashboard({ blocks: [published, chart] });
    const alice = contextFor(ALICE);
    await editDashboardDraft(alice, DASH_ID, {
      op: "set-settings",
      settings: { title: "Renamed" },
    });
    await editDashboardDraft(alice, DASH_ID, {
      op: "update-block",
      block: { ...chart, content: "edited" } as DashboardBlockInterface,
    });
    // The nightly refresh rewrites result ids inside the live blocks.
    await mongoose.connection
      .collection("dashboards")
      .updateOne(
        { id: DASH_ID },
        { $set: { "blocks.1.snapshotId": "snp_new" } },
      );

    const { dashboard } = await publishDashboardDraft(alice, DASH_ID);
    expect(dashboard.title).toBe("Renamed");
    // The refresh is no edit of the block, so the draft's edit of it still lands.
    expect(dashboard.blocks).toMatchObject([
      { id: "blk_published" },
      { id: "blk_chart", content: "edited" },
    ]);
  });

  it("publishes a new dashboard as its first version", async () => {
    await insertDashboard({ isDraft: true, blocks: [] });
    const alice = contextFor(ALICE);
    await editDashboardDraft(alice, DASH_ID, {
      op: "add-block",
      block: block("blk_first"),
    });
    const { version, dashboard } = await publishDashboardDraft(alice, DASH_ID, {
      note: "First",
    });
    expect(version).toMatchObject({ version: 1, note: "First" });
    expect(dashboard.isDraft).toBeFalsy();
    expect(await getDashboardDraft(alice, DASH_ID)).toBeNull();
  });

  it("leaves a dashboard unpublished when its first publish fails after the write", async () => {
    await insertDashboard({ isDraft: true, blocks: [] });
    const alice = contextFor(ALICE);
    await editDashboardDraft(alice, DASH_ID, {
      op: "add-block",
      block: block("blk_first"),
    });
    // The dashboard's own write succeeds; what follows it, such as linking a saved query, does not.
    jest
      .spyOn(
        alice.models.dashboards as unknown as {
          afterUpdate: () => Promise<void>;
        },
        "afterUpdate",
      )
      .mockRejectedValueOnce(new Error("link failed"));

    await expect(publishDashboardDraft(alice, DASH_ID)).rejects.toThrow();
    expect(await live()).toMatchObject({ isDraft: true, blocks: [] });
    expect(await getDashboardDraft(alice, DASH_ID)).not.toBeNull();
  });

  it("logs a run of one person's edits once", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    for (const title of ["One", "Two", "Three"]) {
      await editDashboardDraft(alice, DASH_ID, {
        op: "set-settings",
        settings: { title },
      });
    }
    const [draft] = await alice.models.revisions.getOpenByTarget(
      "dashboard",
      DASH_ID,
    );
    expect(draft.activityLog.map((e) => e.action)).toEqual([
      "created",
      "updated",
    ]);
  });

  it("keeps a whole-content save from overwriting a draft edited since", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    const opened = await saveDashboardDraftContent(alice, DASH_ID, {
      blocks: [published, block("blk_one")],
    });
    await editDashboardDraft(alice, DASH_ID, {
      op: "add-block",
      block: block("blk_two"),
    });
    await expect(
      saveDashboardDraftContent(
        alice,
        DASH_ID,
        { blocks: [published] },
        opened.dateUpdated,
      ),
    ).rejects.toThrow("changed after you opened it");
  });
  it("refuses a whole-content save made from before someone else published", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    const bob = contextFor(BOB);
    const mine = [published, block("blk_alice")];
    const opened = await saveDashboardDraftContent(alice, DASH_ID, {
      blocks: mine,
    });
    await editDashboardDraft(bob, DASH_ID, {
      op: "add-block",
      block: block("blk_bob"),
    });
    await publishDashboardDraft(bob, DASH_ID);

    await expect(
      saveDashboardDraftContent(
        alice,
        DASH_ID,
        { blocks: mine },
        opened.dateUpdated,
      ),
    ).rejects.toThrow("changed after you opened it");
    const reloaded = await getDashboardDraft(alice, DASH_ID);
    expect(ids(reloaded?.content.blocks ?? []).sort()).toEqual([
      "blk_alice",
      "blk_bob",
      "blk_published",
    ]);
    // Seen now, so leaving it out is the editor's choice.
    const saved = await saveDashboardDraftContent(
      alice,
      DASH_ID,
      { blocks: mine },
      reloaded?.dateUpdated,
    );
    expect(ids(saved.content.blocks).sort()).toEqual([
      "blk_alice",
      "blk_published",
    ]);
  });

  it("accepts a save after the dashboard's results refresh", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    const mine = [published, block("blk_alice")];
    const opened = await saveDashboardDraftContent(alice, DASH_ID, {
      blocks: mine,
    });
    const dashboard = await alice.models.dashboards.getById(DASH_ID);
    if (!dashboard) throw new Error("no dashboard");
    await alice.models.dashboards.update(dashboard, {
      lastUpdated: new Date(),
    });

    const saved = await saveDashboardDraftContent(
      alice,
      DASH_ID,
      { blocks: [...mine, block("blk_more")] },
      opened.dateUpdated,
    );
    expect(ids(saved.content.blocks)).toContain("blk_more");
  });

  it("accepts a save after a refresh moves a metric block's date window", async () => {
    const window = (start: string) => ({
      userIdType: "user_id",
      lookbackDays: 30,
      startDate: new Date(start),
      endDate: new Date(),
      populationType: "factTable",
      populationId: null,
    });
    const metric = {
      ...omit(published, "content"),
      type: "metric-explorer",
      factMetricId: "fact__rev",
      visualizationType: "bigNumber",
      valueType: "sum",
      metricAnalysisId: "man_1",
      analysisSettings: window("2026-01-01"),
    };
    await insertDashboard({ blocks: [metric] });
    const alice = contextFor(ALICE);
    const mine = [metric as unknown as DashboardBlockInterface];
    const opened = await saveDashboardDraftContent(alice, DASH_ID, {
      blocks: [...mine, block("blk_alice")],
    });
    await mongoose.connection.collection("dashboards").updateOne(
      { id: DASH_ID },
      {
        $set: {
          "blocks.0.metricAnalysisId": "man_2",
          "blocks.0.analysisSettings": window("2026-02-01"),
          dateUpdated: new Date(Date.now() + 1000),
        },
      },
    );

    const saved = await saveDashboardDraftContent(
      alice,
      DASH_ID,
      { blocks: [...mine, block("blk_alice"), block("blk_more")] },
      opened.dateUpdated,
    );
    expect(ids(saved.content.blocks)).toContain("blk_more");
  });

  it("shows a draft only to people who can edit the dashboard", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    // The paths the page and the revision routes read by.
    const seenBy = async (userId: string) => {
      const context = contextFor(userId);
      const rows = await context.models.revisions.getByTargetReadable(
        "dashboard",
        DASH_ID,
      );
      const draft = rows.find((r) => r.status === "draft");
      return {
        statuses: rows.map((r) => r.status),
        byId:
          !!draft &&
          !!(await context.models.revisions.getByIdReadable(draft.id)),
        byVersion: (await getDashboardVersion(context, DASH_ID, 2))?.status,
      };
    };
    await editDashboardDraft(alice, DASH_ID, {
      op: "set-settings",
      settings: { title: "Unpublished" },
    });
    expect(await seenBy(BOB)).toEqual({
      statuses: ["draft", "merged"],
      byId: true,
      byVersion: "draft",
    });
    expect(await seenBy(READER)).toEqual({
      statuses: ["merged"],
      byId: false,
      byVersion: undefined,
    });
    // Nor is it counted for them, in a listing's total or the open count.
    const open = async (userId: string) => {
      const { revisions } = contextFor(userId).models;
      const all = await revisions.getAllPaginated({ status: "open" });
      const one = await revisions.getByTargetTypePaginated("dashboard", {
        entityId: DASH_ID,
        status: "open",
      });
      return [
        all.total,
        all.revisions.length,
        one.total,
        await revisions.getOpenRevisionCount("dashboard"),
      ];
    };
    expect(await open(BOB)).toEqual([1, 1, 1, 1]);
    expect(await open(READER)).toEqual([0, 0, 0, 0]);
    await publishDashboardDraft(alice, DASH_ID, {});
    expect(await seenBy(READER)).toMatchObject({
      statuses: ["merged", "merged"],
      byVersion: "published",
    });
  });

  it("removes a block someone else published after the draft began", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    const bob = contextFor(BOB);
    await editDashboardDraft(alice, DASH_ID, {
      op: "set-settings",
      settings: { title: "Alice's" },
    });
    await editDashboardDraft(bob, DASH_ID, {
      op: "add-block",
      block: block("blk_bob"),
    });
    await publishDashboardDraft(bob, DASH_ID);

    const removed = await editDashboardDraft(alice, DASH_ID, {
      op: "remove-block",
      blockId: "blk_bob",
    });
    expect(ids(removed.content.blocks)).toEqual(["blk_published"]);
    await publishDashboardDraft(alice, DASH_ID);
    expect(ids((await live()).blocks)).toEqual(["blk_published"]);
    expect((await live()).title).toBe("Alice's");
  });

  it("still saves a draft someone else commented on since it was opened", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    const bob = contextFor(BOB);
    const opened = await saveDashboardDraftContent(alice, DASH_ID, {
      blocks: [published, block("blk_one")],
    });
    await bob.models.revisions.addReview(
      opened.id,
      BOB,
      "comment",
      "Looks good",
      reviewAuthorityOnRow(bob),
    );

    const saved = await saveDashboardDraftContent(
      alice,
      DASH_ID,
      { blocks: [published] },
      opened.dateUpdated,
    );
    expect(ids(saved.content.blocks)).toEqual(["blk_published"]);
  });

  it("lets a colleague comment on and discard a draft begun before the dashboard was shared", async () => {
    await insertDashboard({ shareLevel: "private" });
    const alice = contextFor(ALICE);
    const bob = contextFor(BOB);
    const draft = await saveDashboardDraftContent(alice, DASH_ID, {
      blocks: [published, block("blk_one")],
    });
    await alice.models.dashboards.update(await live(), {
      shareLevel: "published",
    });

    await bob.models.revisions.addReview(
      draft.id,
      BOB,
      "comment",
      "Looks good",
      reviewAuthorityOnRow(bob),
    );
    await expect(
      bob.models.revisions.close(draft.id, BOB, { authorizedByFlow: "test" }),
    ).resolves.toMatchObject({ status: "discarded" });
  });

  it("leaves a draft with the dashboard's sharing when a slower change copies an older one", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    const draft = await saveDashboardDraftContent(alice, DASH_ID, {
      blocks: [published, block("blk_one")],
    });
    // Another request shares the dashboard again before this one's copy lands.
    const { revisions } = alice.models;
    const copy = revisions.setOpenSnapshotFields.bind(revisions);
    jest
      .spyOn(revisions, "setOpenSnapshotFields")
      .mockImplementationOnce(async (...args) => {
        await mongoose.connection
          .collection("dashboards")
          .updateOne({ id: DASH_ID }, { $set: { shareLevel: "published" } });
        await copy(...args);
      });
    await alice.models.dashboards.update(await live(), {
      shareLevel: "private",
    });

    const row = await mongoose.connection
      .collection("revisions")
      .findOne({ id: draft.id });
    expect(row?.target.snapshot.shareLevel).toBe("published");
  });

  it("starts no draft of an experiment's dashboard through the shared revision routes", async () => {
    await insertDashboard({ experimentId: "exp_1" });
    const alice = contextFor(ALICE);
    await expect(
      createOrUpdateRevision(alice, "dashboard", await live(), [], {
        forceCreate: true,
      }),
    ).rejects.toThrow("Experiment dashboards do not support drafts.");
  });

  it("starts no second draft for an editor through the shared revision routes", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    await editDashboardDraft(alice, DASH_ID, {
      op: "set-settings",
      settings: { title: "Mine" },
    });
    const start = (context: ReturnType<typeof contextFor>) =>
      live().then((dashboard) =>
        createOrUpdateRevision(context, "dashboard", dashboard, [], {
          forceCreate: true,
        }),
      );
    await expect(start(alice)).rejects.toThrow("You already have a draft");
    await expect(start(contextFor(BOB))).resolves.toMatchObject({
      status: "draft",
    });
  });

  it("joins the draft another request of theirs started first", async () => {
    await insertDashboard();
    const alice = contextFor(ALICE);
    const first = await getOrCreateDashboardDraft(alice, DASH_ID);
    // The second request read no draft before the first one made it.
    jest
      .spyOn(alice.models.revisions, "getOpenByTargetAndAuthor")
      .mockResolvedValueOnce(null);
    await expect(
      getOrCreateDashboardDraft(alice, DASH_ID),
    ).resolves.toMatchObject({ id: first.id });
  });

  it("lands blocks added together in the order asked for, whichever chart finishes first", async () => {
    await insertDashboard();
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
    await insertDashboard();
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
