import type { EventUser } from "shared/validators";
import type {
  ReviewComment,
  ReviewRequestView,
  ReviewViewReviewer,
} from "@/components/Notifications/types";
import {
  anchorFieldLabel,
  rampField,
  commentsIn,
  commentThreads,
  expandJsonStrings,
  compactAge,
  entityNoun,
  envToggleField,
  humanizeField,
  joinNames,
  keyPath,
  lastSaidAt,
  mergedNewestFirst,
  previousPublishedFeatureVersion,
  reRequestRef,
  revertChoice,
  NO_HISTORY,
  reviewHistory,
  reviewHref,
  reviewStamp,
  reviewTodoSummary,
  reviewVersions,
  sideLabels,
  supersededVerdicts,
  threadHas,
  verdictThread,
  type ReviewEvent,
} from "@/components/ReviewRequests/utils";
import { revisionTimelineLogs } from "@/components/Revision/revisionTimelineLogs";

const reviewer = (
  over: Partial<
    Pick<ReviewViewReviewer, "kind" | "state" | "previousState" | "viaTeamId">
  > = {},
): ReviewViewReviewer => ({
  type: "user",
  userId: "u_bob",
  kind: "user",
  name: "Bob",
  state: "approved",
  previousState: null,
  viaTeamId: null,
  canApprove: true,
  requiredByPolicy: false,
  askedById: null,
  askAnswered: false,
  ...over,
});

describe("reRequestRef", () => {
  it("asks a reviewer with a verdict this round again", () => {
    expect(reRequestRef(reviewer())).toEqual({ type: "user", userId: "u_bob" });
    expect(reRequestRef(reviewer({ state: "changes" }))).toEqual({
      type: "user",
      userId: "u_bob",
    });
  });

  it("asks the team when the verdict fulfilled a team ask", () => {
    expect(reRequestRef(reviewer({ viaTeamId: "team_platform" }))).toEqual({
      type: "team",
      teamId: "team_platform",
    });
  });

  it("asks someone whose verdict went stale by name", () => {
    expect(reRequestRef(reviewer({ state: "stale" }))).toEqual({
      type: "user",
      userId: "u_bob",
    });
  });

  it("offers nothing for an open ask", () => {
    expect(
      reRequestRef(
        reviewer({ kind: "ask", state: "awaiting", previousState: "approved" }),
      ),
    ).toBeNull();
    expect(
      reRequestRef({
        type: "team",
        teamId: "team_platform",
        kind: "ask",
        name: "Platform",
        state: "awaiting",
        previousState: null,
        viaTeamId: null,
        canApprove: false,
        requiredByPolicy: false,
        askedById: null,
        askAnswered: false,
      }),
    ).toBeNull();
  });
});

describe("reviewStamp", () => {
  const base = {
    status: "pending-review",
    reviewCycle: 1,
    versions: { draft: 3, base: 2, live: 2 },
    verdicts: [],
    description: "",
  };

  it("changes with the status, the round, a verdict, what is live and the description", () => {
    const stamp = reviewStamp(base);
    expect(reviewStamp({ ...base })).toBe(stamp);
    for (const next of [
      { ...base, status: "approved" },
      { ...base, reviewCycle: 2 },
      { ...base, versions: { ...base.versions, live: 4 } },
      { ...base, description: "Why this change" },
      {
        ...base,
        verdicts: [
          {
            userId: "u_bob",
            decision: "approved" as const,
            stale: false,
            dateCreated: null,
            name: "Bob",
          },
        ],
      },
    ]) {
      expect(reviewStamp(next)).not.toBe(stamp);
    }
  });
});

