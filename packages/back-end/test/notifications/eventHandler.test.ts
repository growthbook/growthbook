import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
// The package's runtime entry exports Agenda alone; jobs are built from this.
import { Job } from "agenda/dist/job";
import type { EventInterface } from "shared/types/events/event";
import type { TeamInterface } from "shared/types/team";
import type { ReviewerRef } from "shared/validators";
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
import { refKey } from "back-end/src/notifications/entities";
import { featureFactory } from "back-end/src/notifications/factories/feature";
import { slackDmChannel } from "back-end/src/notifications/channels/slackDm";
import { runSendJob } from "back-end/src/notifications/job";
import type { NotificationSendJobData } from "back-end/src/notifications/pipeline";
import type { Hydrated } from "back-end/src/notifications/types";
import { countSend } from "back-end/src/notifications/metrics";
import {
  getCachedBadge,
  setCachedBadge,
} from "back-end/src/notifications/center";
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
// What a send job records about its outcome.
jest.mock("back-end/src/notifications/metrics", () => ({
  ...jest.requireActual("back-end/src/notifications/metrics"),
  countSend: jest.fn(),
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

test("a send that fails to queue fails the event; the retry queues only the rest", async () => {
  const event = requested();
  await getCollection("events").insertOne({ ...event });
  const save = jest
    .spyOn(Job.prototype, "save")
    .mockRejectedValueOnce(new Error("queue down"));
  await expect(
    handleRevisionEvent(context, toRevisionEvent(event)!),
  ).rejects.toThrow("queue down");
  const queued = await sends();
  save.mockRestore();

  await handleRevisionEvent(context, toRevisionEvent(event)!);
  expect(await sends()).toBe(queued + 1);
  await handleRevisionEvent(context, toRevisionEvent(event)!);
  expect(await sends()).toBe(queued + 1);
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

test("each kind of row write drops the org's cached badges, and no other org's", async () => {
  const cached = () => [
    getCachedBadge(ORG, "u_guy"),
    getCachedBadge("org_other", "u_guy"),
  ];
  const after = async (event: EventInterface) => {
    setCachedBadge(ORG, "u_guy", 1);
    setCachedBadge("org_other", "u_guy", 3);
    await emit(event);
    return cached();
  };
  // Writes and folds rows.
  expect(await after(requested())).toEqual([null, 3]);
  expect(await after(commented("u_guy", BODY))).toEqual([null, 3]);
  // Only closes: the removed team's ask.
  expect(
    await after(
      storedEvent(
        "reviewersChanged",
        featurePayload({ added: [], removed: [platform], reRequested: [] }),
      ),
    ),
  ).toEqual([null, 3]);
  // Only points the comment's rows at the edit.
  expect(
    await after(
      storedEvent(
        "commentEdited",
        featurePayload({
          commentId: "c1",
          mentionedUserIds: ["u_ana"],
          previousComment: BODY,
          reviewComment: `${BODY}!`,
        }),
        { actor: "u_guy" },
      ),
    ),
  ).toEqual([null, 3]);
  // Only removes the comment's rows.
  expect(
    await after(
      storedEvent(
        "commentDeleted",
        featurePayload({ commentId: "c1", reviewComment: BODY }),
        { actor: "u_guy" },
      ),
    ),
  ).toEqual([null, 3]);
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

test("an edit of the note a verdict row shows updates it; an older note's edit does not", async () => {
  const verdictBy = (
    actor: string,
    review: "approved" | "changesRequested",
    note: string,
  ) =>
    storedEvent(
      review,
      featurePayload({
        reviewer: reviewer(actor),
        reviewComment: note,
        commentId: `c_${actor}`,
      }),
      { actor },
    );
  const editBy = (actor: string, before: string, after: string) =>
    storedEvent(
      "commentEdited",
      featurePayload({
        reviewer: reviewer(actor),
        commentId: `c_${actor}`,
        previousComment: before,
        reviewComment: after,
      }),
      { actor },
    );
  const authorRow = async () =>
    (
      await context.models.notifications.dangerousFind({
        type: "reviews.verdict",
        recipient: { type: "user", userId: "u_priya" },
      })
    )[0];

  await emit(verdictBy("u_guy", "approved", "lgtm"));
  const edit = await emit(editBy("u_guy", "lgtm", "lgtm, ship it"));
  expect(await authorRow()).toMatchObject({ eventId: edit.id, open: true });

  const later = await emit(verdictBy("u_ana", "changesRequested", "wait"));
  await emit(editBy("u_guy", "lgtm, ship it", "lgtm!"));
  expect((await authorRow()).eventId).toBe(later.id);
});

// Events for one draft can be handled out of order: concurrent jobs, or a
// failed event retried minutes later. The result must not depend on it.
describe("events handled out of order", () => {
  const verdictBy = (actor: string, minutesAgo: number) =>
    at(
      storedEvent(
        "approved",
        featurePayload({ reviewer: reviewer(actor), reviewComment: null }),
        { actor },
      ),
      minutesAgo,
    );
  const retractBy = (actor: string, minutesAgo: number) =>
    at(
      storedEvent(
        "reviewRetracted",
        featurePayload({ reviewer: reviewer(actor) }),
        { actor },
      ),
      minutesAgo,
    );
  const reRequest = (ref: ReviewerRef, minutesAgo: number) =>
    at(
      storedEvent(
        "reviewersChanged",
        featurePayload({ added: [], removed: [], reRequested: [ref] }),
      ),
      minutesAgo,
    );
  const guyAsks = () =>
    getCollection("notifications")
      .find({ type: "reviews.requested", "recipient.userId": "u_guy" })
      .toArray();

  // reopen() reads the live draft; it is not in this database.
  beforeEach(() => {
    jest
      .spyOn(featureFactory, "loadMany")
      .mockImplementation(async (ctx, refs) => {
        return new Map(
          refs.map((ref) => [
            refKey(ref),
            {
              name: "feat_x",
              exists: true,
              canView: true,
              status: "pending-review",
              fulfilledTeams: [],
            },
          ]),
        );
      });
  });
  afterEach(() => jest.restoreAllMocks());

  test("an older verdict does not close the ask a newer re-request opened", async () => {
    await emit(at(requested(), 10));
    const approved = verdictBy("u_guy", 8);
    const again = await emit(reRequest(guy, 6));
    await emit(approved);
    const asks = await guyAsks();
    expect(asks.filter((r) => r.open)).toHaveLength(1);
    expect(asks.find((r) => r.open)?.eventId).toBe(again.id);
  });

  test("a verdict handled after its withdrawal does not close the ask", async () => {
    await emit(at(requested(), 10));
    const approved = verdictBy("u_guy", 8);
    await emit(retractBy("u_guy", 6));
    await emit(approved);
    expect((await guyAsks()).filter((r) => r.open)).toHaveLength(1);
  });

  test("a withdrawal handled after a newer verdict does not reopen the ask", async () => {
    await emit(at(requested(), 10));
    await emit(verdictBy("u_guy", 8));
    const retracted = retractBy("u_guy", 6);
    await emit(verdictBy("u_guy", 4));
    await emit(retracted);
    expect((await guyAsks()).filter((r) => r.open)).toHaveLength(0);
  });

  test("a re-request handled after a newer verdict does not open an ask", async () => {
    await emit(at(requested(), 10));
    await emit(verdictBy("u_guy", 8));
    const again = reRequest(guy, 6);
    await emit(verdictBy("u_guy", 4));
    await emit(again);
    expect((await guyAsks()).filter((r) => r.open)).toHaveLength(0);
  });

  test("in order, a withdrawal reopens the ask its verdict closed", async () => {
    await emit(at(requested(), 10));
    await emit(verdictBy("u_guy", 8));
    expect((await guyAsks()).filter((r) => r.open)).toHaveLength(0);
    await emit(retractBy("u_guy", 6));
    expect((await guyAsks()).filter((r) => r.open)).toHaveLength(1);
  });

  test("a re-request handled after a withdrawal still folds in and pushes", async () => {
    await emit(at(requested(), 10));
    const approved = verdictBy("u_guy", 8);
    const again = reRequest(guy, 6);
    await emit(retractBy("u_guy", 4));
    await emit(approved);
    await emit(again);
    const open = (await guyAsks()).filter((r) => r.open);
    expect(open).toHaveLength(1);
    expect(open[0].eventId).toBe(again.id);
    expect(
      await getCollection("agendaJobs").countDocuments({
        name: "notificationSend",
        "data.userId": "u_guy",
        "data.eventId": again.id,
      }),
    ).toBe(1);
  });

  const anaMention = () => find("u_ana", "mentions.created");
  const editAnaComment = (minutesAgo: number) =>
    at(
      storedEvent(
        "commentEdited",
        featurePayload({
          commentId: "c1",
          mentionedUserIds: ["u_ana"],
          previousComment: BODY,
          reviewComment: "Look again [@Ana](mention:user/u_ana)",
        }),
        { actor: "u_guy" },
      ),
      minutesAgo,
    );

  test("an edit handled before an older verdict does not keep the mention open", async () => {
    await emit(at(commented("u_guy", BODY), 10));
    const anaApproved = verdictBy("u_ana", 6);
    const edit = await emit(editAnaComment(4));
    await emit(anaApproved);
    expect(await anaMention()).toMatchObject({
      open: false,
      eventId: edit.id,
    });
  });

  test("a comment handled after its delete writes no rows and queues no sends", async () => {
    const comment = at(commented("u_guy", BODY), 6);
    const edit = editAnaComment(4);
    await emit(
      at(
        storedEvent(
          "commentDeleted",
          featurePayload({ commentId: "c1", reviewComment: BODY }),
          { actor: "u_guy" },
        ),
        2,
      ),
    );
    await emit(edit);
    await emit(comment);
    expect(
      await getCollection("notifications").countDocuments({ commentId: "c1" }),
    ).toBe(0);
    expect(await sends()).toBe(0);
  });

  test("a newer delete of another comment does not stop a late comment", async () => {
    const comment = at(commented("u_guy", BODY), 6);
    await emit(
      at(
        storedEvent(
          "commentDeleted",
          featurePayload({ commentId: "c2", reviewComment: "Other" }),
          { actor: "u_guy" },
        ),
        2,
      ),
    );
    await emit(comment);
    expect(await anaMention()).toMatchObject({ commentId: "c1", open: true });
    expect(await sends()).toBeGreaterThan(0);
  });

  test("a close handled before an older edit still shows the edit", async () => {
    await emit(at(commented("u_guy", BODY), 10));
    const edit = editAnaComment(6);
    await emit(
      at(storedEvent("published", featurePayload({ status: "published" })), 4),
    );
    await emit(edit);
    expect(await anaMention()).toMatchObject({
      open: false,
      eventId: edit.id,
    });
  });
});

// A send is queued when its event is handled and goes out later, possibly
// after a retry. It goes out only if it is still wanted then.
describe("send jobs", () => {
  const live: Hydrated = {
    name: "feat_x",
    exists: true,
    canView: true,
    status: "pending-review",
    fulfilledTeams: [],
  };
  const delivered: { userId: string; title: string; detail: string | null }[] =
    [];
  const queued = async (userId: string) =>
    (
      await getCollection("agendaJobs")
        .find({ name: "notificationSend", "data.userId": userId })
        .sort({ _id: 1 })
        .toArray()
    ).map((j) => j.data as NotificationSendJobData);
  const jobOf = (data: NotificationSendJobData) => ({
    attrs: { data, nextRunAt: null as Date | null },
    save: jest.fn(async () => undefined),
  });
  const send = (data: NotificationSendJobData, job = jobOf(data)) =>
    runSendJob(job as unknown as Parameters<typeof runSendJob>[0]);
  const verdict = (
    review: "approved" | "changesRequested",
    note: string,
    minutesAgo: number,
  ) =>
    at(
      storedEvent(
        review,
        featurePayload({
          reviewer: reviewer("u_guy"),
          reviewComment: note,
          commentId: `c_${note}`,
        }),
        { actor: "u_guy" },
      ),
      minutesAgo,
    );
  // The send job loads the org, the recipient and the teams it reads.
  const withOrg = (over: Record<string, unknown>) =>
    getCollection("organizations").updateOne({ id: ORG }, { $set: over });

  beforeAll(async () => {
    await getCollection("organizations").insertOne({
      id: ORG,
      name: "Org",
      ownerEmail: "admin@example.com",
      url: "",
      dateCreated: new Date(),
      members,
      settings: {},
    });
    await getCollection("users").insertMany(
      members.map((m) => ({
        id: m.id,
        email: `${m.id}@example.com`,
        name: m.id,
        verified: true,
      })),
    );
    await getCollection("teams").insertMany(
      teams.map((t) => ({ ...t, organization: ORG })),
    );
  });

  beforeEach(async () => {
    mockCenterOn = true;
    delivered.length = 0;
    await getCollection("usernotificationsettings").deleteMany({});
    await withOrg({ members, settings: {} });
    jest
      .spyOn(featureFactory, "loadMany")
      .mockImplementation(
        async (ctx, refs) => new Map(refs.map((ref) => [refKey(ref), live])),
      );
    jest.spyOn(slackDmChannel, "isAvailable").mockResolvedValue(true);
    jest
      .spyOn(slackDmChannel, "deliver")
      .mockImplementation(async (ctx, { userId, rendered }) => {
        delivered.push({
          userId,
          title: rendered.title,
          detail: rendered.detail,
        });
        return "sent";
      });
    jest.mocked(countSend).mockClear();
  });
  afterEach(() => {
    mockCenterOn = false;
    jest.restoreAllMocks();
  });

  test("each send shows the event it was queued for, not the row's latest", async () => {
    await emit(verdict("changesRequested", "fix it", 2));
    await emit(verdict("approved", "lgtm", 1));
    const jobs = await queued("u_priya");
    expect(jobs).toHaveLength(2);
    for (const data of jobs) await send(data);
    expect(delivered.map((d) => d.detail)).toEqual(["fix it", "lgtm"]);
    expect(delivered[0].title).toContain("requested changes on feat_x");
    expect(delivered[1].title).toContain("approved feat_x");
  });

  test("a send queued before a mute or a channel switch-off does not go", async () => {
    await emit(verdict("approved", "lgtm", 1));
    const [data] = await queued("u_priya");

    await context.models.userNotificationSettings.setMine({
      muted: [{ type: "feature", id: "feat_x" }],
    });
    await send(data);
    expect(delivered).toEqual([]);

    await context.models.userNotificationSettings.setMine({ muted: [] });
    await withOrg({
      settings: { notifications: { channelsEnabled: { "slack-dm": false } } },
    });
    await send(data);
    expect(delivered).toEqual([]);

    await withOrg({ settings: {} });
    await send(data);
    expect(delivered.map((d) => d.userId)).toEqual(["u_priya"]);
  });

  test("a send queued before the notification center was switched off does not go", async () => {
    await emit(verdict("approved", "lgtm", 1));
    const [data] = await queued("u_priya");
    mockCenterOn = false;
    await send(data);
    expect(delivered).toEqual([]);
  });

  test("a team ask is not pushed to someone who has left the team", async () => {
    await getCollection("usernotificationsettings").insertOne({
      organization: ORG,
      userId: "u_guy",
      typeChannels: [],
      muted: [],
      channelsEnabled: { email: true, "slack-dm": true },
      teamAsks: [{ teamId: "team_platform", channels: ["slack-dm"] }],
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    await emit(
      storedEvent(
        "reviewRequested",
        featurePayload({ requestedReviewers: [platform] }),
      ),
    );
    const [data] = await queued("u_guy");
    expect(data).toBeDefined();

    await withOrg({
      members: members.map((m) => (m.id === "u_guy" ? { ...m, teams: [] } : m)),
    });
    await send(data);
    expect(delivered).toEqual([]);

    await withOrg({ members });
    await send(data);
    expect(delivered.map((d) => d.userId)).toEqual(["u_guy"]);
  });

  test("an ask answered before its push goes out is not pushed", async () => {
    await emit(at(requested(), 2));
    const [data] = await queued("u_guy");
    await emit(
      at(
        storedEvent(
          "approved",
          featurePayload({ reviewer: reviewer("u_guy"), reviewComment: null }),
          { actor: "u_guy" },
        ),
        1,
      ),
    );
    await send(data);
    expect(delivered).toEqual([]);
  });

  test("a mention on a published draft still pushes", async () => {
    jest
      .spyOn(featureFactory, "loadMany")
      .mockImplementation(
        async (ctx, refs) =>
          new Map(
            refs.map((ref) => [refKey(ref), { ...live, status: "published" }]),
          ),
      );
    await emit(commented("u_guy", BODY));
    const [data] = await queued("u_ana");
    await send(data);
    expect(delivered.map((d) => d.userId)).toEqual(["u_ana"]);
  });

  test("a failed lookup retries the send instead of sending less", async () => {
    await emit(verdict("approved", "lgtm", 1));
    const [data] = await queued("u_priya");
    jest
      .spyOn(featureFactory, "loadMany")
      .mockRejectedValue(new Error("database down"));
    const job = jobOf(data);
    await expect(send(data, job)).rejects.toThrow();
    expect(delivered).toEqual([]);
    expect(job.attrs.data.attempt).toBe(1);
    expect(job.save).toHaveBeenCalledTimes(1);
  });

  test("a recipient the channel cannot reach at send time counts as a skip", async () => {
    await emit(verdict("approved", "lgtm", 1));
    const [data] = await queued("u_priya");
    await send(data);
    expect(countSend).toHaveBeenLastCalledWith(
      "reviews.verdict",
      "slack-dm",
      "sent",
    );
    jest.spyOn(slackDmChannel, "deliver").mockResolvedValue("unavailable");
    await send(data);
    expect(countSend).toHaveBeenLastCalledWith(
      "reviews.verdict",
      "slack-dm",
      "skipped_unavailable",
    );
  });
});
