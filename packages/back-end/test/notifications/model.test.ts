import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import {
  toRecipient,
  type NotificationInterface,
  type NotificationRecipient,
} from "shared/validators";
import type { TeamInterface } from "shared/types/team";
import { ReqContextClass } from "back-end/src/services/context";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import {
  NOTIFICATION_FOLD_INDEX,
  type RowDraft,
} from "back-end/src/models/NotificationModel";
import { getCollection } from "back-end/src/util/mongo.util";
import {
  getCachedBadge,
  isUnread,
  setCachedBadge,
} from "back-end/src/notifications/center";
import { ORG, entity, guy, platform, row, sam } from "./fixtures";

let mongo: MongoMemoryServer;
const members = [
  { id: "u_guy", role: "admin", teams: ["team_platform"] },
  { id: "u_sam", role: "admin", teams: ["team_platform"] },
  { id: "u_ana", role: "admin", teams: ["team_other"] },
];
const teams = [
  { id: "team_platform", name: "Platform" },
  { id: "team_other", name: "Other" },
] as unknown as TeamInterface[];
const INFO = ["reviews.commented", "reviews.verdict"];

const notificationsFor = (userId: string) =>
  new ReqContextClass({
    org: {
      id: ORG,
      name: "Org",
      ownerEmail: "admin@example.com",
      url: "",
      dateCreated: new Date(),
      members,
    },
    user: { id: userId, email: `${userId}@example.com` },
    auditUser: { id: userId, email: `${userId}@example.com`, name: userId },
    teams,
  }).models.notifications;

const collection = () => getCollection("notifications");
const doc = (id: string) => collection().findOne({ id });

async function insert(
  id: string,
  recipient: NotificationRecipient,
  over: Partial<NotificationInterface> = {},
) {
  const r = row({
    id,
    recipient: toRecipient(recipient),
    type: "reviews.commented",
    commentId: `c_${id}`,
    dateCreated: new Date(Date.now() - 1000),
    dateUpdated: new Date(Date.now() - 1000),
    ...over,
  });
  await collection().insertOne({ ...r });
  return r;
}

const draft = (
  recipient: NotificationRecipient,
  eventId: string,
  eventDate: Date = new Date(),
): RowDraft => ({
  recipient,
  type: "reviews.requested",
  entity,
  commentId: null,
  eventId,
  eventDate,
});

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  notificationsFor("u_guy");
  await waitForIndexes();
}, 30000);
afterAll(async () => {
  await waitForIndexes();
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  await collection().deleteMany({});
});

test("toRecipient always writes type first", () => {
  const user = toRecipient({ userId: "u_1", type: "user" } as typeof guy);
  const team = toRecipient({
    teamId: "t_1",
    type: "team",
  } as typeof platform);
  expect(Object.keys(user)).toEqual(["type", "userId"]);
  expect(Object.keys(team)).toEqual(["type", "teamId"]);
});

test("a fold keeps one open row per recipient, type, entity and comment", async () => {
  const model = notificationsFor("u_guy");
  const reordered = { userId: "u_guy", type: "user" } as typeof guy;
  await model.dangerousFold([draft(guy, "event-1")], new Date(Date.now() - 5));
  await model.markRead((await collection().findOne({}))?.id ?? "", INFO);
  await model.dangerousFold([draft(reordered, "event-2")], new Date());

  const rows = await collection().find({}).toArray();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ eventId: "event-2", readBy: [], open: true });
  expect(Object.keys(rows[0].recipient)).toEqual(["type", "userId"]);

  // A closed row leaves room for a new open one.
  await model.dangerousClose({ id: rows[0].id }, new Date());
  await model.dangerousFold([draft(guy, "event-3")], new Date());
  expect(await collection().countDocuments({})).toBe(2);
});

test("the fold index is unique on open rows only", async () => {
  const indexes = await collection().indexes();
  expect(indexes.find((i) => i.name === NOTIFICATION_FOLD_INDEX)).toMatchObject(
    {
      key: { organization: 1, recipient: 1, type: 1, entity: 1, commentId: 1 },
      unique: true,
      partialFilterExpression: { open: true },
    },
  );
  await insert("ntf_a", guy, { commentId: "c1" });
  await expect(insert("ntf_b", guy, { commentId: "c1" })).rejects.toThrow(
    /duplicate key/,
  );
  await insert("ntf_c", guy, { commentId: "c1", open: false });
  expect(indexes.find((i) => i.expireAfterSeconds !== undefined)?.key).toEqual({
    dateCreated: 1,
  });
});

