import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
// The package's runtime entry exports Agenda alone; jobs are built from this.
import { Job } from "agenda/dist/job";
import type { EventInterface } from "shared/types/events/event";
import type { TeamInterface } from "shared/types/team";
import {
  type ChannelId,
  type ReviewerRef,
  recipientKey,
} from "shared/validators";
import { teamMembersLookup } from "shared/enterprise";
import type { Response } from "express";
import { ReqContextClass } from "back-end/src/services/context";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { NotificationModel } from "back-end/src/models/NotificationModel";
import type { RowDraft } from "back-end/src/notifications/rowQueries";
import { getCollection } from "back-end/src/util/mongo.util";
import {
  handleRevisionEvent,
  notificationsEventHandler,
} from "back-end/src/notifications/eventHandler";
import { toRevisionEvent } from "back-end/src/notifications/revisionEvent";
import {
  loadRowEvents,
  renderRow,
  shownEventId,
} from "back-end/src/notifications/hydrate";
import { route } from "back-end/src/notifications/pipeline";
import { getDefinition } from "back-end/src/notifications/registry";
import { refKey } from "back-end/src/notifications/entities";
import { featureFactory } from "back-end/src/notifications/factories/feature";
import { slackDmChannel } from "back-end/src/notifications/channels/slackDm";
import { runSendJob } from "back-end/src/notifications/job";
import type { NotificationSendJobData } from "back-end/src/notifications/pipeline";
import type { Hydrated } from "back-end/src/notifications/types";
import { countSend } from "back-end/src/notifications/metrics";
import { rowsToLazySettle } from "back-end/src/notifications/readSettle";
import { badgeCount } from "back-end/src/notifications/center";
import { getBadge } from "back-end/src/routers/notifications/notifications.controller";
import type { AuthRequest } from "back-end/src/types/AuthRequest";
import { listNotifications } from "back-end/src/notifications/list";
import { dismissWork, listWork, WORK_LIMIT } from "back-end/src/work/registry";
import {
  ORG,
  ana,
  featurePayload,
  guy,
  platform,
  priya,
  row,
  storedEvent,
} from "./fixtures";

