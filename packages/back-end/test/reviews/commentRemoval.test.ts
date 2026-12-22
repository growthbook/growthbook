import { standingReviews, type Revision } from "shared/enterprise";
import {
  deleteRevisionThreadEntry,
  featureVerdictStands,
  planCommentRemoval,
  STANDING_VERDICT_MESSAGE,
} from "back-end/src/reviews/commentRemoval";

const reply = (id: string, parent: string, deleted?: boolean) => ({
  id,
  anchor: { type: "comment" as const, id: parent },
  deleted,
});

const reaction = (id: string, parent: string) => ({
  id,
  anchor: { type: "comment" as const, id: parent, reaction: true as const },
});

describe("planCommentRemoval", () => {
  it("removes a comment nobody replied to, with its reactions", () => {
    expect(
      planCommentRemoval([{ id: "a" }, { id: "b" }, reaction("x1", "a")], "a"),
    ).toEqual({ placeholder: false, remove: ["a", "x1"] });
  });

  it("leaves a placeholder for a comment with replies, dropping its reactions", () => {
    expect(
      planCommentRemoval(
        [{ id: "a" }, reply("r1", "a"), reaction("x1", "a")],
        "a",
      ),
    ).toEqual({ placeholder: true, remove: ["x1"] });
  });

  it("removes the placeholder with its last reply and that reply's reactions", () => {
    const entries = [
      { id: "a", deleted: true },
      reply("r1", "a"),
      reaction("x1", "r1"),
    ];
    expect(planCommentRemoval(entries, "r1")).toEqual({
      placeholder: false,
      remove: ["r1", "x1", "a"],
    });
  });

  it("removes just a reaction", () => {
    expect(
      planCommentRemoval([{ id: "a" }, reaction("x1", "a")], "x1"),
    ).toEqual({ placeholder: false, remove: ["x1"] });
  });

  it("keeps a placeholder while other replies remain", () => {
    const entries = [
      { id: "a", deleted: true },
      reply("r1", "a"),
      reply("r2", "a"),
    ];
    expect(planCommentRemoval(entries, "r1")).toEqual({
      placeholder: false,
      remove: ["r1"],
    });
  });

  it("removes a chain of emptied placeholders", () => {
    const entries = [
      { id: "a", deleted: true },
      reply("b", "a", true),
      reply("c", "b"),
    ];
    expect(planCommentRemoval(entries, "c").remove).toEqual(["c", "b", "a"]);
  });

  it("keeps a live parent when its last reply goes", () => {
    const entries = [{ id: "a" }, reply("r1", "a")];
    expect(planCommentRemoval(entries, "r1").remove).toEqual(["r1"]);
  });
});

describe("planCommentRemoval with records", () => {
  const isRecord = (e: { id: string }) => e.id.startsWith("v");

  it("keeps a record it deletes, taking only its reactions", () => {
    expect(
      planCommentRemoval([{ id: "v1" }, reaction("x1", "v1")], "v1", isRecord),
    ).toEqual({ placeholder: false, remove: ["x1"] });
  });

  it("stops an emptied chain at a deleted record", () => {
    const entries = [
      { id: "a", deleted: true },
      reply("v1", "a", true),
      reply("r1", "v1"),
    ];
    expect(planCommentRemoval(entries, "r1", isRecord).remove).toEqual(["r1"]);
  });
});

type Review = Revision["reviews"][number];
type Activity = Revision["activityLog"][number];

const at = (h: number) => new Date(`2026-11-05T0${h}:00:00Z`);
const review = (
  id: string,
  userId: string,
  decision: Review["decision"],
  h: number,
  over: Partial<Review> = {},
): Review => ({
  id,
  userId,
  decision,
  dateCreated: at(h),
  comment: "Some text",
  ...over,
});
const retraction = (
  id: string,
  payload: Record<string, unknown>,
): Activity => ({
  id,
  userId: "u_bob",
  action: "review-retracted",
  description: JSON.stringify({
    decision: "approve",
    verdictDate: at(1).toISOString(),
    ...payload,
  }),
  dateCreated: at(2),
});

