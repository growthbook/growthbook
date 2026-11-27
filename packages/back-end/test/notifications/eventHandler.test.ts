import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { EventInterface } from "shared/types/events/event";
import type { TeamInterface } from "shared/types/team";
import { ReqContextClass } from "back-end/src/services/context";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { getCollection } from "back-end/src/util/mongo.util";
import {
  handleRevisionEvent,
  notificationsEventHandler,
} from "back-end/src/notifications/eventHandler";
import { toRevisionEvent } from "back-end/src/notifications/revisionEvent";
import { loadRowEvents, renderRow } from "back-end/src/notifications/hydrate";
import { route } from "back-end/src/notifications/pipeline";
import { getDefinition } from "back-end/src/notifications/registry";
import {
  ORG,
  ana,
  featurePayload,
  guy,
  platform,
  storedEvent,
} from "./fixtures";

// The notification-center flag as the handler reads it; every other flag
// keeps its fallback, as it does with no GrowthBook client.
let mockCenterOn = false;
jest.mock("back-end/src/services/growthbook", () => ({
  ...jest.requireActual("back-end/src/services/growthbook"),
  getBackendFeatureValue: (key: string, fallback: unknown) =>
    key === "notification-center" ? mockCenterOn : fallback,
}));

let mongo: MongoMemoryServer;
const members = [
  { id: "u_priya", role: "admin", teams: [] },
  { id: "u_guy", role: "admin", teams: ["team_platform"] },
  { id: "u_ana", role: "admin", teams: [] },
];
const teams = [{ id: "team_platform", name: "Platform" }] as TeamInterface[];
const newContext = () =>
  new ReqContextClass({
    org: {
      id: ORG,
      name: "Org",
      ownerEmail: "admin@example.com",
      url: "",
      dateCreated: new Date(),
      members,
    },
    user: { id: "u_priya", email: "p@example.com" },
    auditUser: { id: "u_priya", email: "p@example.com", name: "Priya" },
    teams,
  });
let context: ReturnType<typeof newContext>;

const BODY = "Look [@Ana](mention:user/u_ana)";
const reviewer = (id: string) => ({ type: "dashboard", id });

// Stores the event, as createEvent would, and runs the handler on it.
async function emit(event: EventInterface) {
  await getCollection("events").insertOne({ ...event });
  const parsed = toRevisionEvent(event);
  if (!parsed) throw new Error(`invalid event ${event.data.event}`);
  await handleRevisionEvent(context, parsed);
  return event;
}

const requested = () =>
  storedEvent(
    "reviewRequested",
    featurePayload({ reviewComment: "Ready for a look" }),
  );
const commented = (actor: string, body: string, id = "c1") =>
  storedEvent(
    "commented",
    featurePayload({
      reviewer: reviewer(actor),
      reviewComment: body,
      commentId: id,
      mentionedUserIds: body.includes("u_ana") ? ["u_ana"] : [],
    }),
    { actor },
  );

const rows = () => getCollection("notifications").find({}).toArray();
const sends = () =>
  getCollection("agendaJobs").countDocuments({ name: "notificationSend" });
const find = (userOrTeam: string, type: string) =>
  getCollection("notifications").findOne({
    recipient: userOrTeam.startsWith("team_")
      ? { type: "team", teamId: userOrTeam }
      : { type: "user", userId: userOrTeam },
    type,
  });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  context = newContext();
  await waitForIndexes();
}, 30000);
afterAll(async () => {
  await waitForIndexes();
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  await getCollection("notifications").deleteMany({});
  await getCollection("agendaJobs").deleteMany({});
  await getCollection("events").deleteMany({});
});

describe("behind the notification-center flag", () => {
  const handle = async () => {
    const event = requested();
    await getCollection("events").insertOne({ ...event });
    await notificationsEventHandler(event, context);
  };
  afterEach(() => {
    mockCenterOn = false;
  });

  test("off: an event writes no rows and queues no sends", async () => {
    await handle();
    expect(await rows()).toHaveLength(0);
    expect(await sends()).toBe(0);
  });

  test("on: the same event writes its rows and queues its sends", async () => {
    mockCenterOn = true;
    await handle();
    expect(await rows()).toHaveLength(2);
    expect(await sends()).toBeGreaterThan(0);
  });
});

test("the same event twice writes the same rows and sends", async () => {
  const event = await emit(requested());
  const first = await rows();
  expect(first.map((r) => r.recipient)).toEqual(
    expect.arrayContaining([guy, platform]),
  );
  expect(first).toHaveLength(2);
  expect(first.every((r) => r.eventId === event.id)).toBe(true);
  const sent = await sends();
  expect(sent).toBeGreaterThan(0);

  await handleRevisionEvent(context, toRevisionEvent(event)!);
  // Not folded again: the retry left each row exactly as the first run did.
  expect(await rows()).toEqual(first);
  expect(await sends()).toBe(sent);
});