// The approvals-and-notifications-v3 flag as the handler reads it; every other flag
// keeps its fallback, as it does with no GrowthBook client.
let mockCenterOn = false;
jest.mock("back-end/src/services/growthbook", () => ({
  ...jest.requireActual("back-end/src/services/growthbook"),
  getBackendFeatureValue: (key: string, fallback: unknown) =>
    key === "approvals-and-notifications-v3" ? mockCenterOn : fallback,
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
const asUser = (id: string) =>
  new ReqContextClass({
    org: context.org,
    user: { id, email: `${id}@example.com` },
    auditUser: { id, email: `${id}@example.com`, name: id },
    teams,
  });

const badgeOf = async (userId: string) => {
  let body: { count?: number } = {};
  const res = {
    status: () => res,
    json: (b: { count: number }) => (body = b),
  };
  await getBadge(
    {
      organization: context.org,
      userId,
      email: "me@example.com",
      teams,
    } as unknown as AuthRequest,
    res as unknown as Response,
  );
  return body.count;
};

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
const sends = (userId?: string) =>
  getCollection("agendaJobs").countDocuments({
    name: "notificationSend",
    ...(userId ? { "data.userId": userId } : {}),
  });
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
// The live draft the factory reads: it is not in this database.
const liveDraft: Hydrated = {
  name: "feat_x",
  exists: true,
  canView: true,
  status: "pending-review",
  fulfilledTeams: [],
};
const mockLive = (over: Partial<Hydrated> = {}) =>
  jest
    .spyOn(featureFactory, "loadMany")
    .mockImplementation(
      async (ctx, refs) =>
        new Map(refs.map((ref) => [refKey(ref), { ...liveDraft, ...over }])),
    );

beforeEach(async () => {
  await getCollection("notifications").deleteMany({});
  await getCollection("agendaJobs").deleteMany({});
  await getCollection("events").deleteMany({});
  mockLive();
});
afterEach(() => jest.restoreAllMocks());

describe("behind the approvals-and-notifications-v3 flag", () => {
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

test("a reply tells whoever commented earlier in its thread", async () => {
  mockCenterOn = true;
  try {
    await getCollection("features").insertOne({
      id: "feat_x",
      organization: ORG,
      project: "",
    });
    await getCollection("featurerevisionlog").insertOne({
      id: "c1",
      organization: ORG,
      featureId: "feat_x",
      version: 5,
      user: { type: "dashboard", id: "u_ana", email: "", name: "Ana" },
      action: "Comment",
      subject: "",
      value: JSON.stringify({ comment: "Is this safe?" }),
      dateCreated: new Date(Date.now() - 60_000),
      dateUpdated: new Date(Date.now() - 60_000),
    });
    const reply = storedEvent(
      "commented",
      featurePayload({
        reviewer: reviewer("u_priya"),
        reviewComment: "Yes, it's behind a flag",
        commentId: "c2",
        anchor: { type: "comment", id: "c1" },
      }),
    );
    await getCollection("events").insertOne({ ...reply });
    await notificationsEventHandler(reply, context);
    expect(await find("u_ana", "reviews.commented")).not.toBeNull();

    // A retry keeps the reply's audience: this commenter came later.
    await getCollection("featurerevisionlog").insertOne({
      id: "c3",
      organization: ORG,
      featureId: "feat_x",
      version: 5,
      user: { type: "dashboard", id: "u_ana_later", email: "", name: "Later" },
      action: "Comment",
      subject: "",
      value: JSON.stringify({ comment: "Agreed" }),
      anchor: { type: "comment", id: "c1" },
      dateCreated: new Date(Date.now() + 60_000),
      dateUpdated: new Date(Date.now() + 60_000),
    });
    await notificationsEventHandler(reply, context);
    expect(await find("u_ana_later", "reviews.commented")).toBeNull();
  } finally {
    mockCenterOn = false;
    await getCollection("features").deleteMany({});
    await getCollection("featurerevisionlog").deleteMany({});
  }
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
  // Ana's row now shows the edit, without a second ask; Priya is newly asked.
  expect(
    await getCollection("notifications").countDocuments({
      type: "mentions.created",
      "recipient.userId": "u_ana",
    }),
  ).toBe(1);
  expect(await find("u_ana", "mentions.created")).toMatchObject({
    editEventId: edit.id,
  });
  expect(await find("u_priya", "mentions.created")).toMatchObject({
    commentId: "c1",
    eventId: edit.id,
  });

  await emit(
    storedEvent("commentDeleted", featurePayload({ commentId: "c1" }), {
      actor: "u_guy",
    }),
  );
  expect(await rows()).toEqual([]);
});

test("reading resolves a row whatever it asks; a team's row stays open for the team", async () => {
  await emit(requested());
  await emit(commented("u_priya", BODY));
  await asUser("u_ana").models.notifications.markAllRead(new Date());
  expect(await find("u_ana", "mentions.created")).toMatchObject({
    open: false,
  });

  await asUser("u_guy").models.notifications.markAllRead(new Date());
  expect(await find("u_guy", "reviews.requested")).toMatchObject({
    open: false,
    readBy: ["u_guy"],
  });
  expect(await find("team_platform", "reviews.requested")).toMatchObject({
    open: true,
    readBy: ["u_guy"],
  });
});

test("viewing a revision resolves my rows about it, and no other revision's", async () => {
  await emit(requested());
  const about = (version: number) =>
    asUser("u_guy").models.notifications.markReadAbout({
      type: "feature",
      id: "feat_x",
      version,
    });

  expect(await about(6)).toBe(false);
  expect(await find("u_guy", "reviews.requested")).toMatchObject({
    open: true,
  });

  expect(await about(5)).toBe(true);
  expect(await find("u_guy", "reviews.requested")).toMatchObject({
    open: false,
  });
});

test("an edited comment shows the old text until the edit event is handled", async () => {
  await emit(commented("u_guy", BODY));
  const hydrated = new Map([
    ["feature:feat_x@5", { name: "feat_x", exists: true, canView: true }],
  ]);
  const detailFor = async () => {
    const r = await context.models.notifications.dangerousFind({
      type: "mentions.created",
    });
    const events = await loadRowEvents(context, r);
    return renderRow(r[0], events.get(shownEventId(r[0])) ?? null, hydrated)
      .rendered.detail;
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
  await context.models.notifications.markRead(author.id);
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

// A read in the bell shows a row; it does not end what the row says.
test("a retry after the bell closed a row still queues its push", async () => {
  const comment = commented("u_guy", BODY);
  const verdict = storedEvent(
    "approved",
    featurePayload({ reviewer: reviewer("u_guy"), reviewComment: "lgtm" }),
    { actor: "u_guy" },
  );
  for (const event of [comment, verdict]) {
    await getCollection("events").insertOne({ ...event });
  }
  const save = jest
    .spyOn(Job.prototype, "save")
    .mockRejectedValue(new Error("queue down"));
  for (const event of [comment, verdict]) {
    await expect(
      handleRevisionEvent(context, toRevisionEvent(event)!),
    ).rejects.toThrow("queue down");
  }
  save.mockRestore();
  expect(await sends("u_ana")).toBe(0);
  expect(await sends("u_priya")).toBe(0);

  // Ana's ask closes when the bell settles it; Priya's verdict row when she
  // reads it.
  const mention = await find("u_ana", "mentions.created");
  await context.models.notifications.dangerousSettle([mention!], new Date());
  const told = await find("u_priya", "reviews.verdict");
  await context.models.notifications.markRead(String(told?.id));
  expect(await find("u_ana", "mentions.created")).toMatchObject({
    open: false,
  });
  expect(await find("u_priya", "reviews.verdict")).toMatchObject({
    open: false,
  });

  for (const event of [comment, verdict]) {
    await handleRevisionEvent(context, toRevisionEvent(event)!);
  }
  expect(await sends("u_ana")).toBe(1);
  expect(await sends("u_priya")).toBe(1);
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

test("each kind of row write moves the badge version of the recipients it touches", async () => {
  const versions = async () => {
    const states = await context.models.notificationBadgeStates.getFor([
      ana,
      platform,
    ]);
    return [ana, platform].map(
      (r) => states.get(recipientKey(r))?.version ?? 0,
    );
  };
  const moved = async (event: EventInterface) => {
    const [a, p] = await versions();
    await emit(event);
    const [a2, p2] = await versions();
    return [a2 > a, p2 > p];
  };
  // Writes and folds rows.
  expect(await moved(requested())).toEqual([false, true]);
  expect(await moved(commented("u_guy", BODY))).toEqual([true, true]);
  // Only closes: the removed team's ask.
  expect(
    await moved(
      storedEvent(
        "reviewersChanged",
        featurePayload({ added: [], removed: [platform], reRequested: [] }),
      ),
    ),
  ).toEqual([false, true]);
  // Only points the comment's rows at the edit.
  expect(
    await moved(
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
  ).toEqual([true, true]);
  // Only removes the comment's rows.
  expect(
    await moved(
      storedEvent("commentDeleted", featurePayload({ commentId: "c1" }), {
        actor: "u_guy",
      }),
    ),
  ).toEqual([true, true]);
});

test("the badge is stored when counted, and counted again after a write for me", async () => {
  const badge = () => badgeOf("u_priya");
  const stored = async () =>
    (await context.models.notificationBadgeStates.getFor([priya])).get(
      recipientKey(priya),
    )?.badge?.count;

  // Listed, but not important enough to count.
  await emit(commented("u_guy", "Looks good"));
  expect(await find("u_priya", "reviews.commented")).toBeTruthy();
  expect(await badge()).toBe(0);

  await emit(
    storedEvent("approved", featurePayload({ reviewer: reviewer("u_guy") }), {
      actor: "u_guy",
    }),
  );
  expect(await badge()).toBe(1);
  expect(await stored()).toBe(1);
  expect(await badge()).toBe(1);

  await asUser("u_priya").models.notifications.markAllRead(new Date());
  expect(await badge()).toBe(0);
});

describe("news the draft has moved past", () => {
  const review = (
    verb: "approved" | "changesRequested" | "reviewRetracted",
    actor: string,
  ) =>
    storedEvent(verb, featurePayload({ reviewer: reviewer(actor) }), { actor });
  const gave = (userId: string, over = {}) => ({
    userId,
    decision: "approved" as const,
    stale: false,
    dateCreated: new Date(),
    ...over,
  });
  const open = async (type: string) =>
    (
      await context.models.notifications.dangerousFind({
        recipient: priya,
        type,
        open: true,
      })
    ).length;

  test("the bell doesn't count news the draft has moved past without an event", async () => {
    mockLive({ status: "approved", verdicts: [gave("u_guy")] });
    await emit(review("approved", "u_guy"));
    expect(await open("reviews.verdict")).toBe(1);

    // An edit knocked the approval stale, and no review event said so.
    mockLive({
      status: "pending-review",
      verdicts: [gave("u_guy", { stale: true })],
    });
    expect(await badgeOf("u_priya")).toBe(0);
  });

  test("a withdrawal replaces the verdict, and counts while the draft needs it", async () => {
    mockLive({ status: "approved", verdicts: [gave("u_guy")] });
    await emit(review("approved", "u_guy"));
    expect(await open("reviews.verdict")).toBe(1);

    mockLive({ status: "pending-review", verdicts: [] });
    await emit(review("reviewRetracted", "u_guy"));
    expect(await open("reviews.verdict")).toBe(0);
    expect(await open("reviews.retracted")).toBe(1);

    // Two approvals needed, and this is the first.
    mockLive({ status: "pending-review", verdicts: [gave("u_ana")] });
    await emit(review("approved", "u_ana"));
    expect(await open("reviews.retracted")).toBe(1);

    mockLive({ status: "approved", verdicts: [gave("u_ana"), gave("u_bo")] });
    await emit(review("approved", "u_bo"));
    expect(await open("reviews.retracted")).toBe(0);
    expect(await open("reviews.verdict")).toBe(1);
  });

  test("a withdrawal that leaves enough approvals is history from the start", async () => {
    mockLive({ status: "approved", verdicts: [gave("u_ana")] });
    await emit(review("reviewRetracted", "u_guy"));
    expect(await find("u_priya", "reviews.retracted")).toMatchObject({
      open: false,
    });
  });

  test("an edit that resets an approval settles it, but not a change request", async () => {
    const reset = async (verb: "approved" | "changesRequested") => {
      const decision =
        verb === "approved" ? "approved" : ("changes-requested" as const);
      mockLive({ verdicts: [gave("u_guy", { decision })] });
      await emit(review(verb, "u_guy"));
      mockLive({ verdicts: [gave("u_guy", { decision, stale: true })] });
      await emit(commented("u_ana", "Edited since", `c_${verb}`));
      return open("reviews.verdict");
    };
    expect(await reset("approved")).toBe(0);
    expect(await reset("changesRequested")).toBe(1);
  });

  test("archiving settles the rest of its news, but not its review requests", async () => {
    await emit(requested());
    await emit(commented("u_guy", "Looks good"));
    mockLive({ status: "published", archived: true });
    await emit(
      storedEvent("published", featurePayload({ version: 6 }), {
        actor: "u_guy",
      }),
    );
    expect(await open("reviews.commented")).toBe(0);
    expect(await open("reviews.published")).toBe(1);
    expect(await find("u_guy", "reviews.requested")).toMatchObject({
      open: true,
    });
  });
});

test("my read of a team's row moves only my badge version", async () => {
  await emit(requested());
  const version = async (r: typeof platform | typeof priya) =>
    (await context.models.notificationBadgeStates.getFor([r])).get(
      recipientKey(r),
    )?.version ?? 0;
  const before = [await version(priya), await version(platform)];
  await context.models.notifications.markAllRead(new Date());
  expect([await version(priya), await version(platform)]).toEqual([
    before[0] + 1,
    before[1],
  ]);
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

  const note = async () =>
    (
      await listNotifications(context, {
        cursor: null,
        limit: 10,
        state: "unresolved",
        inboxOnly: false,
        types: null,
        entityTypes: null,
        recipients: null,
        text: "",
        oldestFirst: false,
        repeats: false,
      })
    ).notifications.map((r) => r.detail);

  await emit(verdictBy("u_guy", "approved", "lgtm"));
  const edit = await emit(editBy("u_guy", "lgtm", "lgtm, ship it"));
  expect(await authorRow()).toMatchObject({
    editEventId: edit.id,
    open: true,
  });

  const later = await emit(verdictBy("u_ana", "changesRequested", "wait"));
  await emit(editBy("u_guy", "lgtm, ship it", "lgtm!"));
  expect(await authorRow()).toMatchObject({ eventId: later.id });
  expect((await authorRow()).editEventId).toBeUndefined();
  expect(await note()).toEqual(["wait"]);

  await emit(
    storedEvent(
      "commentDeleted",
      featurePayload({
        reviewer: reviewer("u_ana"),
        commentId: "c_u_ana",
      }),
      { actor: "u_ana" },
    ),
  );
  expect(await note()).toEqual([null]);
});

test("settling a row leaves it open once newer news folded into it", async () => {
  const approved = (actor: string) =>
    storedEvent(
      "approved",
      featurePayload({ reviewer: reviewer(actor), reviewComment: null }),
      { actor },
    );
  await emit(approved("u_guy"));
  const [judged] = await context.models.notifications.dangerousFind({
    type: "reviews.verdict",
  });
  await emit(approved("u_ana"));
  await context.models.notifications.dangerousSettle([judged], new Date());
  expect(await find("u_priya", "reviews.verdict")).toMatchObject({
    open: true,
  });
});

test("settling a row leaves it open once it was held open again", async () => {
  await emit(
    storedEvent(
      "approved",
      featurePayload({ reviewer: reviewer("u_guy"), reviewComment: null }),
      { actor: "u_guy" },
    ),
  );
  const [judged] = await context.models.notifications.dangerousFind({
    type: "reviews.verdict",
  });
  const later = new Date(Date.now() + 60_000);
  await context.models.notifications.dangerousHoldOpen(
    [judged.id],
    later,
    later,
  );
  await context.models.notifications.dangerousSettle([judged], new Date());
  expect(await find("u_priya", "reviews.verdict")).toMatchObject({
    open: true,
  });
});

test("a note added later to a verdict that had none reaches the author's row", async () => {
  // A verdict event names its log entry, note or not.
  await emit(
    storedEvent(
      "approved",
      featurePayload({
        reviewer: reviewer("u_guy"),
        reviewComment: null,
        commentId: "log_guy",
      }),
      { actor: "u_guy" },
    ),
  );
  const edit = await emit(
    storedEvent(
      "commentEdited",
      featurePayload({
        reviewer: reviewer("u_guy"),
        commentId: "log_guy",
        previousComment: "",
        reviewComment: "Ship it",
      }),
      { actor: "u_guy" },
    ),
  );
  const [author] = await context.models.notifications.dangerousFind({
    type: "reviews.verdict",
    recipient: { type: "user", userId: "u_priya" },
  });
  expect(author).toMatchObject({ editEventId: edit.id });
  const events = await loadRowEvents(context, [author]);
  const hydrated = new Map<string, Hydrated>([
    [
      "feature:feat_x@5",
      {
        name: "feat_x",
        exists: true,
        canView: true,
        verdicts: [
          {
            userId: "u_guy",
            decision: "approved",
            stale: false,
            dateCreated: new Date(),
          },
        ],
      },
    ],
  ]);
  const { rendered } = renderRow(
    author,
    events.get(shownEventId(author)) ?? null,
    hydrated,
  );
  expect(rendered.sentence?.verb).toBe("approved");
  expect(rendered.detail).toBe("Ship it");
});

// One verdict row per draft shows the latest verdict. An edit of a note
// changes the words it shows, never which verdict it shows.
describe("verdict notes and later verdicts", () => {
  const verdictBy = (
    actor: string,
    review: "approved" | "changesRequested",
    note: string,
    minutesAgo: number,
  ) =>
    at(
      storedEvent(
        review,
        featurePayload({
          reviewer: reviewer(actor),
          reviewComment: note,
          commentId: `log_${actor}`,
        }),
        { actor },
      ),
      minutesAgo,
    );
  const editBy = (
    actor: string,
    before: string,
    after: string,
    minutesAgo: number,
  ) =>
    at(
      storedEvent(
        "commentEdited",
        featurePayload({
          reviewer: reviewer(actor),
          commentId: `log_${actor}`,
          previousComment: before,
          reviewComment: after,
        }),
        { actor },
      ),
      minutesAgo,
    );
  const authorRow = async () =>
    (
      await context.models.notifications.dangerousFind({
        type: "reviews.verdict",
        recipient: { type: "user", userId: "u_priya" },
      })
    )[0];
  const shownNote = async () => {
    const row = await authorRow();
    const events = await loadRowEvents(context, [row]);
    return events.get(shownEventId(row))?.reviewComment ?? null;
  };
  const queuedFor = async (userId: string) =>
    (
      await getCollection("agendaJobs")
        .find({ name: "notificationSend", "data.userId": userId })
        .toArray()
    ).map((j) => j.data.eventId);

  test("an edit of a note does not hide a later verdict handled late", async () => {
    await emit(verdictBy("u_guy", "approved", "lgtm", 10));
    const later = verdictBy("u_ana", "changesRequested", "wait", 8);
    await emit(editBy("u_guy", "lgtm", "lgtm!", 6));
    await emit(later);
    const row = await authorRow();
    expect(row).toMatchObject({ eventId: later.id, readBy: [] });
    expect(row.editEventId).toBeUndefined();
    expect(await shownNote()).toBe("wait");
    expect(await queuedFor("u_priya")).toContain(later.id);
  });

  test("an older edit handled after a newer edit of the same note does not win", async () => {
    await emit(verdictBy("u_guy", "approved", "lgtm", 10));
    const first = editBy("u_guy", "lgtm", "lgtm!", 8);
    const second = await emit(editBy("u_guy", "lgtm!", "lgtm, ship it", 6));
    await emit(first);
    expect(await authorRow()).toMatchObject({ editEventId: second.id });
    expect(await shownNote()).toBe("lgtm, ship it");
  });

  test("the verdict handled again after an edit of its note changes nothing", async () => {
    const verdict = await emit(verdictBy("u_guy", "approved", "lgtm", 10));
    await emit(editBy("u_guy", "lgtm", "lgtm!", 6));
    await getCollection("notifications").updateMany(
      {},
      { $set: { readBy: ["u_priya"] } },
    );
    const before = await rows();
    const sent = await sends();
    await replay(verdict);
    expect(await rows()).toEqual(before);
    expect(await sends()).toBe(sent);
  });

  test("a verdict that folds in while an edit of the earlier note is written keeps its own note", async () => {
    await emit(verdictBy("u_guy", "approved", "lgtm", 10));
    const later = verdictBy("u_ana", "changesRequested", "wait", 8);
    const pointAt = NotificationModel.prototype.dangerousPointAt;
    let raced = false;
    jest
      .spyOn(NotificationModel.prototype, "dangerousPointAt")
      .mockImplementation(async function (
        this: NotificationModel,
        filter: Parameters<NotificationModel["dangerousPointAt"]>[0],
        event: { id: string; date: Date },
        now: Date,
      ) {
        // After the edit found the row, before it writes: the verdict folds in.
        if (!raced && filter.type === "reviews.verdict") {
          raced = true;
          await emit(later);
        }
        return pointAt.call(this, filter, event, now);
      });
    await emit(editBy("u_guy", "lgtm", "lgtm!", 6));
    expect(raced).toBe(true);
    const row = await authorRow();
    expect(row).toMatchObject({ eventId: later.id });
    expect(row.editEventId).toBeUndefined();
    expect(await shownNote()).toBe("wait");
  });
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
      editEventId: edit.id,
    });
  });

  test("a comment handled after its delete writes no rows and queues no sends", async () => {
    const comment = at(commented("u_guy", BODY), 6);
    const edit = editAnaComment(4);
    await emit(
      at(
        storedEvent("commentDeleted", featurePayload({ commentId: "c1" }), {
          actor: "u_guy",
        }),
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

  test("a delete handled while a late comment's rows are written leaves none", async () => {
    const deleted = at(
      storedEvent("commentDeleted", featurePayload({ commentId: "c1" }), {
        actor: "u_guy",
      }),
      2,
    );
    const fold = NotificationModel.prototype.dangerousFold;
    jest
      .spyOn(NotificationModel.prototype, "dangerousFold")
      .mockImplementationOnce(async function (
        this: NotificationModel,
        drafts: RowDraft[],
        now: Date,
      ) {
        // After the comment's check, before its write: the delete finds no row.
        await emit(deleted);
        return fold.call(this, drafts, now);
      });
    await emit(at(commented("u_guy", BODY), 6));
    expect(
      await getCollection("notifications").countDocuments({ commentId: "c1" }),
    ).toBe(0);
    expect(await sends()).toBe(0);
  });

  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const verdictOf = (userId: string, minutes: number) => ({
    userId,
    decision: "approved" as const,
    stale: false,
    dateCreated: ago(minutes),
  });
  const askOf = (ref: ReviewerRef) => ({
    ...ref,
    requestedByUserId: "u_priya",
    dateRequested: ago(10),
  });
  const openAsks = () =>
    getCollection("notifications").countDocuments({
      type: "reviews.requested",
      open: true,
    });

  test("a request retried after the reviewer answered keeps its ask closed and pushes nothing", async () => {
    const request = at(requested(), 10);
    // Handled first, the verdict found no ask to close.
    await emit(
      at(
        storedEvent(
          "approved",
          featurePayload({
            reviewer: reviewer("u_guy"),
            reviewComment: null,
            fulfilledTeamIds: ["team_platform"],
          }),
          { actor: "u_guy" },
        ),
        8,
      ),
    );
    const answered = verdictOf("u_guy", 8);
    mockLive({ verdicts: [answered] });
    await emit(request);
    expect(await openAsks()).toBe(0);
    expect(await sends("u_guy")).toBe(0);
    // Closed at the verdict, so a withdrawal of the verdict can reopen it, and
    // read by whoever answered: Guy, for his own ask and for his team's.
    for (const recipient of ["u_guy", "team_platform"]) {
      expect(await find(recipient, "reviews.requested")).toMatchObject({
        eventId: request.id,
        open: false,
        stateEventDate: answered.dateCreated,
        readBy: ["u_guy"],
      });
    }
  });

  test("a request handled after the approval opens again when the approval is withdrawn", async () => {
    const request = at(requested(), 10);
    await emit(verdictBy("u_guy", 8));
    mockLive({ verdicts: [verdictOf("u_guy", 8)] });
    await emit(request);
    mockLive();
    await emit(retractBy("u_guy", 6));
    const [ask] = await context.models.notifications.dangerousFind({
      type: "reviews.requested",
      recipient: guy,
    });
    expect(ask).toMatchObject({ eventId: request.id, open: true });
    expect(badgeCount([{ ...ask, actorId: "u_priya" }], "u_guy")).toBe(1);
  });

  test("an approval withdrawn while the late request is written still reopens its ask", async () => {
    const request = at(requested(), 10);
    await emit(verdictBy("u_guy", 8));
    mockLive({ verdicts: [verdictOf("u_guy", 8)] });
    const insert = NotificationModel.prototype.dangerousInsertSettled;
    jest
      .spyOn(NotificationModel.prototype, "dangerousInsertSettled")
      .mockImplementationOnce(async function (
        this: NotificationModel,
        ...args: Parameters<NotificationModel["dangerousInsertSettled"]>
      ) {
        // After the request read the approval, before it writes: the
        // withdrawal finds no row to reopen.
        mockLive();
        await emit(retractBy("u_guy", 6));
        return insert.apply(this, args);
      });
    await emit(request);
    expect(await find("u_guy", "reviews.requested")).toMatchObject({
      eventId: request.id,
      open: true,
    });
  });

  // The first run writes the closed ask and stops before its check after the
  // write; the retry of the same event must still find that row.
  const stopAfterClosedInsert = (before: () => Promise<void>) => {
    const insert = NotificationModel.prototype.dangerousInsertSettled;
    jest
      .spyOn(NotificationModel.prototype, "dangerousInsertSettled")
      .mockImplementationOnce(async function (
        this: NotificationModel,
        ...args: Parameters<NotificationModel["dangerousInsertSettled"]>
      ) {
        await before();
        await insert.apply(this, args);
        throw new Error("stopped");
      });
  };

  test("a retry reopens the closed ask of its first run once the approval is withdrawn", async () => {
    const request = at(requested(), 10);
    await emit(verdictBy("u_guy", 8));
    mockLive({ verdicts: [verdictOf("u_guy", 8)] });
    stopAfterClosedInsert(async () => {
      mockLive();
      await emit(retractBy("u_guy", 6));
    });
    await expect(emit(request)).rejects.toThrow("stopped");
    expect(await find("u_guy", "reviews.requested")).toMatchObject({
      open: false,
    });

    await replay(request);
    const [ask] = await context.models.notifications.dangerousFind({
      type: "reviews.requested",
      recipient: guy,
    });
    expect(ask).toMatchObject({ eventId: request.id, open: true });
    expect(badgeCount([{ ...ask, actorId: "u_priya" }], "u_guy")).toBe(1);
  });

  test("a retry keeps the closed ask of its first run closed while the approval stands", async () => {
    const request = at(requested(), 10);
    await emit(verdictBy("u_guy", 8));
    mockLive({ verdicts: [verdictOf("u_guy", 8)] });
    stopAfterClosedInsert(async () => undefined);
    await expect(emit(request)).rejects.toThrow("stopped");

    await replay(request);
    expect(await find("u_guy", "reviews.requested")).toMatchObject({
      eventId: request.id,
      open: false,
    });
  });

  test("a late request adds no closed row beside the ask that stands open", async () => {
    await emit(at(requested(), 12));
    mockLive({ verdicts: [verdictOf("u_guy", 8)] });
    await emit(at(requested(), 10));
    expect(await guyAsks()).toHaveLength(1);
    // The approval, handled last, closes that one ask.
    await emit(verdictBy("u_guy", 8));
    const asks = await guyAsks();
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ open: false });
  });

  test("a request handled after an ask was withdrawn opens only the asks that stand", async () => {
    mockLive({ asks: [askOf(platform)] });
    await emit(at(requested(), 10));
    expect(await find("u_guy", "reviews.requested")).toBe(null);
    expect(await find("team_platform", "reviews.requested")).toMatchObject({
      open: true,
    });
  });

  test("a request handled after the draft left review opens no ask", async () => {
    for (const status of ["draft", "published"]) {
      mockLive({ status });
      await emit(at(requested(), 10));
      expect(await openAsks()).toBe(0);
    }
    expect(await sends()).toBe(0);
  });

  test("a mention handled after the person answered opens no ask", async () => {
    mockLive({ verdicts: [verdictOf("u_ana", 4)] });
    await emit(at(commented("u_guy", BODY), 6));
    expect(await anaMention()).toBe(null);
    expect(await sends("u_ana")).toBe(0);
    // The comment's other rows are written.
    expect(await find("u_priya", "reviews.commented")).toMatchObject({
      commentId: "c1",
    });
  });

  test("a withdrawn reviewer's withdrawn verdict reopens no ask", async () => {
    await emit(at(requested(), 10));
    await emit(verdictBy("u_guy", 8));
    mockLive({ asks: [askOf(platform)] });
    await emit(retractBy("u_guy", 6));
    expect((await guyAsks()).filter((r) => r.open)).toHaveLength(0);
  });

  test("a comment handled after its edit shows the edit, as in order", async () => {
    const comment = at(commented("u_guy", BODY), 6);
    const edited = `${BODY} and [@Priya](mention:user/u_priya)`;
    const edit = await emit(
      at(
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
        4,
      ),
    );
    await emit(comment);
    expect(await anaMention()).toMatchObject({
      editEventId: edit.id,
      open: true,
    });
    // Mentioned by the edit, Priya has the mention instead of a comment row.
    expect(await find("u_priya", "reviews.commented")).toBe(null);
    expect(await find("u_priya", "mentions.created")).toMatchObject({
      eventId: edit.id,
    });
    // The comment still pushes as it was written.
    expect(await sends("u_ana")).toBe(1);
  });

  test("a verdict handled after an edit of its note shows the edit", async () => {
    const verdict = at(
      storedEvent(
        "approved",
        featurePayload({
          reviewer: reviewer("u_guy"),
          reviewComment: "lgtm",
          commentId: "log_guy",
        }),
        { actor: "u_guy" },
      ),
      6,
    );
    const edit = await emit(
      at(
        storedEvent(
          "commentEdited",
          featurePayload({
            reviewer: reviewer("u_guy"),
            commentId: "log_guy",
            previousComment: "lgtm",
            reviewComment: "lgtm, ship it",
          }),
          { actor: "u_guy" },
        ),
        4,
      ),
    );
    await emit(verdict);
    expect(await find("u_priya", "reviews.verdict")).toMatchObject({
      eventId: verdict.id,
      editEventId: edit.id,
      open: true,
    });
  });

  test("a newer delete of another comment does not stop a late comment", async () => {
    const comment = at(commented("u_guy", BODY), 6);
    await emit(
      at(
        storedEvent("commentDeleted", featurePayload({ commentId: "c2" }), {
          actor: "u_guy",
        }),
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
      editEventId: edit.id,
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

  test("a send that goes out after its comment was edited shows the edit", async () => {
    await emit(at(commented("u_guy", `${BODY} old words`), 2));
    await emit(
      at(
        storedEvent(
          "commentEdited",
          featurePayload({
            commentId: "c1",
            mentionedUserIds: ["u_ana"],
            previousComment: `${BODY} old words`,
            reviewComment: `${BODY} new words`,
          }),
          { actor: "u_guy" },
        ),
        1,
      ),
    );
    const [data] = await queued("u_ana");
    await send(data);
    expect(delivered.map((d) => d.detail)).toEqual([
      expect.stringContaining("new words"),
    ]);
  });

  test("nothing is sent about a draft the person can't read", async () => {
    await emit(commented("u_guy", BODY));
    const [data] = await queued("u_ana");
    mockLive({ canView: false, name: "" });
    await send(data);
    expect(delivered).toEqual([]);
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

  test("an ask answered before its push goes out is not pushed, though its close is not handled yet", async () => {
    await emit(at(requested(), 2));
    const [data] = await queued("u_guy");
    jest.spyOn(featureFactory, "loadMany").mockImplementation(
      async (ctx, refs) =>
        new Map(
          refs.map((ref) => [
            refKey(ref),
            {
              ...live,
              verdicts: [
                {
                  userId: "u_guy",
                  decision: "approved" as const,
                  stale: false,
                  dateCreated: new Date(),
                },
              ],
            },
          ]),
        ),
    );
    await send(data);
    expect(delivered).toEqual([]);
    expect(countSend).toHaveBeenLastCalledWith(
      "reviews.requested",
      "slack-dm",
      "skipped_settled",
    );
  });

  // For each rule that closes a row on read, the push goes out, or not, the
  // same way whether or not the bell closed the row first.
  test.each<{
    name: string;
    open: Partial<Hydrated>;
    now: Partial<Hydrated>;
    event: () => EventInterface;
    to: string;
    pushed: boolean;
  }>([
    {
      name: "a mention on a published draft",
      open: { status: "published" },
      now: { status: "published" },
      event: () => commented("u_guy", BODY),
      to: "u_ana",
      pushed: true,
    },
    {
      name: "a mention on a deleted draft",
      open: { exists: false, canView: false },
      now: { exists: false, canView: false },
      event: () => commented("u_guy", BODY),
      to: "u_ana",
      pushed: true,
    },
    {
      name: "an ask answered since",
      open: {},
      now: {
        verdicts: [
          {
            userId: "u_guy",
            decision: "approved",
            stale: false,
            dateCreated: new Date("2100-01-01T00:00:00Z"),
          },
        ],
      },
      event: () => at(requested(), 1),
      to: "u_guy",
      pushed: false,
    },
    {
      name: "a team ask a member fulfilled",
      open: {},
      now: {
        fulfilledTeams: ["team_platform"],
        verdicts: [
          {
            userId: "u_guy",
            decision: "approved",
            stale: false,
            dateCreated: new Date("2100-01-01T00:00:00Z"),
          },
        ],
      },
      event: () =>
        at(
          storedEvent(
            "reviewRequested",
            featurePayload({ requestedReviewers: [platform] }),
          ),
          1,
        ),
      to: "u_guy",
      pushed: false,
    },
  ])(
    "a bell read does not change whether $name is pushed",
    async ({ open, now, event, to, pushed }) => {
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
      const liveAs = (over: Partial<Hydrated>) =>
        jest
          .spyOn(featureFactory, "loadMany")
          .mockImplementation(
            async (ctx, refs) =>
              new Map(refs.map((ref) => [refKey(ref), { ...live, ...over }])),
          );
      liveAs(open);
      await emit(event());
      const [data] = await queued(to);
      expect(data).toBeDefined();
      liveAs(now);
      const outcome = async () => {
        delivered.length = 0;
        await send(data);
        return delivered.length > 0;
      };
      expect(await outcome()).toBe(pushed);

      const row = await context.models.notifications.dangerousGetRow(
        data.rowId,
      );
      expect(
        rowsToLazySettle(
          [row!],
          new Map([[refKey(row!.entity), { ...live, ...now }]]),
          teamMembersLookup({ members }),
        ).map((r) => r.id),
      ).toEqual([data.rowId]);
      await context.models.notifications.dangerousSettle([row!], new Date());
      expect(await outcome()).toBe(pushed);
    },
  );

  test("a mention made before the publish is not pushed once the publish closed it", async () => {
    await emit(at(commented("u_guy", BODY), 2));
    const [data] = await queued("u_ana");
    await emit(
      at(storedEvent("published", featurePayload({ status: "published" })), 1),
    );
    await send(data);
    expect(delivered).toEqual([]);
    expect(countSend).toHaveBeenLastCalledWith(
      "mentions.created",
      "slack-dm",
      "skipped_settled",
    );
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

test("a review asked of me or my team is a to-do until I dismiss it", async () => {
  // Read from the revisions themselves.
  jest.restoreAllMocks();
  const now = new Date();
  await getCollection("features").insertOne({
    id: "feat_work",
    organization: ORG,
    project: "",
    valueType: "boolean",
    defaultValue: "false",
    dateCreated: now,
    dateUpdated: now,
    environmentSettings: {},
    version: 1,
  });
  const ask = (r: { type: "user"; userId: string } | typeof platform) => ({
    ...r,
    requestedByUserId: "u_priya",
    dateRequested: now,
  });
  const revision = (version: number, asks: ReturnType<typeof ask>[]) => ({
    organization: ORG,
    featureId: "feat_work",
    version,
    baseVersion: 1,
    status: "pending-review",
    dateCreated: now,
    dateUpdated: now,
    comment: "",
    defaultValue: "false",
    rules: {},
    reviews: [],
    requestedReviewers: asks,
    reviewerKeys: asks.map((a) =>
      a.type === "user" ? `user:${a.userId}` : `team:${a.teamId}`,
    ),
  });
  await getCollection("featurerevisions").insertMany([
    revision(2, [ask(guy)]),
    revision(3, [ask(platform)]),
    revision(4, [ask(ana)]),
  ]);
  const work = async () =>
    (await listWork(asUser("u_guy"))).map((w) => [w.subject, w.sentence.verb]);

  expect(await work()).toEqual(
    expect.arrayContaining([
      [{ type: "feature", id: "feat_work", version: 2 }, "asked you to review"],
      [
        { type: "feature", id: "feat_work", version: 3 },
        "asked Platform to review",
      ],
    ]),
  );
  expect(await work()).toHaveLength(2);

  await dismissWork(asUser("u_guy"), {
    source: "reviews.requested",
    subject: { type: "feature", id: "feat_work", version: 2 },
  });
  expect((await work()).map(([subject]) => subject)).toEqual([
    { type: "feature", id: "feat_work", version: 3 },
  ]);

  // Newer requests I've answered don't hide an older one still open.
  await getCollection("featurerevisions").insertMany(
    Array.from({ length: WORK_LIMIT }, (_, i) => ({
      ...revision(10 + i, [ask(guy)]),
      dateUpdated: new Date(now.getTime() + 60_000),
      reviews: [
        {
          userId: "u_guy",
          user: reviewer("u_guy"),
          status: "approved",
          timestamp: new Date(now.getTime() + 60_000),
        },
      ],
    })),
  );
  expect((await work()).map(([subject]) => subject)).toEqual([
    { type: "feature", id: "feat_work", version: 3 },
  ]);

  await getCollection("features").deleteMany({ id: "feat_work" });
  await getCollection("featurerevisions").deleteMany({
    featureId: "feat_work",
  });
});

test("a draft of mine back from review is a to-do, until it changes or I dismiss it", async () => {
  jest.restoreAllMocks();
  const now = new Date();
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  await getCollection("features").insertOne({
    id: "feat_back",
    organization: ORG,
    project: "",
    valueType: "boolean",
    defaultValue: "false",
    dateCreated: now,
    dateUpdated: now,
    environmentSettings: {},
    version: 1,
  });
  const revision = (
    version: number,
    status: string,
    over: Record<string, unknown> = {},
  ) => ({
    organization: ORG,
    featureId: "feat_back",
    version,
    baseVersion: 1,
    status,
    createdBy: reviewer("u_priya"),
    contributors: ["u_ana"],
    dateCreated: now,
    dateUpdated: now,
    comment: "",
    defaultValue: "false",
    rules: {},
    reviews: [
      {
        userId: "u_guy",
        user: reviewer("u_guy"),
        status: status === "approved" ? "approved" : "changes-requested",
        timestamp: ago(10),
      },
    ],
    ...over,
  });
  const drafts = getCollection("featurerevisions");
  await drafts.insertMany([
    revision(1, "published", { reviews: [] }),
    revision(2, "changes-requested"),
    revision(3, "approved"),
    revision(4, "pending-review"),
    revision(5, "approved", { scheduledPublishAt: ago(-60) }),
    revision(6, "approved", {
      createdBy: reviewer("u_guy"),
      contributors: [],
    }),
  ]);
  const work = async (userId: string) =>
    (await listWork(asUser(userId)))
      .map((w) =>
        w.subject.type === "feature"
          ? `v${w.subject.version} ${w.sentence.verb || w.sentence.suffix} (${w.icon})`
          : "",
      )
      .sort();

  const both = [
    "v2 requested changes on (plus-minus)",
    "v3 is ready to publish (rocket)",
  ];
  expect(await work("u_priya")).toEqual(both);
  expect(await work("u_ana")).toEqual(both);
  expect(await work("u_guy")).toEqual(["v6 is ready to publish (rocket)"]);

  const badgeVersion = async () =>
    (await context.models.notificationBadgeStates.getFor([priya])).get(
      recipientKey(priya),
    )?.version ?? 0;
  // The review that made v2 a to-do isn't counted beside it.
  await getCollection("notifications").insertOne(
    row({
      recipient: priya,
      type: "reviews.verdict",
      entity: { type: "feature", id: "feat_back", version: 2 },
    }),
  );
  expect(await badgeOf("u_priya")).toBe(2);
  // Opening it doesn't resolve it while the to-do stands.
  const resolved = async () =>
    (
      await listNotifications(asUser("u_priya"), {
        cursor: null,
        limit: 30,
        state: "resolved",
        inboxOnly: false,
        types: ["reviews.verdict"],
        entityTypes: null,
        recipients: null,
        text: "",
        oldestFirst: false,
        repeats: true,
      })
    ).notifications.filter((n) => n.target.id === "feat_back").length;
  await asUser("u_priya").models.notifications.markReadAbout({
    type: "feature",
    id: "feat_back",
    version: 2,
  });
  expect(await resolved()).toBe(0);

  // Left out of the inbox, they're still owed but not counted.
  const verdicts = (channels: ChannelId[]) =>
    asUser("u_priya").models.userNotificationSettings.setMine({
      typeChannels: [
        { type: "reviews.verdict", priority: "important", channels },
      ],
    });
  await verdicts(["email"]);
  await context.models.notificationBadgeStates.dangerousRecountFor(["u_priya"]);
  expect(await badgeOf("u_priya")).toBe(0);
  expect(await work("u_priya")).toHaveLength(2);
  await verdicts(["in-app"]);
  await context.models.notificationBadgeStates.dangerousRecountFor(["u_priya"]);
  expect(await badgeOf("u_priya")).toBe(2);

  const before = await badgeVersion();
  await dismissWork(asUser("u_priya"), {
    source: "drafts.reviewed",
    subject: { type: "feature", id: "feat_back", version: 2 },
  });
  expect(await badgeVersion()).toBeGreaterThan(before);
  expect(await resolved()).toBe(1);
  expect(await work("u_priya")).toEqual(["v3 is ready to publish (rocket)"]);
  expect(await badgeOf("u_priya")).toBe(1);
  // A co-author's is theirs to dismiss.
  expect(await work("u_ana")).toEqual(both);

  // A change request since brings it back.
  await drafts.updateOne(
    { featureId: "feat_back", version: 2 },
    { $set: { "reviews.0.timestamp": ago(-1) } },
  );
  expect(await work("u_priya")).toEqual(both);

  await getCollection("features").deleteMany({ id: "feat_back" });
  await drafts.deleteMany({ featureId: "feat_back" });
});

test("an approval a required team still owes isn't ready to publish", async () => {
  jest.restoreAllMocks();
  const now = new Date();
  await getCollection("features").insertOne({
    id: "feat_teams",
    organization: ORG,
    project: "",
    valueType: "boolean",
    defaultValue: "false",
    dateCreated: now,
    dateUpdated: now,
    environmentSettings: {},
    version: 1,
  });
  const draft = (version: number, status: string, approver?: string) => ({
    organization: ORG,
    featureId: "feat_teams",
    version,
    baseVersion: 1,
    status,
    createdBy: reviewer("u_priya"),
    contributors: [],
    dateCreated: now,
    dateUpdated: now,
    comment: "",
    defaultValue: version > 1 ? "true" : "false",
    rules: {},
    reviews: approver
      ? [
          {
            userId: approver,
            user: reviewer(approver),
            status: "approved",
            timestamp: now,
          },
        ]
      : [],
  });
  const drafts = getCollection("featurerevisions");
  await drafts.insertMany([
    draft(1, "published"),
    draft(2, "approved", "u_ana"),
  ]);
  const asPriya = new ReqContextClass({
    org: {
      ...context.org,
      settings: {
        requireReviews: [
          {
            requireReviewOn: true,
            resetReviewOnChange: false,
            environments: [],
            projects: [],
            requiredApproverTeams: ["team_platform"],
          },
        ],
      },
    },
    user: { id: "u_priya", email: "u_priya@example.com" },
    auditUser: { id: "u_priya", email: "u_priya@example.com", name: "u_priya" },
    teams,
  });
  // As on a plan with required approvals.
  jest.spyOn(asPriya, "hasPremiumFeature").mockReturnValue(true);
  const ready = async () =>
    (await listWork(asPriya)).filter(
      (w) => w.subject.type === "feature" && w.subject.id === "feat_teams",
    ).length;

  expect(await ready()).toBe(0);
  await drafts.updateOne(
    { featureId: "feat_teams", version: 2 },
    { $set: { reviews: draft(2, "approved", "u_guy").reviews } },
  );
  expect(await ready()).toBe(1);

  await getCollection("features").deleteMany({ id: "feat_teams" });
  await drafts.deleteMany({ featureId: "feat_teams" });
});
