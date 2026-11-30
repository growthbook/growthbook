import type { RequestedReviewer } from "shared/validators";
import type { ReviewerVerdict } from "shared/enterprise";
import {
  classifyRow,
  decodeInboxCursor,
  groupByParent,
  InboxItem,
  matchesInboxQuery,
  sortAndPage,
} from "back-end/src/reviews/inbox";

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
