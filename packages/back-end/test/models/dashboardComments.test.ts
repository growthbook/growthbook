import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import type { DashboardBlockInterface } from "shared/enterprise";
import { ReqContextClass } from "back-end/src/services/context";
import {
  addDashboardComment,
  editDashboardAnnotation,
  getDashboardComments,
  resolveDashboardComment,
} from "back-end/src/enterprise/services/dashboardComments";
import { discardDashboardDraft } from "back-end/src/enterprise/services/dashboardVersions";
import { setupApp } from "../api/api.setup";

jest.mock("back-end/src/services/growthbook", () => ({
  ...jest.requireActual("back-end/src/services/growthbook"),
  getBackendFeatureValue: (key: string, fallback: unknown) =>
    key === "new-dashboard-builder" ? true : fallback,
}));

const ORG_ID = "org_dashboard_comments";
const DASH_ID = "dash_comments";
const EDITOR = "u_editor";
const COMMENTER = "u_commenter";
const OTHER = "u_other";

const org = {
  id: ORG_ID,
  name: "Dashboard Comments",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  settings: {},
  members: [
    { id: EDITOR, role: "admin" },
    { id: COMMENTER, role: "collaborator" },
    { id: OTHER, role: "collaborator" },
  ].map((m) => ({ ...m, limitAccessByEnvironment: false, environments: [] })),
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
const draftOnly = block("blk_draft");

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

const insertDashboard = (fields: Record<string, unknown>) =>
  mongoose.connection.collection("dashboards").insertOne({
    id: DASH_ID,
    uid: DASH_ID,
    organization: ORG_ID,
    isDefault: false,
    isDeleted: false,
    userId: EDITOR,
    editLevel: "published",
    shareLevel: "published",
    enableAutoUpdates: false,
    title: "Dash",
    projects: [],
    dateCreated: new Date(),
    dateUpdated: new Date(),
    ...fields,
  });

const comment = (
  userId: string,
  input: Parameters<typeof addDashboardComment>[2],
) => addDashboardComment(contextFor(userId), DASH_ID, input);

describe("dashboard comments", () => {
  setupApp();

  beforeEach(async () => {
    for (const name of [
      "dashboards",
      "dashboardversions",
      "dashboardcomments",
    ]) {
      await mongoose.connection
        .collection(name)
        .deleteMany({ organization: ORG_ID });
    }
  });

  // Published at v1 with one block; the editor's v2 draft adds a second.
  const withDraft = async () => {
    await insertDashboard({ publishedVersion: 1, blocks: [published] });
    await contextFor(EDITOR).models.dashboardVersions.create({
      dashboardId: DASH_ID,
      version: 2,
      status: "draft",
      content: { title: "Dash", blocks: [published, draftOnly] },
      changes: [],
    });
  };

  it("hides a draft-only block's thread from a non-editor", async () => {
    await withDraft();
    await comment(EDITOR, { blockId: published.id, content: "live" });
    await comment(EDITOR, { blockId: draftOnly.id, content: "draft" });

    const seen = await getDashboardComments(contextFor(COMMENTER), DASH_ID);
    expect(seen.map((t) => t.blockId)).toEqual([published.id]);
    const editorSees = await getDashboardComments(contextFor(EDITOR), DASH_ID);
    expect(editorSees).toHaveLength(2);
  });

  it("stamps threads with the published or draft version", async () => {
    await withDraft();
    const live = await comment(EDITOR, { blockId: published.id, content: "a" });
    const draft = await comment(EDITOR, {
      blockId: draftOnly.id,
      content: "b",
    });
    expect(live.version).toBe(1);
    expect(draft.version).toBe(2);
  });

  it("lets only the author or an editor change an annotation", async () => {
    await insertDashboard({ publishedVersion: 1, blocks: [published] });
    const note = await comment(COMMENTER, {
      blockId: published.id,
      annotationDate: "2024-01-01",
      content: "launch",
    });
    const edit = { content: "moved", annotationDate: "2024-01-02" };

    await expect(
      editDashboardAnnotation(contextFor(OTHER), DASH_ID, note.id, edit),
    ).rejects.toThrow("You do not have permission");
    await expect(
      resolveDashboardComment(contextFor(OTHER), DASH_ID, note.id, true),
    ).rejects.toThrow("You do not have permission");

    const edited = await editDashboardAnnotation(
      contextFor(COMMENTER),
      DASH_ID,
      note.id,
      edit,
    );
    expect(edited.comments[0].content).toBe("moved");
    const removed = await resolveDashboardComment(
      contextFor(EDITOR),
      DASH_ID,
      note.id,
      true,
    );
    expect(removed.resolved).toBe(true);
  });

  it("resolves one comment and the thread once all are", async () => {
    await insertDashboard({ publishedVersion: 1, blocks: [published] });
    const first = await comment(COMMENTER, {
      blockId: published.id,
      content: "why?",
    });
    const replied = await comment(EDITOR, {
      threadId: first.id,
      content: "because",
      replyTo: 0,
    });
    expect(replied.comments[1].replyTo).toBe(0);
    await expect(
      comment(EDITOR, { threadId: first.id, content: "?", replyTo: 5 }),
    ).rejects.toThrow("Cannot find the comment being replied to.");
    const resolve = (index: number) =>
      resolveDashboardComment(
        contextFor(EDITOR),
        DASH_ID,
        first.id,
        true,
        index,
      );

    const one = await resolve(0);
    expect(one.comments[0].resolvedBy).toBe(EDITOR);
    expect(one.comments[1].resolvedBy).toBeUndefined();
    expect(one.resolved).toBe(false);
    expect((await resolve(1)).resolved).toBe(true);
  });

  it("refuses a reply to an annotation", async () => {
    await insertDashboard({ publishedVersion: 1, blocks: [published] });
    const note = await comment(COMMENTER, {
      blockId: published.id,
      annotationDate: "2024-01-01",
      content: "launch",
    });
    await expect(
      comment(OTHER, { threadId: note.id, content: "reply" }),
    ).rejects.toThrow("An annotation cannot be replied to.");
  });

  it("accepts a comment on a never-published dashboard with no draft yet", async () => {
    await insertDashboard({ isDraft: true, blocks: [published] });
    const thread = await comment(EDITOR, {
      blockId: published.id,
      content: "first",
    });
    expect(thread.version).toBe(1);
  });

  it("deletes the draft's threads on discard and keeps published ones", async () => {
    await withDraft();
    await comment(EDITOR, { blockId: published.id, content: "live" });
    await comment(EDITOR, { blockId: draftOnly.id, content: "draft" });

    await discardDashboardDraft(contextFor(EDITOR), DASH_ID);

    const left = await getDashboardComments(contextFor(EDITOR), DASH_ID);
    expect(left.map((t) => t.blockId)).toEqual([published.id]);
  });
});
