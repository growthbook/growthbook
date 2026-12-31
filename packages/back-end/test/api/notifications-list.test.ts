import mongoose from "mongoose";
import type { OrganizationInterface } from "shared/types/organization";
import type { TeamInterface } from "shared/types/team";
import type { NotificationInterface } from "shared/validators";
import { ReqContextClass } from "back-end/src/services/context";
import {
  listNotifications,
  type NotificationListQuery,
  parseCursor,
} from "back-end/src/notifications/list";
import { row } from "../notifications/fixtures";
import { setupApp } from "./api.setup";

const ORG_ID = "org_notifications_list";
const me = { type: "user" as const, userId: "u_me" };
const other = { type: "user" as const, userId: "u_other" };
const teamA = { type: "team" as const, teamId: "team_a" };
const teamB = { type: "team" as const, teamId: "team_b" };
const user = { id: "u_me", email: "me@test.com", name: "Me" };

const org = {
  id: ORG_ID,
  name: "Notifications List",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [
    {
      id: "u_me",
      role: "admin",
      dateCreated: new Date(),
      teams: ["team_a", "team_b"],
    },
  ],
  settings: {},
} as unknown as OrganizationInterface;

const DAY = 24 * 60 * 60 * 1000;

// Row n was written n minutes before the newest.
function insertRows(
  count: number,
  over: (n: number) => Partial<NotificationInterface>,
) {
  const newest = Date.now() - DAY;
  return mongoose.connection.collection("notifications").insertMany(
    Array.from({ length: count }, (_, n) => ({
      ...row({
        id: `ntf_${n}`,
        organization: ORG_ID,
        recipient: me,
        type: "reviews.commented",
        entity: { type: "feature", id: `feat_${n}`, version: 1 },
        commentId: `c_${n}`,
        eventId: `event-${n}`,
        open: false,
        resolvedAt: null,
        readBy: [],
        dateCreated: new Date(newest - n * 60_000),
        ...over(n),
      }),
    })),
  );
}

const context = (
  member: Partial<OrganizationInterface["members"][number]> = {},
) =>
  new ReqContextClass({
    org: { ...org, members: org.members.map((m) => ({ ...m, ...member })) },
    auditUser: { type: "dashboard", ...user },
    user,
    teams: [
      { id: "team_a", name: "A" },
      { id: "team_b", name: "B" },
    ] as TeamInterface[],
  });

async function notificationsFor(
  query: Partial<NotificationListQuery> = {},
  ctx = context(),
) {
  return listNotifications(ctx, {
    cursor: null,
    limit: 30,
    state: null,
    inboxOnly: false,
    types: null,
    entityTypes: null,
    recipients: null,
    text: "",
    sort: "newest",
    repeats: true,
    ...query,
  });
}

async function list(query: Partial<NotificationListQuery> = {}) {
  const { notifications, nextCursor } = await notificationsFor(query);
  return { ids: notifications.map((n) => n.id), nextCursor };
}

