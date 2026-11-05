import type {
  ReviewComment,
  ReviewRequestView,
  ReviewViewReviewer,
} from "@/components/Notifications/types";
import {
  compactAge,
  joinNames,
  leadingActivity,
  reRequestRef,
  reviewTodoSummary,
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

describe("leadingActivity", () => {
  const request: ReviewRequestEvent = {
    id: "r1",
    userId: "u_alice",
    name: "Alice",
    comment: "Please look",
    date: "2026-11-05T08:00:00Z",
  };
  const comment = (
    id: string,
    decision: ReviewComment["decision"],
    dateCreated: string,
  ): ReviewComment => ({
    id,
    author: { id: `u_${id}`, name: id },
    text: "",
    dateCreated,
    anchor: null,
    decision,
    anchorMissing: false,
  });
  const approval = comment("carol", "approve", "2026-11-05T09:00:00Z");
  const changes = comment("bob", "request-changes", "2026-11-05T10:00:00Z");

  it("leads with the request when your review is asked for", () => {
    expect(
      leadingActivity(
        {
          status: "pending-review",
          reviewers: [asked("Bob", "u_bob", "awaiting")],
          comments: [approval],
        },
        [request],
        "u_bob",
      ),
    ).toEqual({ kind: "request", event: request });
  });

  it("leads with the verdict that set the status", () => {
    expect(
      leadingActivity(
        {
          status: "changes-requested",
          reviewers: [],
          comments: [changes, comment("x", "comment", "2026-11-05T11:00:00Z")],
        },
        [request],
        "u_alice",
      ),
    ).toEqual({ kind: "verdict", comment: changes });
  });

  it("otherwise leads with whatever came last", () => {
    const view = { status: "pending-review", reviewers: [], comments: [] };
    expect(leadingActivity(view, [request], "u_alice")).toEqual({
      kind: "request",
      event: request,
    });
    expect(
      leadingActivity({ ...view, comments: [approval] }, [request], "u_alice"),
    ).toEqual({ kind: "verdict", comment: approval });
    expect(leadingActivity(view, [], "u_alice")).toBeNull();
  });
});
