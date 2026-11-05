import type {
  ReviewComment,
  ReviewRequestView,
  ReviewViewReviewer,
} from "@/components/Notifications/types";
import {
  commentThreads,
  compactAge,
  joinNames,
  reRequestRef,
  reviewCounts,
  reviewRows,
  reviewTodoSummary,
  threadHas,
  type ReviewRequestEvent,
} from "@/components/ReviewRequests/utils";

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

  it("offers nothing for a stale verdict or an open ask", () => {
    expect(reRequestRef(reviewer({ state: "stale" }))).toBeNull();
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
      }),
    ).toBeNull();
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
  });
});

describe("reviewTodoSummary", () => {
  it("says who a pending review waits on and how many approved", () => {
    expect(
      reviewTodoSummary({
        status: "pending-review",
        reviewers: [
          asked("Carol", "u_carol", "approved"),
          asked("Bob", "u_bob", "awaiting"),
        ],
        verdicts: [],
      }),
    ).toEqual({ tone: "waiting", detail: "Waiting on Bob · 1 of 2 approved" });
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
  anchorMissing: false,
  ...over,
});

const team: ReviewViewReviewer = {
  type: "team",
  teamId: "team_platform",
  kind: "ask",
  name: "Platform",
  state: "awaiting",
  previousState: null,
  viaTeamId: null,
  canApprove: false,
  requiredByPolicy: false,
};

describe("reviewRows", () => {
  const view = {
    reviewers: [
      team,
      asked("Dave", "u_Dave", "approved"),
      asked("Carol", "u_Carol", "approved"),
      asked("Bob", "u_Bob", "changes"),
    ],
    verdicts: [
      verdict("Dave", "approved", "2026-11-05T07:00:00Z"),
      verdict("Carol", "approved", "2026-11-05T08:00:00Z"),
      verdict("Bob", "changes-requested", "2026-11-05T09:00:00Z"),
    ],
    comments: [
      comment("c1", "Carol", "approve", "2026-11-05T08:00:00Z"),
      comment("c2", "Bob", "request-changes", "2026-11-05T09:00:00Z"),
      comment("c3", "Dave", "approve", "2026-11-05T07:00:00Z", { text: "" }),
      comment("c4", "Dave", "comment", "2026-11-05T07:30:00Z"),
    ],
  };

  it("sorts changes requested, approved, then awaiting, newest first", () => {
    expect(reviewRows(view).map((r) => [r.name, r.state])).toEqual([
      ["Bob", "changes"],
      ["Carol", "approved"],
      ["Dave", "approved"],
      ["Platform", "awaiting"],
    ]);
  });

  it("links the verdict's own comment, not a plain one or an empty one", () => {
    const byName = Object.fromEntries(reviewRows(view).map((r) => [r.name, r]));
    expect(byName.Bob.commentId).toBe("c2");
    expect(byName.Carol.commentId).toBe("c1");
    expect(byName.Dave.commentId).toBeNull();
    expect(byName.Platform).toMatchObject({
      team: true,
      date: null,
      commentId: null,
    });
  });

  it("ignores a comment from an earlier verdict", () => {
    const rows = reviewRows({
      reviewers: [asked("Bob", "u_Bob", "approved")],
      verdicts: [verdict("Bob", "approved", "2026-11-05T12:00:00Z")],
      comments: [comment("old", "Bob", "approve", "2026-11-04T12:00:00Z")],
    });
    expect(rows[0].commentId).toBeNull();
  });

  it("counts approvals and change requests among those asked", () => {
    expect(reviewCounts(reviewRows(view))).toEqual({
      asked: 4,
      approved: 2,
      changes: 1,
    });
    expect(
      reviewCounts(
        reviewRows({
          reviewers: [asked("Bob", "u_Bob", "stale"), team],
          verdicts: [],
          comments: [],
        }),
      ),
    ).toEqual({ asked: 1, approved: 0, changes: 0 });
  });
});

describe("commentThreads", () => {
  const request: ReviewRequestEvent = {
    id: "req",
    userId: "u_Alice",
    name: "Alice",
    comment: "",
    date: "2026-11-05T06:00:00Z",
  };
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
  const shape = (filter: "all" | "reviews" | "comments") =>
    commentThreads({ view, requests: [request], filter }).map((i) =>
      i.kind === "comment"
        ? [i.comment.id, i.replies.map((r) => r.id)]
        : [i.event.id],
    );

  it("nests replies under the first comment, oldest first, items newest first", () => {
    expect(shape("all")).toEqual([
      ["v1", ["r1", "r2"]],
      ["p1", []],
      ["verdict:u_Carol:2026-11-05T07:00:00Z", []],
      ["req"],
    ]);
  });

  it("shows a verdict without a comment once, as its own line", () => {
    const items = commentThreads({ view, requests: [], filter: "reviews" });
    const carol = items.find(
      (i) => i.kind === "comment" && i.comment.author?.name === "Carol",
    );
    expect(carol).toMatchObject({
      comment: { decision: "approve", text: "" },
    });
    expect(items).toHaveLength(2);
  });

  it("filters to verdicts or to plain comments, keeping replies", () => {
    expect(shape("reviews")).toEqual([
      ["v1", ["r1", "r2"]],
      ["verdict:u_Carol:2026-11-05T07:00:00Z", []],
    ]);
    expect(shape("comments")).toEqual([["p1", []]]);
  });

  it("narrows to an anchor without the request lines", () => {
    const items = commentThreads({
      view,
      requests: [request],
      filter: "all",
      matches: (c) => c.anchor?.type === "rule",
    });
    expect(items.map((i) => i.kind === "comment" && i.comment.id)).toEqual([
      "p1",
    ]);
  });

  it("finds the thread that shows a reply", () => {
    const [first] = commentThreads({ view, requests: [], filter: "all" });
    expect(threadHas(first, "r2")).toBe(true);
    expect(threadHas(first, "p1")).toBe(false);
  });
});
