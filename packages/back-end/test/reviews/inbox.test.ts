import type { RequestedReviewer } from "shared/validators";
import type { ReviewerVerdict } from "shared/enterprise";
import { ANY_REVIEW_FOOTPRINT } from "shared/util";
import { NO_ENVIRONMENT_BINDING } from "shared/permissions";
import {
  classifyRow,
  decodeInboxCursor,
  groupByParent,
  InboxItem,
  matchesInboxQuery,
  mayReviewUnasked,
  selectInboxPage,
  sortAndPage,
} from "back-end/src/reviews/inbox";
import { reviewInboxFilter } from "back-end/src/models/reviewInboxFilter";

const ask = (
  type: "user" | "team",
  id: string,
  extra: Partial<RequestedReviewer> = {},
): RequestedReviewer =>
  ({
    ...(type === "user" ? { type, userId: id } : { type, teamId: id }),
    requestedByUserId: "u_priya",
    dateRequested: new Date(),
    dateRemoved: null,
    ...extra,
  }) as RequestedReviewer;
const membersOf = (teamId: string) =>
  teamId === "team_a" ? ["u_guy", "u_sam"] : [];
const base = {
  authorId: "u_priya",
  me: "u_guy",
  myTeamIds: ["team_a"],
  membersOf,
  canReview: false,
};
const verdict = (
  userId: string,
  decision: ReviewerVerdict["decision"],
  stale = false,
): ReviewerVerdict => ({ userId, decision, stale });

describe("classifyRow", () => {
  const reviewStatuses = ["pending-review", "changes-requested", "approved"];

  it.each(reviewStatuses)("asks me directly while %s", (status) => {
    expect(
      classifyRow({
        ...base,
        status,
        reviewers: [ask("user", "u_guy")],
        verdicts: [],
      }),
    ).toBe("need");
  });

  it("is not mine before review is requested", () => {
    expect(
      classifyRow({
        ...base,
        status: "draft",
        reviewers: [ask("user", "u_guy")],
        verdicts: [],
      }),
    ).toBeNull();
  });

  it("drops a removed ask", () => {
    expect(
      classifyRow({
        ...base,
        status: "pending-review",
        reviewers: [ask("user", "u_guy", { dateRemoved: new Date() })],
        verdicts: [],
      }),
    ).toBeNull();
  });

  it("asks my team until another member approves", () => {
    const input = {
      ...base,
      status: "pending-review",
      reviewers: [ask("team", "team_a")],
    };
    expect(classifyRow({ ...input, verdicts: [] })).toBe("need");
    expect(
      classifyRow({ ...input, verdicts: [verdict("u_sam", "approved")] }),
    ).toBeNull();
  });

  it("is done once I gave an active verdict", () => {
    for (const decision of ["approved", "changes-requested"] as const) {
      expect(
        classifyRow({
          ...base,
          status: "pending-review",
          reviewers: [ask("user", "u_guy")],
          verdicts: [verdict("u_guy", decision)],
        }),
      ).toBeNull();
    }
  });

  it("asks for another look when I am asked again after my verdict", () => {
    expect(
      classifyRow({
        ...base,
        status: "changes-requested",
        reviewers: [ask("user", "u_guy")],
        verdicts: [
          {
            ...verdict("u_guy", "changes-requested"),
            dateCreated: new Date("2026-10-19T10:00:00Z"),
          },
        ],
      }),
    ).toBe("again");
  });

  it("asks again when my verdict went stale", () => {
    expect(
      classifyRow({
        ...base,
        status: "pending-review",
        reviewers: [ask("user", "u_guy")],
        verdicts: [verdict("u_guy", "approved", true)],
      }),
    ).toBe("again");
  });

  it.each([
    ["draft", "yours"],
    ["changes-requested", "yours"],
    ["pending-review", "waiting"],
    ["approved", "ready"],
  ])("puts my own %s draft in %s", (status, lane) => {
    expect(
      classifyRow({
        ...base,
        authorId: "u_guy",
        status,
        reviewers: [ask("user", "u_sam")],
        verdicts: [],
      }),
    ).toBe(lane);
  });

  it("ignores rows that are neither mine nor asked of me", () => {
    expect(
      classifyRow({
        ...base,
        status: "pending-review",
        reviewers: [ask("user", "u_sam"), ask("team", "team_other")],
        verdicts: [],
      }),
    ).toBeNull();
  });

  describe("a request that asks nobody", () => {
    const unasked = {
      ...base,
      status: "pending-review",
      reviewers: [] as RequestedReviewer[],
      verdicts: [] as ReviewerVerdict[],
    };

    it("needs the review of everyone who may review it", () => {
      expect(classifyRow({ ...unasked, canReview: true })).toBe("need");
      expect(classifyRow({ ...unasked, canReview: false })).toBeNull();
    });

    it("counts asks that were removed as no ask", () => {
      expect(
        classifyRow({
          ...unasked,
          canReview: true,
          reviewers: [ask("user", "u_sam", { dateRemoved: new Date() })],
        }),
      ).toBe("need");
    });

    it("leaves my lane once I gave a verdict, and comes back when it goes stale", () => {
      const reviewed = { ...unasked, canReview: true };
      expect(
        classifyRow({ ...reviewed, verdicts: [verdict("u_guy", "approved")] }),
      ).toBeNull();
      expect(
        classifyRow({
          ...reviewed,
          verdicts: [verdict("u_guy", "approved", true)],
        }),
      ).toBe("again");
    });

    it("is not open before review is requested, nor to its author", () => {
      expect(
        classifyRow({ ...unasked, canReview: true, status: "draft" }),
      ).toBeNull();
      expect(
        classifyRow({ ...unasked, canReview: true, authorId: "u_guy" }),
      ).toBe("waiting");
    });

    it("stays closed to a reviewer when someone else was asked", () => {
      expect(
        classifyRow({
          ...unasked,
          canReview: true,
          reviewers: [ask("user", "u_sam")],
        }),
      ).toBeNull();
    });
  });
});