describe("listNotifications", () => {
  const { isReady } = setupApp();
  beforeAll(async () => {
    await isReady;
  });

  it("finds a search match many pages down, and continues after it stops", async () => {
    await insertRows(620, (n) =>
      n === 150 || n === 610 ? { type: "mentions.created" } : {},
    );
    const first = await list({ text: "YOU mentioned" });
    expect(first.ids).toEqual(["ntf_150"]);
    const next = await list({
      text: "YOU mentioned",
      cursor: parseCursor(first.nextCursor ?? undefined),
    });
    expect(next).toEqual({ ids: ["ntf_610"], nextCursor: null });
  });

  it("pages oldest first without a gap or a repeat", async () => {
    await insertRows(45, () => ({}));
    const first = await list({ sort: "oldest" });
    const next = await list({
      sort: "oldest",
      cursor: parseCursor(first.nextCursor ?? undefined),
    });
    expect([...first.ids, ...next.ids]).toEqual(
      Array.from({ length: 45 }, (_, i) => `ntf_${44 - i}`),
    );
  });

  it("narrows by what it's about and by activity, with requests only when named", async () => {
    await insertRows(4, (n) =>
      n === 0
        ? { entity: { type: "config", id: "cfg", revisionId: "rev_1" } }
        : n === 1
          ? { type: "reviews.requested" }
          : n === 2
            ? { type: "mentions.created" }
            : {},
    );
    expect((await list()).ids).toEqual(["ntf_0", "ntf_2", "ntf_3"]);
    expect((await list({ entityTypes: ["config"] })).ids).toEqual(["ntf_0"]);
    expect(
      (await list({ types: ["reviews.requested", "mentions.created"] })).ids,
    ).toEqual(["ntf_1", "ntf_2"]);
  });

  it("keeps the inbox to what matters, until the settings say otherwise", async () => {
    const closed = { open: true, type: "reviews.published" as const };
    const rows: Partial<NotificationInterface>[] = [
      { open: true, priority: "normal" },
      { ...closed, priority: "important" },
      { ...closed, priority: "normal" },
      { open: true, type: "mentions.created", recipient: teamA },
      { open: true, type: "mentions.created", recipient: teamB },
    ];
    await insertRows(rows.length, (n) => rows[n]);
    const inbox = async () => (await list({ inboxOnly: true })).ids;
    expect(await inbox()).toEqual(["ntf_1", "ntf_3", "ntf_4"]);

    await context().models.userNotificationSettings.setMine({
      typeChannels: [
        { type: "reviews.commented", priority: "normal", channels: ["in-app"] },
        { type: "reviews.published", priority: "important", channels: [] },
      ],
      teamAsks: [
        { teamId: "team_a", channels: ["in-app"] },
        { teamId: "team_b", channels: ["email"] },
      ],
    });
    expect(await inbox()).toEqual(["ntf_0", "ntf_3"]);
    expect((await list()).ids).toHaveLength(rows.length);

    await context().models.notifications.markAllRead(new Date(), {
      inboxOnly: true,
    });
    const unread = await mongoose.connection
      .collection("notifications")
      .find({ readBy: [] })
      .toArray();
    expect(unread.map((n) => n.id)).toEqual(["ntf_1", "ntf_2", "ntf_4"]);
  });

  it("lists what's resolved, by me or by itself, page by page", async () => {
    await insertRows(6, (n) => ({
      open: n % 3 !== 0,
      readBy: n % 3 === 1 ? ["u_me"] : n % 3 === 2 ? ["u_other"] : [],
    }));
    const first = await list({ state: "resolved", limit: 3 });
    const next = await list({
      state: "resolved",
      limit: 3,
      cursor: parseCursor(first.nextCursor ?? undefined),
    });
    expect([...first.ids, ...next.ids]).toEqual([
      "ntf_0",
      "ntf_1",
      "ntf_3",
      "ntf_4",
    ]);
  });

  it("pages by status, with a to-do I set aside between active and cleared", async () => {
    // Of my requests, 1 is dismissed, 7 commented on, and 2 still owed though seen.
    const requests = [1, 2, 7];
    const drafts = [...requests, 4, 5];
    await mongoose.connection.collection("features").insertMany(
      drafts.map((n) => ({
        id: `feat_${n}`,
        organization: ORG_ID,
        version: 1,
        valueType: "boolean",
        defaultValue: "false",
      })),
    );
    await mongoose.connection.collection("featurerevisions").insertMany(
      drafts.map((n) => ({
        organization: ORG_ID,
        featureId: `feat_${n}`,
        version: 2,
        baseVersion: 1,
        status: "pending-review",
        dateCreated: new Date(),
        dateUpdated: new Date(),
        createdBy: { type: "dashboard", id: "u_other", email: "", name: "" },
        reviewerKeys: requests.includes(n) ? ["user:u_me"] : [],
        requestedReviewers: requests.includes(n)
          ? [
              {
                type: "user",
                userId: "u_me",
                requestedBy: "u_other",
                dateRequested: new Date(Date.now() - DAY - 60 * 60_000),
                dateAnswered: n === 2 ? null : new Date(),
                answeredByComment: n === 7,
              },
            ]
          : [],
      })),
    );
    const asked = (n: number) => ({
      type: "reviews.requested" as const,
      entity: { type: "feature" as const, id: `feat_${n}`, version: 2 },
      commentId: null,
      readBy: ["u_me"],
    });
    // Row 6 is from an earlier time draft 2 was asked about.
    const earlier = { dateCreated: new Date(Date.now() - 2 * DAY) };
    await insertRows(8, (n) =>
      requests.includes(n)
        ? asked(n)
        : n === 6
          ? { ...asked(2), ...earlier }
          : {
              open: n > 3,
              entity: { type: "feature", id: `feat_${n}`, version: 2 },
            },
    );
    const types = ["reviews.requested" as const, "reviews.commented" as const];
    const all = async (query: Partial<NotificationListQuery>) => {
      const ids: string[] = [];
      let cursor: NotificationListQuery["cursor"] = null;
      do {
        const page = await list({ types, limit: 2, cursor, ...query });
        ids.push(...page.ids);
        cursor = parseCursor(page.nextCursor ?? undefined);
      } while (cursor);
      return ids.map((id) => Number(id.slice(4)));
    };
    expect(await all({ sort: "active" })).toEqual([2, 4, 5, 1, 7, 0, 3, 6]);
    expect(await all({ sort: "cleared" })).toEqual([0, 3, 6, 7, 1, 2, 4, 5]);
    expect(await all({ sort: "active", state: "resolved" })).toEqual([
      1, 7, 0, 3, 6,
    ]);
    expect(await all({ state: "resolved" })).toEqual([0, 1, 3, 7, 6]);
    expect(await all({ sort: "active", text: "commented" })).toEqual([
      4, 5, 0, 3,
    ]);
  });

  it("never lists someone else's, even when asked for by name", async () => {
    await insertRows(2, (n) => (n === 0 ? { recipient: other } : {}));
    expect((await list({ recipients: ["user:u_other"] })).ids).toEqual([]);
    expect(
      (await list({ recipients: ["user:u_other", "user:u_me"] })).ids,
    ).toEqual(["ntf_1"]);
  });

  it("shows one row per kind of news about a draft unless repeats are asked for", async () => {
    const entity = { type: "feature" as const, id: "feat_same", version: 1 };
    await insertRows(3, () => ({ entity }));
    expect((await list({ repeats: false })).ids).toEqual(["ntf_0"]);
    expect((await list()).ids).toHaveLength(3);
  });

  it("gives a draft's status only to someone who can still read it", async () => {
    await mongoose.connection.collection("features").insertOne({
      id: "feat_0",
      organization: ORG_ID,
      project: "prj_a",
      version: 1,
      valueType: "boolean",
      defaultValue: "false",
    });
    await mongoose.connection.collection("featurerevisions").insertOne({
      organization: ORG_ID,
      featureId: "feat_0",
      version: 1,
      status: "approved",
    });
    await insertRows(1, () => ({}));
    const stateFor = async (ctx: ReqContextClass) =>
      (await notificationsFor({}, ctx)).notifications[0].state;
    expect(await stateFor(context())).toBe("approved");
    expect(await stateFor(context({ role: "noaccess", teams: [] }))).toBe(null);
  });
});
