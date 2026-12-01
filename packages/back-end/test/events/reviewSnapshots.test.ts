import type { Context } from "back-end/src/models/BaseModel";
import {
  commentDeletedFields,
  commentEditedFields,
  commentTextChanged,
  latestReviewComment,
  retractedFields,
  reviewEntryComment,
  reviewEventFields,
  standingDecision,
  verdictFields,
} from "back-end/src/events/reviewSnapshots";

const context = {
  org: {
    members: [
      { id: "u_priya", teams: [] },
      { id: "u_guy", teams: ["team_platform"] },
      { id: "u_ana", teams: [] },
    ],
  },
  teams: [{ id: "team_platform", name: "Platform" }],
  auditUser: { type: "dashboard", id: "u_guy", name: "Guy", email: "g@x" },
} as unknown as Context;

const ask = (
  r: { type: "user"; userId: string } | { type: "team"; teamId: string },
) => ({
  ...r,
  requestedByUserId: "u_priya",
  dateRequested: new Date(),
});

const requested = [
  ask({ type: "user", userId: "u_guy" }),
  ask({ type: "team", teamId: "team_platform" }),
];

describe("review event fields", () => {
  it("records a verdict's comment, members' mentions and fulfilled teams", () => {
    expect(
      verdictFields(context, requested, {
        id: "log_1",
        body: "Ship it [@Ana](mention:user/u_ana) [@X](mention:user/u_x)",
        anchor: null,
      }),
    ).toEqual({
      commentId: "log_1",
      anchor: null,
      mentionedUserIds: ["u_ana"],
      mentionedTeamIds: [],
      fulfilledTeamIds: ["team_platform"],
    });
    expect(verdictFields(context, requested, null)).toEqual({
      fulfilledTeamIds: ["team_platform"],
    });
  });

  it("carries the log entry of a verdict with no note", () => {
    expect(
      verdictFields(
        context,
        requested,
        reviewEntryComment({ id: "log_2" }, undefined),
      ),
    ).toEqual({
      commentId: "log_2",
      anchor: null,
      mentionedUserIds: [],
      mentionedTeamIds: [],
      fulfilledTeamIds: ["team_platform"],
    });
  });

  it("reads a review's log entry as the comment its event carries", () => {
    const anchor = { type: "rule" as const, env: "prod", ruleId: "fr_1" };
    expect(reviewEntryComment({ id: "log_1", anchor }, "hi")).toEqual({
      id: "log_1",
      body: "hi",
      anchor,
    });
    expect(reviewEntryComment({ id: "log_1" }, null)).toEqual({
      id: "log_1",
      body: "",
      anchor: null,
    });
    expect(reviewEntryComment({}, "hi")).toBe(null);
  });

  it("records the withdrawn verdict", () => {
    expect(retractedFields(context, requested, "approve")).toEqual({
      previousDecision: "approve",
      fulfilledTeamIds: ["team_platform"],
    });
  });

  it("records an edit's previous and new text with the new mentions", () => {
    expect(
      commentEditedFields(
        context,
        { id: "c1", body: "Looks fine" },
        { id: "c1", body: "Looks fine [@Ana](mention:user/u_ana)" },
      ),
    ).toEqual({
      commentId: "c1",
      anchor: null,
      mentionedUserIds: ["u_ana"],
      mentionedTeamIds: [],
      previousComment: "Looks fine",
      reviewComment: "Looks fine [@Ana](mention:user/u_ana)",
    });
  });

  it("records a deleted comment's text and mentions as they were", () => {
    expect(
      commentDeletedFields(context, {
        id: "c1",
        body: "gone [@Platform](mention:team/team_platform)",
        anchor: { type: "comment", id: "c0" },
      }),
    ).toEqual({
      commentId: "c1",
      anchor: { type: "comment", id: "c0" },
      mentionedUserIds: [],
      mentionedTeamIds: ["team_platform"],
      reviewComment: "gone [@Platform](mention:team/team_platform)",
    });
  });

  it("treats an edit as a change only when the text changed", () => {
    expect(commentTextChanged({ body: "a" }, { body: "a" })).toBe(false);
    expect(commentTextChanged({ body: "a" }, { body: "a " })).toBe(true);
  });

  it("builds edit and delete payloads through reviewEventFields", () => {
    const before = { id: "c1", body: "old" };
    const after = { id: "c1", body: "new [@Ana](mention:user/u_ana)" };
    expect(
      reviewEventFields(context, requested, {
        verb: "commentEdited",
        before,
        after,
      }),
    ).toEqual(commentEditedFields(context, before, after));
    expect(
      reviewEventFields(context, requested, {
        verb: "commentDeleted",
        comment: after,
      }),
    ).toMatchObject({ commentId: "c1", mentionedUserIds: ["u_ana"] });
  });

  it("adds nothing to reviewRequested beyond requestedReviewers", () => {
    expect(
      reviewEventFields(context, requested, { verb: "reviewRequested" }),
    ).toEqual({});
  });

  it("passes reviewersChanged lists through", () => {
    const change = {
      added: [{ type: "user" as const, userId: "u_ana" }],
      removed: [{ type: "team" as const, teamId: "team_platform" }],
      reRequested: [{ type: "user" as const, userId: "u_guy" }],
    };
    expect(
      reviewEventFields(context, requested, {
        verb: "reviewersChanged",
        ...change,
      }),
    ).toEqual(change);
  });

  it("finds the entry a generic review just appended, with or without text", () => {
    const reviews = [{ id: "r1" }, { id: "r2", anchor: null }] as never;
    expect(latestReviewComment({ reviews }, "hi")).toEqual({
      id: "r2",
      body: "hi",
      anchor: null,
    });
    expect(latestReviewComment({ reviews }, "")).toEqual({
      id: "r2",
      body: "",
      anchor: null,
    });
    expect(latestReviewComment({ reviews: [] }, "hi")).toBe(null);
  });
});

describe("standingDecision", () => {
  it("finds the user's latest verdict, ignoring comments", () => {
    const reviews = [
      { userId: "u_guy", decision: "request-changes" },
      { userId: "u_guy", decision: "approve" },
      { userId: "u_guy", decision: "comment" },
      { userId: "u_ana", decision: "request-changes" },
    ] as never;
    expect(standingDecision({ reviews }, "u_guy")).toBe("approve");
    expect(standingDecision({ reviews }, "u_bob")).toBe(null);
  });
});