describe("mayReviewUnasked", () => {
  const permissions = () => ({
    canReviewFeatureDrafts: jest.fn(() => true),
    canRevisionAction: jest.fn(() => true),
    canUpdateSDKConnection: jest.fn(() => true),
  });

  it("asks a Feature Flag's primary and governing Projects", () => {
    const p = permissions();
    expect(
      mayReviewUnasked(p, { engine: "feature", projects: ["prj_a", "prj_b"] }),
    ).toBe(true);
    expect(p.canReviewFeatureDrafts).toHaveBeenCalledWith(
      { project: "prj_a" },
      ANY_REVIEW_FOOTPRINT,
      ["prj_b"],
    );
  });

  it("asks for review rights on Saved Groups, Constants and Configs", () => {
    const p = permissions();
    p.canRevisionAction.mockReturnValue(false);
    expect(
      mayReviewUnasked(p, {
        engine: "generic",
        type: "config",
        projects: ["prj_a"],
      }),
    ).toBe(false);
    expect(p.canRevisionAction).toHaveBeenCalledWith(
      "config",
      "review",
      { projects: ["prj_a"] },
      NO_ENVIRONMENT_BINDING,
    );
  });

  it("asks an SDK Connection's manage right, in any environment", () => {
    const p = permissions();
    mayReviewUnasked(p, {
      engine: "generic",
      type: "sdk-connection",
      projects: [],
    });
    expect(p.canUpdateSDKConnection).toHaveBeenCalledWith(
      { projects: [], environment: "" },
      { projects: [], environment: "" },
    );
    expect(p.canRevisionAction).not.toHaveBeenCalled();
  });
});

describe("reviewInboxFilter", () => {
  const filter = reviewInboxFilter({
    keys: ["user:u_guy", "team:team_a"],
    userId: "u_guy",
    authorField: "authorId",
  });
  const inReview = { $in: ["pending-review", "changes-requested", "approved"] };

  it("finds requests asked of me or my teams, while in review", () => {
    expect(filter.$or).toContainEqual({
      status: inReview,
      reviewerKeys: { $in: ["user:u_guy", "team:team_a"] },
    });
  });

  it("finds requests that ask nobody, including ones from before asks existed", () => {
    expect(filter.$or).toContainEqual({
      status: inReview,
      "reviewerKeys.0": { $exists: false },
    });
  });

  it("finds my own open drafts, by each engine's author field", () => {
    expect(filter.$or).toContainEqual({
      status: {
        $in: ["draft", "approved", "changes-requested", "pending-review"],
      },
      authorId: "u_guy",
    });
    expect(
      reviewInboxFilter({
        keys: [],
        userId: "u_guy",
        authorField: "createdBy.id",
      }).$or,
    ).toContainEqual(expect.objectContaining({ "createdBy.id": "u_guy" }));
  });
});