test("a second event folds into the open row and makes it unread", async () => {
  await emit(requested());
  await getCollection("notifications").updateMany(
    {},
    { $set: { readBy: ["u_guy"] } },
  );
  const again = await emit(requested());
  const all = await rows();
  expect(all).toHaveLength(2);
  expect(all.every((r) => r.eventId === again.id && !r.readBy.length)).toBe(
    true,
  );
});

test("a verdict closes the reviewer's and fulfilled team's asks and tells the author", async () => {
  await emit(requested());
  await emit(
    storedEvent(
      "approved",
      featurePayload({
        reviewer: reviewer("u_guy"),
        reviewComment: null,
        fulfilledTeamIds: ["team_platform"],
      }),
      { actor: "u_guy" },
    ),
  );
  expect(await find("u_guy", "reviews.requested")).toMatchObject({
    open: false,
  });
  expect(await find("team_platform", "reviews.requested")).toMatchObject({
    open: false,
  });
  expect(await find("u_priya", "reviews.verdict")).toMatchObject({
    open: true,
  });
});

test("a second verdict folds into the author's one verdict row", async () => {
  const verdict = (review: "approved" | "changesRequested", note: string) =>
    storedEvent(
      review,
      featurePayload({
        reviewer: reviewer("u_guy"),
        reviewComment: note,
        commentId: `c_${note}`,
      }),
      { actor: "u_guy" },
    );
  await emit(verdict("changesRequested", "fix it"));
  await getCollection("notifications").updateMany(
    {},
    { $set: { readBy: ["u_priya"] } },
  );
  const second = await emit(verdict("approved", "lgtm"));
  const rows = await context.models.notifications.dangerousFind({
    type: "reviews.verdict",
  });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    commentId: null,
    eventId: second.id,
    readBy: [],
    open: true,
  });
});

test("an event stored without rules still produces rows", async () => {
  const { rules, ...object } = featurePayload({ reviewComment: null });
  expect(rules).toBeDefined();
  await emit(storedEvent("reviewRequested", object));
  expect(await rows()).toHaveLength(2);
});

test("reviewers changed: asks again, asks someone new, withdraws an ask", async () => {
  await emit(requested());
  await emit(
    storedEvent(
      "approved",
      featurePayload({ reviewer: reviewer("u_guy"), reviewComment: null }),
      { actor: "u_guy" },
    ),
  );
  const change = await emit(
    storedEvent(
      "reviewersChanged",
      featurePayload({
        requestedReviewers: [guy, ana],
        added: [ana],
        removed: [platform],
        reRequested: [guy],
      }),
    ),
  );
  const asks = await context.models.notifications.dangerousFind({
    type: "reviews.requested",
    open: true,
  });
  expect(asks.map((r) => r.recipient)).toEqual(
    expect.arrayContaining([guy, ana]),
  );
  expect(asks).toHaveLength(2);
  expect(asks.every((r) => r.eventId === change.id)).toBe(true);
  expect(await find("team_platform", "reviews.requested")).toMatchObject({
    open: false,
  });

  // The bell says "again" to Guy only, from the reviewersChanged event.
  const events = await loadRowEvents(context, asks);
  const hydrated = new Map([
    ["feature:feat_x@5", { name: "feat_x", exists: true, canView: true }],
  ]);
  const suffixes = Object.fromEntries(
    asks.map((a) => [
      a.recipient.type === "user" ? a.recipient.userId : a.recipient.teamId,
      renderRow(a, events.get(a.eventId) ?? null, hydrated).rendered.sentence
        ?.suffix ?? null,
    ]),
  );
  expect(suffixes).toEqual({ u_guy: "again", u_ana: null });

  await emit(storedEvent("published", featurePayload({ status: "published" })));
  expect(
    await getCollection("notifications").countDocuments({
      type: { $in: ["reviews.requested", "reviews.verdict"] },
      open: true,
    }),
  ).toBe(0);
});

test("comments: a mention asks, an edit tells new names, a delete removes rows", async () => {
  await emit(commented("u_guy", BODY));
  expect(await find("u_ana", "mentions.created")).toMatchObject({
    commentId: "c1",
    open: true,
  });
  expect(await find("u_priya", "reviews.commented")).toMatchObject({
    commentId: "c1",
  });

  const edited = `${BODY} and [@Priya](mention:user/u_priya)`;
  const edit = await emit(
    storedEvent(
      "commentEdited",
      featurePayload({
        commentId: "c1",
        mentionedUserIds: ["u_ana", "u_priya"],
        previousComment: BODY,
        reviewComment: edited,
      }),
      { actor: "u_guy" },
    ),
  );
  // Ana's row now points at the edit, without a second ask; Priya is newly asked.
  expect(
    await getCollection("notifications").countDocuments({
      type: "mentions.created",
      "recipient.userId": "u_ana",
    }),
  ).toBe(1);
  expect(await find("u_ana", "mentions.created")).toMatchObject({
    eventId: edit.id,
  });
  expect(await find("u_priya", "mentions.created")).toMatchObject({
    commentId: "c1",
    eventId: edit.id,
  });

  await emit(
    storedEvent(
      "commentDeleted",
      featurePayload({ commentId: "c1", reviewComment: edited }),
      { actor: "u_guy" },
    ),
  );
  expect(await rows()).toEqual([]);
});