describe("compactAge", () => {
  const now = Date.parse("2026-10-27T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms);
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it("says now for under a minute, and for a clock that runs ahead", () => {
    expect(compactAge(ago(0), now)).toBe("now");
    expect(compactAge(ago(59_000), now)).toBe("now");
    expect(compactAge(ago(-5 * MIN), now)).toBe("now");
  });

  it("uses one unit with no suffix", () => {
    expect(compactAge(ago(5 * MIN), now)).toBe("5m");
    expect(compactAge(ago(2 * HOUR + 59 * MIN), now)).toBe("2h");
    expect(compactAge(ago(4 * DAY), now)).toBe("4d");
    expect(compactAge(ago(6 * DAY + 23 * HOUR), now)).toBe("6d");
    expect(compactAge(ago(7 * DAY), now)).toBe("1w");
    expect(compactAge(ago(400 * DAY), now)).toBe("1y");
  });

  it("takes an ISO string", () => {
    expect(compactAge("2026-10-27T07:00:00Z", now)).toBe("5h");
  });
});

const asked = (
  name: string,
  userId: string,
  state: ReviewViewReviewer["state"],
): ReviewViewReviewer => ({
  type: "user",
  userId,
  name,
  state,
  kind: state === "awaiting" ? "ask" : "user",
  previousState: null,
  viaTeamId: null,
  canApprove: true,
  requiredByPolicy: false,
  askedById: null,
  askAnswered: false,
});

const verdict = (
  name: string,
  decision: "approved" | "changes-requested",
  dateCreated: string,
  stale = false,
): ReviewRequestView["verdicts"][number] => ({
  userId: `u_${name}`,
  name,
  decision,
  stale,
  dateCreated,
});

describe("joinNames", () => {
  it("joins names as a sentence", () => {
    expect(joinNames([])).toBe("");
    expect(joinNames(["Bob"])).toBe("Bob");
    expect(joinNames(["Bob", "Carol"])).toBe("Bob and Carol");
    expect(joinNames(["Bob", "Carol", "Dave"])).toBe("Bob, Carol and Dave");
    expect(joinNames(["Bob", "Carol"], "or")).toBe("Bob or Carol");
  });
});

describe("reviewTodoSummary", () => {
  it("asks for one approval from any reviewer still waited on", () => {
    expect(
      reviewTodoSummary({
        status: "pending-review",
        reviewers: [
          asked("Bob", "u_bob", "awaiting"),
          asked("Carol", "u_carol", "awaiting"),
          asked("Dave", "u_dave", "awaiting"),
        ],
        verdicts: [],
      }),
    ).toEqual({
      tone: "waiting",
      detail: "One approval needed from Bob, Carol or Dave",
    });
    expect(
      reviewTodoSummary({
        status: "pending-review",
        reviewers: [asked("Bob", "u_bob", "awaiting")],
        verdicts: [],
      }).detail,
    ).toBe("Approval needed from Bob");
  });

  it("names who requested changes, leaving out stale verdicts", () => {
    expect(
      reviewTodoSummary({
        status: "changes-requested",
        reviewers: [],
        verdicts: [
          verdict("Bob", "changes-requested", "2026-11-05T10:00:00Z"),
          verdict("Dave", "changes-requested", "2026-11-04T10:00:00Z", true),
        ],
      }),
    ).toEqual({ tone: "changes", detail: "Bob requested changes" });
  });

  it("credits the latest approval", () => {
    const summary = reviewTodoSummary({
      status: "approved",
      reviewers: [],
      verdicts: [
        verdict("Bob", "approved", "2026-11-04T10:00:00Z"),
        verdict("Carol", "approved", "2026-11-05T10:00:00Z"),
      ],
    });
    expect(summary.tone).toBe("approved");
    expect(summary.detail).toMatch(/^Carol approved /);
  });

  it("has nothing to say about a draft", () => {
    expect(
      reviewTodoSummary({ status: "draft", reviewers: [], verdicts: [] }),
    ).toEqual({ tone: "draft", detail: null });
  });
});

const comment = (
  id: string,
  author: string,
  decision: ReviewComment["decision"],
  dateCreated: string,
  over: Partial<ReviewComment> = {},
): ReviewComment => ({
  id,
  author: { id: `u_${author}`, name: author },
  text: "Some text",
  dateCreated,
  anchor: null,
  decision,
  resolved: false,
  anchorMissing: false,
  deleted: false,
  ...over,
});

describe("commentThreads", () => {
  const request: ReviewEvent = {
    id: "req",
    userId: "u_Alice",
    name: "Alice",
    verb: "requested review",
    comment: "",
    date: "2026-11-05T06:00:00Z",
  };
  const withRequest = { events: [request], withdrawn: [], logs: [] };
  const changes = comment(
    "v1",
    "Bob",
    "request-changes",
    "2026-11-05T09:00:00Z",
  );
  const reply = comment("r1", "Alice", "comment", "2026-11-05T09:30:00Z", {
    anchor: { type: "comment", id: "v1" },
  });
  const replyToReply = comment("r2", "Bob", "comment", "2026-11-05T09:40:00Z", {
    anchor: { type: "comment", id: "r1" },
  });
  const ruleComment = comment("p1", "Dave", "comment", "2026-11-05T08:00:00Z", {
    anchor: { type: "rule", env: "production", ruleId: "fr_1" },
  });
  const view = {
    comments: [changes, reply, replyToReply, ruleComment],
    verdicts: [
      verdict("Bob", "changes-requested", "2026-11-05T09:00:00Z"),
      verdict("Carol", "approved", "2026-11-05T07:00:00Z"),
    ],
  };
  it("nests replies under the first comment, threads and replies oldest first", () => {
    const shape = commentThreads({ view, history: withRequest }).map((i) =>
      i.kind === "comment"
        ? [i.comment.id, i.replies.map((r) => r.id)]
        : [i.event.id],
    );
    expect(shape).toEqual([
      ["req"],
      ["verdict:u_Carol:2026-11-05T07:00:00Z", []],
      ["p1", []],
      ["v1", ["r1", "r2"]],
    ]);
  });

  it("dates a thread by its latest reply", () => {
    const items = commentThreads({
      view: {
        comments: [reply, changes, ruleComment],
        verdicts: view.verdicts,
      },
      history: NO_HISTORY,
    }).flatMap((i) => (i.kind === "comment" ? [i] : []));
    expect(lastSaidAt(items.find((i) => i.comment.id === "v1")!)).toBe(
      reply.dateCreated,
    );
  });

  it("keeps reactions off the thread, on the comment they react to", () => {
    const react = (id: string, on: string, at: string, text = "👍") =>
      comment(id, "Carol", "comment", at, {
        text,
        anchor: { type: "comment", id: on, reaction: true },
      });
    const first = react("x1", "r1", "2026-11-05T09:50:00Z");
    const second = react("x2", "r1", "2026-11-05T09:45:00Z", "🎉");
    const items = commentThreads({
      view: { comments: [changes, reply, first, second], verdicts: [] },
      history: NO_HISTORY,
    });
    const thread = items.find(
      (i) => i.kind === "comment" && i.comment.id === "v1",
    );
    expect(thread).toMatchObject({
      replies: [reply],
      reactions: { r1: [second, first] },
    });
    expect(items).toHaveLength(1);
    expect(commentsIn(items)).toBe(2);
  });

  it("keeps replies under a deleted comment's placeholder", () => {
    const placeholder = comment("d1", "", "comment", "2026-11-05T10:00:00Z", {
      author: null,
      text: "",
      deleted: true,
    });
    const orphan = comment("r3", "Alice", "comment", "2026-11-05T10:10:00Z", {
      anchor: { type: "comment", id: "d1" },
    });
    const items = commentThreads({
      view: { comments: [placeholder, orphan], verdicts: [] },
      history: NO_HISTORY,
    });
    expect(
      items.map((i) => i.kind === "comment" && [i.comment.id, i.replies]),
    ).toEqual([["d1", [orphan]]]);
    expect(commentsIn(items)).toBe(1);
  });

  it("shows a verdict without a comment once, as its own line", () => {
    const items = commentThreads({ view, history: NO_HISTORY });
    const carol = items.filter(
      (i) => i.kind === "comment" && i.comment.author?.name === "Carol",
    );
    expect(carol).toHaveLength(1);
    expect(carol[0]).toMatchObject({
      comment: { decision: "approve", text: "" },
    });
    // Bob's verdict is his comment, not a second line.
    expect(items).toHaveLength(3);
  });

  it("draws no line for a stale verdict", () => {
    expect(
      commentThreads({
        view: {
          comments: [],
          verdicts: [verdict("Bob", "approved", "2026-11-05T01:00:00Z", true)],
        },
        history: NO_HISTORY,
      }),
    ).toEqual([]);
  });

  it("narrows to an anchor without the request lines", () => {
    const items = commentThreads({
      view,
      history: withRequest,
      matches: (c) => c.anchor?.type === "rule",
    });
    expect(items.map((i) => i.kind === "comment" && i.comment.id)).toEqual([
      "p1",
    ]);
  });

  it("marks a withdrawn verdict and brings back one the engine dropped", () => {
    const dropped = comment(
      "act_1-verdict",
      "Dave",
      "approve",
      "2026-11-05T05:00:00Z",
      { text: "" },
    );
    const items = commentThreads({
      view,
      history: { events: [], withdrawn: [changes, dropped], logs: [] },
    });
    const flags = items.flatMap((i) =>
      i.kind === "comment" ? [[i.comment.id, i.withdrawn]] : [],
    );
    expect(flags).toEqual([
      ["act_1-verdict", true],
      ["verdict:u_Carol:2026-11-05T07:00:00Z", false],
      ["p1", false],
      ["v1", true],
    ]);
  });

  it("marks a verdict stale once it no longer counts", () => {
    const earlier = comment("v0", "Bob", "approve", "2026-11-04T09:00:00Z");
    const stale = (verdicts: typeof view.verdicts) =>
      commentThreads({
        view: { comments: [earlier], verdicts },
        history: NO_HISTORY,
      }).flatMap((i) =>
        i.kind === "comment" ? [[i.stale, i.superseded]] : [],
      );
    expect(stale([verdict("Bob", "approved", "2026-11-04T09:00:00Z")])).toEqual(
      [[false, false]],
    );
    expect(
      stale([verdict("Bob", "approved", "2026-11-04T09:00:00Z", true)]),
    ).toEqual([[true, true]]);
    expect(stale([])).toEqual([[true, true]]);
  });

  it("finds the thread that shows a reply", () => {
    const last = commentThreads({ view, history: NO_HISTORY }).at(-1)!;
    expect(threadHas(last, "r2")).toBe(true);
    expect(threadHas(last, "p1")).toBe(false);
  });
});

describe("supersededVerdicts", () => {
  const at = (h: number) => `2026-11-05T0${h}:00:00Z`;

  it("replaces an approval with the reviewer's later change request", () => {
    const ids = supersededVerdicts([
      comment("a1", "Bob", "approve", at(1)),
      comment("c1", "Bob", "request-changes", at(2)),
    ]);
    expect([...ids]).toEqual(["a1"]);
  });

  it("keeps each change request until a later approval", () => {
    const ids = supersededVerdicts([
      comment("c1", "Bob", "request-changes", at(1)),
      comment("c2", "Bob", "request-changes", at(2)),
      comment("a1", "Bob", "approve", at(3)),
      comment("c3", "Bob", "request-changes", at(4)),
    ]);
    expect([...ids].sort()).toEqual(["a1", "c1", "c2"]);
  });

  it("ignores other reviewers and plain comments", () => {
    const ids = supersededVerdicts([
      comment("a1", "Bob", "approve", at(1)),
      comment("x1", "Bob", "comment", at(2)),
      comment("c1", "Carol", "request-changes", at(3)),
    ]);
    expect(ids.size).toBe(0);
  });
});

describe("verdictThread", () => {
  const at = (h: number) => `2026-11-05T0${h}:00:00Z`;
  const standing = (
    decision: "approved" | "changes-requested",
    comments: ReviewComment[],
  ) => {
    const author = comments[0].author;
    const verdict = {
      userId: author?.id ?? "",
      name: author?.name ?? "",
      decision,
      dateCreated: comments[comments.length - 1].dateCreated,
      stale: false,
    };
    const threads = commentThreads({
      view: { verdicts: [verdict], comments },
      history: NO_HISTORY,
    }).flatMap((item) => (item.kind === "comment" ? [{ item }] : []));
    return verdictThread(threads, verdict)?.item.comment.id;
  };

  it("skips an approval the reviewer has since gone back on", () => {
    expect(
      standing("approved", [
        comment("a1", "Bob", "approve", at(1)),
        comment("c1", "Bob", "request-changes", at(2)),
        comment("a2", "Bob", "approve", at(3)),
      ]),
    ).toBe("a2");
  });

  it("takes the newest of several open change requests", () => {
    expect(
      standing("changes-requested", [
        comment("c1", "Bob", "request-changes", at(1)),
        comment("c2", "Bob", "request-changes", at(2)),
      ]),
    ).toBe("c2");
  });
});

describe("anchor labels", () => {
  it("turns a field name into words", () => {
    expect(humanizeField("defaultValue")).toBe("Default value");
    expect(humanizeField("values")).toBe("Values");
    expect(humanizeField("environmentsEnabled")).toBe("Environments enabled");
  });

  it("names a field anchor by its field", () => {
    expect(anchorFieldLabel({ type: "field", field: "defaultValue" })).toBe(
      "Default value",
    );
  });

  it("names the metadata field after the General card", () => {
    expect(anchorFieldLabel({ type: "field", field: "metadata" })).toBe(
      "General",
    );
    expect(anchorFieldLabel({ type: "path", path: "/metadata" })).toBe(
      "General",
    );
  });

  it("names an environment switched on or off", () => {
    expect(envToggleField("production")).toBe("environmentsEnabled.production");
    expect(
      anchorFieldLabel({ type: "field", field: envToggleField("production") }),
    ).toBe("production environment");
  });

  it("names anything within a ramp change as the ramp schedule", () => {
    const field = rampField("rs_1");
    expect(anchorFieldLabel({ type: "field", field })).toBe("Ramp schedule");
    expect(
      anchorFieldLabel({
        type: "path",
        path: `/${field}/startActions/0/patch/allEnvironments`,
      }),
    ).toBe("Ramp schedule");
  });

  it("names a path anchor by its last step", () => {
    expect(anchorFieldLabel({ type: "path", path: "/values" })).toBe("Values");
    expect(anchorFieldLabel({ type: "path", path: "/schema/maxItems" })).toBe(
      "Max items",
    );
    expect(anchorFieldLabel({ type: "path", path: "" })).toBe("Changes");
    expect(anchorFieldLabel({ type: "path", path: "/value/large/1" })).toBe(
      "Large",
    );
  });
});

describe("reviewHref", () => {
  it("lands on the entity page's Review & Publish tab, on the revision", () => {
    expect(reviewHref({ type: "feature", key: "my flag" }, 4)).toBe(
      "/features/my%20flag?v=4#review",
    );
    expect(reviewHref({ type: "constant", key: "k" }, 2)).toBe(
      "/constants/k?v=2#review",
    );
    expect(reviewHref({ type: "saved-group", key: "grp_1" }, null)).toBe(
      "/saved-groups/grp_1#review",
    );
  });

  it("keeps what the link points at", () => {
    expect(
      reviewHref({ type: "config", key: "c" }, 3, {
        anchor: "comment:abc",
        comment: "abc",
      }),
    ).toBe("/configs/c?v=3&anchor=comment%3Aabc&comment=abc#review");
  });

  it("has nowhere to go without a known entity", () => {
    expect(reviewHref(null, 1)).toBeNull();
    expect(reviewHref({ type: "experiment", key: "e" }, 1)).toBeNull();
    expect(reviewHref({ type: "toString", key: "e" }, 1)).toBeNull();
  });

  it("reaches every entity a generic review can belong to", () => {
    expect(reviewHref({ type: "sdk-connection", key: "sdk_abc" }, 7)).toBe(
      "/sdks/sdk_abc?v=7#review",
    );
    expect(entityNoun("sdk-connection")).toBe("SDK Connection");
  });
});

describe("revertChoice", () => {
  it("rolls the live revision back to the one before it", () => {
    expect(
      revertChoice({
        isLive: true,
        isPublished: true,
        self: "v5",
        previousPublished: "v4",
      }),
    ).toEqual({ label: "Roll back", target: "v4" });
    expect(
      revertChoice({
        isLive: true,
        isPublished: true,
        self: "v1",
        previousPublished: null,
      }),
    ).toBeNull();
  });

  it("reverts to an earlier published revision, and not to anything else", () => {
    expect(
      revertChoice({
        isLive: false,
        isPublished: true,
        self: "v3",
        previousPublished: null,
      }),
    ).toEqual({ label: "Revert to this revision", target: "v3" });
    expect(
      revertChoice({
        isLive: false,
        isPublished: false,
        self: "v6",
        previousPublished: "v4",
      }),
    ).toBeNull();
  });
});

describe("previousPublishedFeatureVersion", () => {
  const list = [
    { version: 1, status: "published", datePublished: "2026-01-01" },
    { version: 2, status: "discarded", datePublished: null },
    { version: 3, status: "published", datePublished: "2026-03-01" },
    { version: 4, status: "published", datePublished: "2026-02-01" },
    { version: 5, status: "draft" },
  ];

  it("is the latest published before live, by publish date", () => {
    expect(previousPublishedFeatureVersion(list, 3)).toBe(4);
    expect(previousPublishedFeatureVersion(list, 4)).toBe(1);
  });

  it("is null for the first published revision", () => {
    expect(previousPublishedFeatureVersion(list, 1)).toBeNull();
  });
});

describe("mergedNewestFirst", () => {
  it("keeps merged revisions, newest first", () => {
    expect(
      mergedNewestFirst([
        { id: "a", status: "merged", dateUpdated: "2026-01-01" },
        { id: "b", status: "discarded", dateUpdated: "2026-05-01" },
        { id: "c", status: "merged", dateUpdated: "2026-03-01" },
      ]).map((r) => r.id),
    ).toEqual(["c", "a"]);
  });

  it("orders by merge date, so a later comment does not make a revision live", () => {
    const merged = (id: string, at: string, updated: string, version = 1) => ({
      id,
      status: "merged",
      version,
      dateUpdated: updated,
      resolution: { dateCreated: at },
    });
    expect(
      mergedNewestFirst([
        merged("v1", "2026-01-01", "2026-04-01", 1),
        merged("v3", "2026-03-01", "2026-03-01", 3),
        merged("v2", "2026-03-01", "2026-03-01", 2),
      ]).map((r) => r.id),
    ).toEqual(["v3", "v2", "v1"]);
  });
});

describe("reviewHistory", () => {
  const user = (name: string) => ({
    type: "dashboard" as const,
    id: `u_${name}`,
    name,
    email: `${name.toLowerCase()}@example.com`,
  });
  const log = (
    id: string,
    name: string,
    action: string,
    timestamp: string,
    value = "",
  ) => ({
    id,
    user: user(name),
    timestamp: timestamp as unknown as Date,
    action,
    subject: "",
    value,
  });
  const nameOf = (u: EventUser) => (u?.type === "dashboard" ? u.name : "");

  it("returns every log oldest first, however the engine ordered them", () => {
    const { logs } = reviewHistory(
      [
        log("b", "Alice", "Review Requested", "2026-11-05T02:00:00Z"),
        log("c", "Bob", "Comment", "2026-11-05T03:00:00Z"),
        log("a", "Bob", "Comment", "2026-11-05T01:00:00Z"),
      ],
      nameOf,
    );
    expect(logs.map((l) => l.id)).toEqual(["a", "b", "c"]);
  });

  it("turns lifecycle entries into lines, oldest first, and skips edits", () => {
    const { events } = reviewHistory(
      [
        log("5", "Alice", "publish", "2026-11-05T05:00:00Z"),
        log(
          "1",
          "Alice",
          "Review Requested",
          "2026-11-05T01:00:00Z",
          JSON.stringify({ comment: "Please look" }),
        ),
        log("2", "Alice", "edit default value", "2026-11-05T02:00:00Z"),
        log("3", "Alice", "Recall Review", "2026-11-05T03:00:00Z"),
        log("4", "Alice", "cancel scheduled publish", "2026-11-05T04:00:00Z"),
        log("6", "Bob", "Comment", "2026-11-05T06:00:00Z"),
      ],
      nameOf,
    );
    expect(events.map((e) => [e.id, e.name, e.verb, e.comment])).toEqual([
      ["1", "Alice", "requested review", "Please look"],
      ["3", "Alice", "recalled their review request", ""],
      ["4", "Alice", "canceled the publish schedule", ""],
      ["5", "Alice", "published this revision", ""],
    ]);
  });

  it("finds a verdict its reviewer withdrew", () => {
    const { withdrawn, events } = reviewHistory(
      [
        log("a1", "Bob", "Approved", "2026-11-05T01:00:00Z"),
        log("u1", "Bob", "Undo Review", "2026-11-05T02:00:00Z"),
        log("a2", "Bob", "Approved", "2026-11-05T03:00:00Z"),
        log("c1", "Carol", "Requested Changes", "2026-11-05T03:30:00Z"),
        log("u2", "Dave", "Undo Review", "2026-11-05T04:00:00Z"),
      ],
      nameOf,
    );
    expect(withdrawn.map((c) => [c.id, c.decision, c.author?.name])).toEqual([
      ["a1", "approve", "Bob"],
    ]);
    expect(events.map((e) => e.verb)).toEqual([
      "withdrew their review",
      "withdrew their review",
    ]);
  });

  it("keeps a withdrawn verdict whose card was deleted only as a placeholder", () => {
    const { withdrawn } = reviewHistory(
      [
        log(
          "a1",
          "Bob",
          "Approved",
          "2026-11-05T01:00:00Z",
          JSON.stringify({ comment: "Ship it", commentDeleted: true }),
        ),
        log("u1", "Bob", "Undo Review", "2026-11-05T02:00:00Z"),
      ],
      nameOf,
    );
    expect(withdrawn).toEqual([
      expect.objectContaining({
        id: "a1",
        author: null,
        text: "",
        decision: "comment",
        deleted: true,
      }),
    ]);
  });

  it("does not count an Undo Review after a new request", () => {
    const { withdrawn } = reviewHistory(
      [
        log("a1", "Bob", "Approved", "2026-11-05T01:00:00Z"),
        log("r1", "Alice", "Review Requested", "2026-11-05T02:00:00Z"),
        log("u1", "Bob", "Undo Review", "2026-11-05T03:00:00Z"),
      ],
      nameOf,
    );
    expect(withdrawn).toEqual([]);
  });
});

describe("sideLabels", () => {
  const versions = { draft: 4, base: 2, live: 5 };

  it.each([
    ["draft", { before: "Live · v5", after: "Draft · v4" }],
    ["merged", { before: "Before · v2", after: "Published · v4" }],
    ["discarded", { before: "Before · v2", after: "Discarded · v4" }],
  ])("names both sides of a %s revision", (status, labels) => {
    expect(sideLabels({ status, versions })).toEqual(labels);
  });
});

describe("reviewVersions", () => {
  const versions = { draft: 4, base: 2, live: 5 };

  it("compares an open draft with what is live now", () => {
    expect(reviewVersions({ status: "draft", versions })).toEqual({
      before: "v5",
      after: "v4",
    });
  });

  it("compares a closed request with its base", () => {
    expect(reviewVersions({ status: "discarded", versions })).toEqual({
      before: "v2",
      after: "v4",
    });
  });

  it("says live where no version is known", () => {
    expect(
      reviewVersions({
        status: "merged",
        versions: { draft: 2, base: null, live: null },
      }).before,
    ).toBe("live");
  });
});

describe("keyPath", () => {
  it("escapes the key as a JSON Pointer segment", () => {
    expect(keyPath("value", "timeout")).toBe("/value/timeout");
    expect(keyPath("value", "a/b~c")).toBe("/value/a~1b~0c");
  });
});

describe("a retracted generic verdict's card", () => {
  const retracted = (payload: Record<string, unknown>) =>
    ({
      reviews: [],
      activityLog: [
        {
          id: "act_1",
          userId: "u_Bob",
          action: "review-retracted",
          description: JSON.stringify({
            decision: "approve",
            verdictDate: "2026-11-05T01:00:00Z",
            ...payload,
          }),
          dateCreated: new Date("2026-11-05T02:00:00Z"),
        },
      ],
    }) as unknown as Parameters<typeof revisionTimelineLogs>[0];
  const history = (payload: Record<string, unknown>) =>
    reviewHistory(
      revisionTimelineLogs(retracted(payload), () => ({ name: "Bob" })),
      () => "Bob",
    );
  const reply = comment("r1", "Alice", "comment", "2026-11-05T03:00:00Z", {
    anchor: { type: "comment", id: "v1" },
  });
  const threads = (payload: Record<string, unknown>, comments = [reply]) =>
    commentThreads({
      view: { comments, verdicts: [] },
      history: history(payload),
    }).flatMap((i) =>
      i.kind === "comment" ? [[i.comment.id, i.comment.deleted]] : [],
    );

  it("leaves reactions out of the history", () => {
    const review = (id: string, anchor?: object) => ({
      id,
      userId: "u_bob",
      decision: "comment",
      comment: id,
      dateCreated: new Date("2026-11-05T01:00:00Z"),
      anchor,
    });
    const logs = revisionTimelineLogs(
      {
        reviews: [
          review("c1"),
          review("r1", { type: "comment", id: "c1", reaction: true }),
        ],
        activityLog: [],
      } as unknown as Parameters<typeof revisionTimelineLogs>[0],
      () => ({ name: "Bob" }),
    );
    expect(logs.map((l) => l.id)).toEqual(["c1"]);
  });

  it("goes by the verdict's id, so replies to it stay in its thread", () => {
    expect(threads({ reviewId: "v1" })).toEqual([["v1", false]]);
  });

  it("is a placeholder once deleted, while it has replies", () => {
    expect(threads({ reviewId: "v1", commentDeleted: true })).toEqual([
      ["v1", true],
    ]);
  });

  it("is gone once deleted, with nothing replying to it", () => {
    expect(threads({ reviewId: "v1", commentDeleted: true }, [])).toEqual([]);
  });

  it("keeps the old id for retractions recorded without the verdict's", () => {
    expect(threads({}, [])).toEqual([["act_1-verdict", false]]);
  });

  it("keeps its note and the line it was on", () => {
    const anchor = { type: "path", path: "/defaultValue" };
    const [withdrawn] = history({
      reviewId: "v1",
      comment: "Needs a lower rollout",
      anchor,
    }).withdrawn;
    expect(withdrawn).toMatchObject({ text: "Needs a lower rollout", anchor });
  });

  it("can't be edited, with no entry left to save to", () => {
    const item = commentThreads({
      view: { comments: [], verdicts: [] },
      history: history({ reviewId: "v1", comment: "Too risky" }),
    }).find((i) => i.kind === "comment");
    expect(item).toMatchObject({ readOnly: true });
  });
});

describe("expandJsonStrings", () => {
  it("opens up strings holding JSON objects or lists, at any depth", () => {
    expect(
      expandJsonStrings({
        value: '{"a":[1,"{\\"b\\":2}"]}',
        variations: [{ value: "[1, 2]" }],
      }),
    ).toEqual({ value: { a: [1, { b: 2 }] }, variations: [{ value: [1, 2] }] });
  });

  it("leaves other strings, and ones that don't parse, as they are", () => {
    expect(
      expandJsonStrings({ a: "true", b: "12", c: "{not json", d: "hi" }),
    ).toEqual({ a: "true", b: "12", c: "{not json", d: "hi" });
  });
});