describe("sortAndPage", () => {
  const item = (ref: string, iso: string): InboxItem => ({
    engine: "feature",
    ref,
    target: {
      type: "feature",
      id: ref.split(":")[0],
      version: Number(ref.split(":")[1]),
    },
    lane: "need",
    status: "pending-review",
    name: ref,
    title: null,
    parent: { type: "feature", key: ref.split(":")[0], name: "" },
    author: null,
    reviewers: [],
    reviewRequestedAt: null,
    lastActivityAt: new Date(iso),
    environments: [],
    commentCount: 0,
  });
  const items = [
    item("a:1", "2026-10-01T00:00:00Z"),
    item("b:1", "2026-10-03T00:00:00Z"),
    item("a:2", "2026-10-02T00:00:00Z"),
  ];

  it("sorts by last activity and pages with a cursor", () => {
    const first = sortAndPage(items, null, 2);
    expect(first.items.map((i) => i.ref)).toEqual(["b:1", "a:2"]);
    const second = sortAndPage(
      items,
      decodeInboxCursor(first.nextCursor ?? ""),
      2,
    );
    expect(second.items.map((i) => i.ref)).toEqual(["a:1"]);
    expect(second.nextCursor).toBeNull();
  });

  it("groups by parent", () => {
    expect(groupByParent(items).map((g) => g.refs)).toEqual([
      ["feature:a:1", "feature:a:2"],
      ["feature:b:1"],
    ]);
  });
});

describe("selectInboxPage", () => {
  // 1,200 requests, one a second; every third one is my own draft.
  const all = Array.from({ length: 1200 }, (_, i) => ({
    engine: "generic" as const,
    ref: `rev_${String(i).padStart(4, "0")}`,
    lastActivityAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
    lane: i % 3 === 0 ? ("yours" as const) : ("need" as const),
    name: `flag-${i}`,
    title: i === 4 ? "Rare change" : null,
    author: { id: "u_priya", name: "Priya" },
  }));

  it("pages through every request in the lane, newest first", () => {
    const seen: string[] = [];
    let cursor = null;
    for (let i = 0; i < 40; i++) {
      const page = selectInboxPage(all, { lane: "need", cursor, limit: 50 });
      seen.push(...page.items.map((r) => r.ref));
      if (!page.nextCursor) break;
      cursor = decodeInboxCursor(page.nextCursor);
    }
    expect(seen).toHaveLength(800);
    expect(new Set(seen).size).toBe(800);
    expect(seen[0]).toBe("rev_1199");
    expect(seen.at(-1)).toBe("rev_0001");
  });

  it("counts every lane, whatever the page and the search", () => {
    const page = selectInboxPage(all, {
      lane: "need",
      q: "flag-2",
      cursor: null,
      limit: 50,
    });
    expect(page.counts).toEqual({
      need: 800,
      again: 0,
      yours: 400,
      waiting: 0,
      ready: 0,
    });
  });

  it("searches every request in the lane, not only the first page", () => {
    // One of the oldest of 800: far past any first page of the lane.
    const page = selectInboxPage(all, {
      lane: "need",
      q: "rare",
      cursor: null,
      limit: 50,
    });
    expect(page.items.map((r) => r.ref)).toEqual(["rev_0004"]);
    expect(page.nextCursor).toBeNull();
  });
});

describe("matchesInboxQuery", () => {
  const item = {
    name: "checkout-banner",
    title: "Raise rollout to 50%",
    author: { id: "u_1", name: "Alice Author" },
  };

  it("finds an item by its name, title or author, ignoring case", () => {
    expect(matchesInboxQuery(item, "CHECKOUT")).toBe(true);
    expect(matchesInboxQuery(item, "rollout")).toBe(true);
    expect(matchesInboxQuery(item, "alice")).toBe(true);
    expect(matchesInboxQuery(item, "bob")).toBe(false);
  });

  it("matches everything on an empty query, and copes with no title or author", () => {
    expect(matchesInboxQuery(item, "  ")).toBe(true);
    expect(
      matchesInboxQuery({ name: "x", title: null, author: null }, "y"),
    ).toBe(false);
  });
});
