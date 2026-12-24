import {
  NOTIFICATION_FOLD_INDEX,
  NOTIFICATION_INDEXES,
  closeWrites,
  holdOpenWrite,
  isDuplicateKey,
  myMentionsFilter,
  notClosedAfter,
  myRowsLikeFilter,
  openRowsQuery,
  pageQuery,
  pointAtWrite,
  readWrites,
  recipientsOf,
  reopenWrite,
  settledInsertOps,
  stateNewerThan,
  stateNotNewerThan,
} from "back-end/src/notifications/rowQueries";
import { supersededFilter } from "back-end/src/notifications/pipeline";
import { ORG, entity, guy, platform } from "./fixtures";

// The queries and writes NotificationModel sends to Mongo, checked as data.
// What Mongo then does with them is covered by the handler tests and by
// scripts/notifications-harness.

const now = new Date("2026-10-22T10:00:00Z");
const at = new Date("2026-10-22T09:00:00Z");
const INFO = ["reviews.commented", "reviews.verdict"];
const mine = [guy, platform];

describe("indexes", () => {
  it("allow one open row per recipient, type, entity and comment", () => {
    expect(
      NOTIFICATION_INDEXES.find((i) => i.name === NOTIFICATION_FOLD_INDEX),
    ).toEqual({
      fields: {
        organization: 1,
        recipient: 1,
        type: 1,
        entity: 1,
        commentId: 1,
      },
      unique: true,
      name: NOTIFICATION_FOLD_INDEX,
      // Settled rows stay out of it, so a new open row can sit beside them.
      partialFilterExpression: { open: true },
    });
  });

  it("expire rows 90 days after they were last written", () => {
    expect(
      NOTIFICATION_INDEXES.filter((i) => i.expireAfterSeconds !== undefined),
    ).toEqual([
      { fields: { dateCreated: 1 }, expireAfterSeconds: 90 * 24 * 60 * 60 },
    ]);
  });
});

describe("recipientsOf", () => {
  it("is me and the teams I am on now, in stored field order", () => {
    const org = {
      members: [{ id: "u_guy", teams: ["team_platform", "team_gone"] }],
    };
    const teams = [
      { id: "team_platform", name: "Platform" },
      { id: "team_other", name: "Other" },
    ];
    const recipients = recipientsOf("u_guy", org, teams);
    expect(recipients).toEqual([guy, platform]);
    expect(recipients.map((r) => Object.keys(r)[0])).toEqual(["type", "type"]);
    expect(recipientsOf("u_ana", org, teams)).toEqual([
      { type: "user", userId: "u_ana" },
    ]);
  });
});

describe("reads", () => {
  it("page through my rows and my teams', newest first", () => {
    expect(pageQuery(ORG, mine, null)).toEqual({
      filter: { organization: ORG, recipient: { $in: mine } },
      sort: { dateCreated: -1, id: -1 },
    });
    // The next page starts after the last row shown; the id breaks ties.
    expect(
      pageQuery(ORG, mine, { dateCreated: at, id: "ntf_5" }).filter,
    ).toEqual({
      organization: ORG,
      recipient: { $in: mine },
      $or: [
        { dateCreated: { $lt: at } },
        { dateCreated: at, id: { $lt: "ntf_5" } },
      ],
    });
  });

  it("walk my open rows of the ask types for the badge, newest first", () => {
    expect(openRowsQuery(ORG, mine, ["reviews.requested"])).toEqual({
      filter: {
        organization: ORG,
        recipient: { $in: mine },
        open: true,
        type: { $in: ["reviews.requested"] },
      },
      sort: { dateCreated: -1 },
    });
  });

  it("find my own rows like a page's team rows, and my mentions", () => {
    expect(
      myRowsLikeFilter(ORG, "u_guy", [
        { type: "reviews.requested", entity, commentId: null },
      ]),
    ).toEqual({
      organization: ORG,
      recipient: guy,
      $or: [
        {
          type: "reviews.requested",
          "entity.type": "feature",
          "entity.id": "feat_x",
          "entity.version": 5,
          commentId: null,
        },
      ],
    });
    expect(myMentionsFilter(ORG, "u_guy", ["c8", "c9"])).toEqual({
      organization: ORG,
      commentId: { $in: ["c8", "c9"] },
      recipient: guy,
      type: "mentions.created",
    });
  });
});

describe("readWrites", () => {
  const one = readWrites({
    organization: ORG,
    userId: "u_guy",
    mine,
    infoTypes: INFO,
    scope: { id: "ntf_t" },
    now,
  });
  // A row I already read is not matched again, so a second read changes nothing.
  const unread = { id: "ntf_t", organization: ORG, readBy: { $ne: "u_guy" } };

  it("closes my own info rows only; an ask stays open", () => {
    expect(one.own).toEqual({
      filter: { ...unread, recipient: guy, type: { $in: INFO } },
      update: {
        $addToSet: { readBy: "u_guy" },
        $set: { open: false, dateUpdated: now },
      },
    });
  });

  it("marks a team row read for me alone and leaves it open for the team", () => {
    expect(one.rest).toEqual({
      filter: { ...unread, recipient: { $in: mine } },
      update: { $addToSet: { readBy: "u_guy" }, $set: { dateUpdated: now } },
    });
  });

  it("marks all rows up to the click, and no row written after it", () => {
    const all = readWrites({
      organization: ORG,
      userId: "u_guy",
      mine,
      infoTypes: INFO,
      scope: { dateCreated: { $lte: at } },
      now,
    });
    expect(all.rest.filter).toEqual({
      dateCreated: { $lte: at },
      organization: ORG,
      readBy: { $ne: "u_guy" },
      recipient: { $in: mine },
    });
  });
});