test("my notifications are mine and my teams', newest first", async () => {
  await insert("ntf_mine", guy, { dateCreated: new Date(Date.now() - 3000) });
  await insert("ntf_team", platform);
  await insert("ntf_other", { type: "team", teamId: "team_other" });
  await insert("ntf_sam", sam);

  const page = await notificationsFor("u_guy").getPage({
    cursor: null,
    limit: 10,
  });
  expect(page.map((r) => r.id)).toEqual(["ntf_team", "ntf_mine"]);
  const next = await notificationsFor("u_guy").getPage({
    cursor: { dateCreated: page[0].dateCreated, id: page[0].id },
    limit: 10,
  });
  expect(next.map((r) => r.id)).toEqual(["ntf_mine"]);
});

test("a team row one member read stays unread for the other members", async () => {
  await insert("ntf_t", platform);

  expect(await notificationsFor("u_guy").markRead("ntf_t", INFO)).toBe(true);
  const [forGuy] = await notificationsFor("u_guy").getPage({
    cursor: null,
    limit: 10,
  });
  const [forSam] = await notificationsFor("u_sam").getPage({
    cursor: null,
    limit: 10,
  });
  expect(isUnread(forGuy, "u_guy")).toBe(false);
  expect(isUnread(forSam, "u_sam")).toBe(true);
  // Reading a shared row never closes it for the rest of the team.
  expect(await doc("ntf_t")).toMatchObject({ readBy: ["u_guy"], open: true });
});

test("reading is idempotent and limited to rows addressed to me", async () => {
  await insert("ntf_t", platform);
  await insert("ntf_sam", sam);

  expect(await notificationsFor("u_ana").markRead("ntf_t", INFO)).toBe(false);
  expect(await notificationsFor("u_guy").markRead("ntf_sam", INFO)).toBe(false);
  expect(await notificationsFor("u_guy").markRead("ntf_t", INFO)).toBe(true);
  expect(await notificationsFor("u_guy").markRead("ntf_t", INFO)).toBe(false);
  expect((await doc("ntf_t"))?.readBy).toEqual(["u_guy"]);
  expect((await doc("ntf_sam"))?.readBy).toEqual([]);
});

test("reading my own info row closes it; my own ask stays open", async () => {
  await insert("ntf_info", guy);
  await insert("ntf_ask", guy, { type: "reviews.requested", commentId: null });

  await notificationsFor("u_guy").markRead("ntf_info", INFO);
  await notificationsFor("u_guy").markRead("ntf_ask", INFO);
  expect(await doc("ntf_info")).toMatchObject({
    readBy: ["u_guy"],
    open: false,
  });
  expect(await doc("ntf_ask")).toMatchObject({
    readBy: ["u_guy"],
    open: true,
  });
});

test("mark all reads my user and team rows, and nothing of anyone else's", async () => {
  await insert("ntf_mine", guy);
  await insert("ntf_ask", guy, { type: "reviews.requested", commentId: null });
  await insert("ntf_team", platform);
  await insert("ntf_other", { type: "team", teamId: "team_other" });
  await insert("ntf_sam", sam);
  await insert("ntf_later", platform, {
    dateCreated: new Date(Date.now() + 60_000),
  });

  await notificationsFor("u_guy").markAllRead(new Date(), INFO);

  expect(await doc("ntf_mine")).toMatchObject({
    readBy: ["u_guy"],
    open: false,
  });
  expect(await doc("ntf_ask")).toMatchObject({
    readBy: ["u_guy"],
    open: true,
  });
  expect(await doc("ntf_team")).toMatchObject({
    readBy: ["u_guy"],
    open: true,
  });
  expect((await doc("ntf_other"))?.readBy).toEqual([]);
  expect((await doc("ntf_sam"))?.readBy).toEqual([]);
  // A row that lands after the click is not swept up by it.
  expect((await doc("ntf_later"))?.readBy).toEqual([]);
});