test("an edited comment shows the old text until the edit event folds in", async () => {
  await emit(commented("u_guy", BODY));
  const hydrated = new Map([
    ["feature:feat_x@5", { name: "feat_x", exists: true, canView: true }],
  ]);
  const detailFor = async () => {
    const r = await context.models.notifications.dangerousFind({
      type: "mentions.created",
    });
    const events = await loadRowEvents(context, r);
    return renderRow(r[0], events.get(r[0].eventId) ?? null, hydrated).rendered
      .detail;
  };
  expect(await detailFor()).toBe(BODY);

  const edit = storedEvent(
    "commentEdited",
    featurePayload({
      commentId: "c1",
      mentionedUserIds: ["u_ana"],
      previousComment: BODY,
      reviewComment: "Look again [@Ana](mention:user/u_ana)",
    }),
    { actor: "u_guy" },
  );
  // Saved but not yet handled: the row still points at the original comment.
  await getCollection("events").insertOne({ ...edit });
  expect(await detailFor()).toBe(BODY);

  await handleRevisionEvent(context, toRevisionEvent(edit)!);
  expect(await detailFor()).toBe("Look again [@Ana](mention:user/u_ana)");

  // A row whose event is gone renders without detail.
  await getCollection("events").deleteMany({});
  expect(await detailFor()).toBe(null);
});

// Stored at a fixed time, so replays can be ordered.
const at = (event: EventInterface, minutesAgo: number) => ({
  ...event,
  dateCreated: new Date(Date.now() - minutesAgo * 60_000),
});
const replay = (event: EventInterface) =>
  handleRevisionEvent(context, toRevisionEvent(event)!);

test("replaying an older event after a newer fold changes nothing", async () => {
  const older = await emit(at(requested(), 10));
  const newer = await emit(at(requested(), 5));
  await getCollection("notifications").updateMany(
    {},
    { $set: { readBy: ["u_guy"] } },
  );
  const before = await rows();
  const sent = await sends();
  expect(before.every((r) => r.eventId === newer.id)).toBe(true);

  await replay(older);
  expect(await rows()).toEqual(before);
  expect(await sends()).toBe(sent);
});

test("replaying an older event after a newer fold was read and closed adds nothing", async () => {
  const verdict = (note: string, minutesAgo: number) =>
    at(
      storedEvent(
        "approved",
        featurePayload({ reviewer: reviewer("u_guy"), reviewComment: note }),
        { actor: "u_guy" },
      ),
      minutesAgo,
    );
  const older = await emit(verdict("first", 10));
  await emit(verdict("second", 5));
  const [author] = await context.models.notifications.dangerousFind({
    type: "reviews.verdict",
  });
  // Reading their own info row closes it.
  await context.models.notifications.markRead(author.id, ["reviews.verdict"]);
  expect(await find("u_priya", "reviews.verdict")).toMatchObject({
    open: false,
  });
  const before = await rows();
  const sent = await sends();

  await replay(older);
  expect(await rows()).toEqual(before);
  expect(await sends()).toBe(sent);
});

test("one push per person, channel and event, whichever row it lands on", async () => {
  const event = await emit(requested());
  const sent = await sends();
  expect(sent).toBeGreaterThan(0);
  const def = getDefinition("reviews.requested")!;
  const asks = await context.models.notifications.dangerousFind({
    type: "reviews.requested",
  });
  await route(
    context,
    def,
    toRevisionEvent(event)!,
    asks.map((r) => ({ ...r, id: `${r.id}_other` })),
  );
  expect(await sends()).toBe(sent);
});

test("an edit that mentions a commenter's recipient replaces their comment row", async () => {
  await emit(commented("u_guy", "Looks fine"));
  expect(await find("u_priya", "reviews.commented")).toMatchObject({
    commentId: "c1",
  });

  await emit(
    storedEvent(
      "commentEdited",
      featurePayload({
        commentId: "c1",
        mentionedUserIds: ["u_priya"],
        previousComment: "Looks fine",
        reviewComment: "Looks fine [@Priya](mention:user/u_priya)",
      }),
      { actor: "u_guy" },
    ),
  );
  expect(await find("u_priya", "reviews.commented")).toBe(null);
  expect(await find("u_priya", "mentions.created")).toMatchObject({
    commentId: "c1",
    open: true,
  });
  // Everyone else keeps their comment row.
  expect(await find("team_platform", "reviews.commented")).toMatchObject({
    commentId: "c1",
  });
});