describe("dated pipeline writes", () => {
  const filter = { type: "reviews.requested" };

  it("go by the state date, or the event date on rows written before it", () => {
    expect(stateNotNewerThan(at)).toEqual({
      $or: [
        { stateEventDate: { $lte: at } },
        { stateEventDate: null, eventDate: { $not: { $gt: at } } },
      ],
    });
    expect(stateNewerThan(at)).toEqual({
      $or: [
        { stateEventDate: { $gt: at } },
        { stateEventDate: null, eventDate: { $gt: at } },
      ],
    });
  });

  it("close what no newer event decided, and date every row reached", () => {
    const scope = { $and: [filter, stateNotNewerThan(at)], organization: ORG };
    expect(closeWrites(ORG, filter, now, at)).toEqual({
      close: {
        filter: { ...scope, open: true },
        update: {
          $set: {
            open: false,
            resolvedAt: now,
            dateUpdated: now,
            stateEventDate: at,
          },
        },
      },
      date: {
        filter: { ...scope, open: false },
        update: { $set: { stateEventDate: at } },
      },
    });
  });

  it("close every open row a read-time settle names, undated", () => {
    expect(closeWrites(ORG, filter, now, null)).toEqual({
      close: {
        filter: { ...filter, organization: ORG, open: true },
        update: { $set: { open: false, resolvedAt: now, dateUpdated: now } },
      },
      date: null,
    });
  });

  it("reopen a settled row only if no newer event settled it", () => {
    expect(reopenWrite(ORG, "ntf_old", now, at)).toEqual({
      filter: {
        organization: ORG,
        id: "ntf_old",
        open: false,
        ...stateNotNewerThan(at),
      },
      update: {
        $set: {
          open: true,
          resolvedAt: null,
          dateUpdated: now,
          stateEventDate: at,
        },
      },
    });
  });

  it("date an open row a newer event keeps open", () => {
    expect(holdOpenWrite(ORG, ["ntf_1"], at, now)).toEqual({
      filter: {
        organization: ORG,
        id: { $in: ["ntf_1"] },
        open: true,
        ...stateNotNewerThan(at),
      },
      update: { $set: { stateEventDate: at, dateUpdated: now } },
    });
  });

  it("show an edit once, and only when neither the row's event nor its edit is newer", () => {
    expect(
      pointAtWrite(ORG, { commentId: "c1" }, { id: "event-9", date: at }, now),
    ).toEqual({
      filter: {
        commentId: "c1",
        eventDate: { $not: { $gt: at } },
        editEventId: { $ne: "event-9" },
        editEventDate: { $not: { $gt: at } },
        organization: ORG,
      },
      update: {
        $set: { editEventId: "event-9", editEventDate: at, dateUpdated: now },
      },
    });
  });

  it("never let a state write or an edit move the event that decides a row", () => {
    const { close, date } = closeWrites(ORG, filter, now, at);
    for (const write of [
      close,
      date,
      reopenWrite(ORG, "ntf_1", now, at),
      holdOpenWrite(ORG, ["ntf_1"], at, now),
    ]) {
      const set = Object.keys(write?.update.$set ?? {});
      expect(set).not.toContain("eventId");
      expect(set).not.toContain("eventDate");
    }
    const edit = pointAtWrite(ORG, filter, { id: "event-9", date: at }, now);
    const set = Object.keys(edit.update.$set ?? {});
    expect(set).not.toContain("stateEventDate");
    expect(set).not.toContain("eventId");
    expect(set).not.toContain("eventDate");
  });

  it("insert an answered ask closed at its answer and read by whoever gave it, once per event", () => {
    const answered = new Date("2026-10-22T09:30:00Z");
    expect(
      settledInsertOps(
        ORG,
        [
          {
            recipient: guy,
            type: "reviews.requested",
            entity,
            commentId: null,
            eventId: "event-9",
            eventDate: at,
            answer: { at: answered, by: "u_guy" },
          },
        ],
        now,
        () => "ntf_new",
      ),
    ).toEqual([
      {
        updateOne: {
          filter: {
            organization: ORG,
            recipient: guy,
            type: "reviews.requested",
            entity,
            commentId: null,
            eventId: "event-9",
          },
          update: {
            $setOnInsert: {
              id: "ntf_new",
              eventDate: at,
              stateEventDate: answered,
              open: false,
              resolvedAt: answered,
              readBy: ["u_guy"],
              dateCreated: at,
              dateUpdated: now,
            },
          },
          upsert: true,
        },
      },
    ]);
  });

  it("route the rows of an event that no event after it closed", () => {
    expect(notClosedAfter(at)).toEqual({
      $or: [{ open: true }, stateNotNewerThan(at)],
    });
  });

  it("let no older event open a row beside one a newer event settled", () => {
    const drafts = [
      { type: "reviews.requested" as const, entity, commentId: null },
    ];
    expect(supersededFilter(drafts, at)).toEqual({
      open: false,
      $and: [
        stateNewerThan(at),
        {
          $or: [
            {
              type: "reviews.requested",
              "entity.type": "feature",
              "entity.id": "feat_x",
              "entity.version": 5,
              commentId: null,
            },
          ],
        },
      ],
    });
  });

  it("treat only a duplicate key on the fold index as another open row", () => {
    expect(isDuplicateKey({ code: 11000 })).toBe(true);
    expect(isDuplicateKey({ code: 121 })).toBe(false);
    expect(isDuplicateKey(new Error("x"))).toBe(false);
    expect(isDuplicateKey(null)).toBe(false);
  });
});