test("the badge walks my open asks", async () => {
  await insert("ntf_ask", guy, { type: "reviews.requested", commentId: null });
  await insert("ntf_team_ask", platform, {
    type: "reviews.requested",
    commentId: null,
  });
  await insert("ntf_closed", guy, {
    type: "mentions.created",
    open: false,
  });
  await insert("ntf_info", guy);
  await insert("ntf_sam", sam, { type: "reviews.requested", commentId: null });

  const open = await notificationsFor("u_guy").getOpenRows(
    ["reviews.requested", "mentions.created"],
    10,
  );
  expect(open.map((r) => r.id).sort()).toEqual(["ntf_ask", "ntf_team_ask"]);
});

test("finds my rows like a page's team rows, and comments that mentioned me", async () => {
  await insert("ntf_mine", guy, { type: "reviews.requested", commentId: null });
  await insert("ntf_mention", guy, {
    type: "mentions.created",
    commentId: "c9",
  });
  await insert("ntf_sams", sam, { type: "mentions.created", commentId: "c8" });
  const model = notificationsFor("u_guy");

  expect(
    await model.myRowsLike([
      { type: "reviews.requested", entity, commentId: null },
    ]),
  ).toEqual([
    {
      recipient: guy,
      type: "reviews.requested",
      entity,
      commentId: null,
      open: true,
    },
  ]);
  expect([...(await model.myMentionedCommentIds(["c8", "c9"]))]).toEqual([
    "c9",
  ]);
});

test("reopen leaves a recipient's newer open row standing", async () => {
  const model = notificationsFor("u_guy");
  await insert("ntf_old", guy, {
    type: "reviews.requested",
    commentId: null,
    open: false,
    resolvedAt: new Date(),
  });
  await insert("ntf_new", guy, { type: "reviews.requested", commentId: null });
  expect(await model.dangerousReopen(["ntf_old"], new Date())).toBe(0);
  await model.dangerousRemove({ id: "ntf_new" });
  expect(await model.dangerousReopen(["ntf_old"], new Date())).toBe(1);
  expect(await doc("ntf_old")).toMatchObject({ open: true, resolvedAt: null });
});

test("an older event never folds over the event a row shows", async () => {
  const model = notificationsFor("u_guy");
  const older = new Date(Date.now() - 60_000);
  const newer = new Date(Date.now() - 30_000);
  await model.dangerousFold([draft(guy, "event-new", newer)], newer);
  await model.markRead((await collection().findOne({}))?.id ?? "", INFO);
  const before = await collection().findOne({});

  await model.dangerousFold([draft(guy, "event-old", older)], new Date());
  expect(await collection().find({}).toArray()).toEqual([before]);

  // A comment edit points rows at itself only when it is not older either.
  await model.dangerousPointAt(
    { id: before?.id },
    { id: "event-old", date: older },
    new Date(),
  );
  expect(await doc(before?.id ?? "")).toMatchObject({ eventId: "event-new" });
});

test("every pipeline write drops the org's cached badges", async () => {
  const model = notificationsFor("u_guy");
  const cached = () => [
    getCachedBadge(ORG, "u_guy"),
    getCachedBadge(ORG, "u_sam"),
    getCachedBadge("org_other", "u_guy"),
  ];
  const seed = () => {
    setCachedBadge(ORG, "u_guy", 1);
    setCachedBadge(ORG, "u_sam", 2);
    setCachedBadge("org_other", "u_guy", 3);
  };

  seed();
  await model.dangerousFold([draft(platform, "event-1")], new Date());
  expect(cached()).toEqual([null, null, 3]);
  const id = (await collection().findOne({}))?.id ?? "";

  seed();
  await model.dangerousClose({ id }, new Date());
  expect(cached()).toEqual([null, null, 3]);

  seed();
  await model.dangerousReopen([id], new Date());
  expect(cached()).toEqual([null, null, 3]);

  seed();
  await model.dangerousPointAt(
    { id },
    { id: "event-2", date: new Date() },
    new Date(),
  );
  expect(cached()).toEqual([null, null, 3]);

  seed();
  await model.dangerousRemove({ id });
  expect(cached()).toEqual([null, null, 3]);

  // A write that changes nothing keeps the cache.
  seed();
  await model.dangerousClose({ id: "ntf_missing" }, new Date());
  expect(cached()).toEqual([1, 2, 3]);
});