describe("deleteRevisionThreadEntry", () => {
  it("refuses a verdict that still counts", () => {
    const thread = {
      reviews: [review("v1", "u_bob", "approve", 1)],
      activityLog: [],
    };
    expect(() => deleteRevisionThreadEntry(thread, "v1", "u_bob")).toThrow(
      STANDING_VERDICT_MESSAGE,
    );
  });

  it("marks a superseded verdict deleted, keeping what it decided", () => {
    const thread = {
      reviews: [
        review("v1", "u_bob", "approve", 1),
        review("v2", "u_bob", "request-changes", 2),
      ],
      activityLog: [],
    };
    const { reviews } = deleteRevisionThreadEntry(thread, "v1", "u_bob");
    expect(reviews[0]).toEqual({
      id: "v1",
      userId: "u_bob",
      decision: "approve",
      dateCreated: at(1),
      deleted: true,
    });
    expect(standingReviews(reviews).map((r) => r.id)).toEqual(["v2"]);
  });

  it("keeps a resolved change request folding over the approval it cleared", () => {
    const thread = {
      reviews: [
        review("v1", "u_bob", "approve", 1),
        review("v2", "u_bob", "request-changes", 2, { resolved: true }),
      ],
      activityLog: [],
    };
    expect(standingReviews(thread.reviews)).toEqual([]);
    const { reviews } = deleteRevisionThreadEntry(thread, "v2", "u_bob");
    expect(reviews[1]).toMatchObject({ resolved: true, deleted: true });
    expect(standingReviews(reviews)).toEqual([]);
  });

  it("marks a retracted verdict's entry, taking its reactions and keeping its replies", () => {
    const thread = {
      reviews: [
        review("r1", "u_al", "comment", 3, {
          anchor: { type: "comment", id: "v1" },
        }),
        review("x1", "u_al", "comment", 3, {
          comment: "👍",
          anchor: { type: "comment", id: "v1", reaction: true },
        }),
      ],
      activityLog: [
        retraction("act_1", { reviewId: "v1", comment: "Ship it" }),
      ],
    };
    const result = deleteRevisionThreadEntry(thread, "v1", "u_bob");
    expect(result.reviews.map((r) => r.id)).toEqual(["r1"]);
    expect(JSON.parse(result.activityLog[0].description ?? "")).toEqual({
      decision: "approve",
      verdictDate: at(1).toISOString(),
      reviewId: "v1",
      commentDeleted: true,
    });
  });

  it("finds a retraction recorded before it kept the verdict's id", () => {
    const thread = { reviews: [], activityLog: [retraction("act_1", {})] };
    const { activityLog } = deleteRevisionThreadEntry(
      thread,
      "act_1-verdict",
      "u_bob",
    );
    expect(JSON.parse(activityLog[0].description ?? "")).toMatchObject({
      commentDeleted: true,
    });
  });

  it("refuses someone else's card and one that isn't there", () => {
    const thread = {
      reviews: [review("v1", "u_bob", "approve", 1, { stale: true })],
      activityLog: [retraction("act_1", { reviewId: "v0" })],
    };
    expect(() => deleteRevisionThreadEntry(thread, "v1", "u_al")).toThrow(
      "You can only delete your own comment",
    );
    expect(() => deleteRevisionThreadEntry(thread, "v0", "u_al")).toThrow(
      "You can only delete your own comment",
    );
    expect(() => deleteRevisionThreadEntry(thread, "nope", "u_bob")).toThrow(
      "Comment not found",
    );
  });

  it("leaves a comment with replies as a scrubbed placeholder", () => {
    const thread = {
      reviews: [
        review("c1", "u_bob", "comment", 1),
        review("r1", "u_al", "comment", 2, {
          anchor: { type: "comment", id: "c1" },
        }),
      ],
      activityLog: [],
    };
    expect(deleteRevisionThreadEntry(thread, "c1", "u_bob").reviews[0]).toEqual(
      {
        id: "c1",
        userId: "",
        decision: "comment",
        dateCreated: at(1),
        deleted: true,
      },
    );
  });
});

describe("featureVerdictStands", () => {
  const bob = {
    type: "dashboard" as const,
    id: "u_bob",
    name: "Bob",
    email: "b@x",
  };
  const entry = (id: string, action: string, h: number) => ({
    id,
    action,
    user: bob,
    dateCreated: at(h),
    value: "{}",
  });
  const approved = entry("l1", "Approved", 1);
  const changes = entry("l2", "Requested Changes", 2);
  const thread = [approved, changes, entry("l3", "Comment", 3)];

  it("holds the reviewer's latest verdict while theirs counts", () => {
    const active = [{ userId: "u_bob", status: "changes-requested" }];
    expect(featureVerdictStands(changes, thread, active)).toBe(true);
    expect(featureVerdictStands(approved, thread, active)).toBe(false);
  });

  it("holds the change request still open, not a later one they resolved", () => {
    const open = entry("l1", "Requested Changes", 1);
    const resolved = {
      ...entry("l2", "Requested Changes", 2),
      value: JSON.stringify({ resolved: true }),
    };
    const active = [{ userId: "u_bob", status: "changes-requested" }];
    expect(featureVerdictStands(open, [open, resolved], active)).toBe(true);
    expect(featureVerdictStands(resolved, [open, resolved], active)).toBe(
      false,
    );
  });

  it("frees it once retracted or gone stale", () => {
    expect(featureVerdictStands(changes, thread, [])).toBe(false);
    expect(
      featureVerdictStands(changes, thread, [
        { userId: "u_bob", status: "changes-requested-stale" },
      ]),
    ).toBe(false);
  });
});
