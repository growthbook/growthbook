import type { RequestedReviewer } from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import {
  buildRequestedReviewers,
  NonApproverReviewerError,
  validateReviewers,
} from "back-end/src/reviews/requestedReviewers";
import { parseReviewRef, reviewRefKey } from "back-end/src/reviews/targets";

// Asks are built only while the notification center is on.
jest.mock("back-end/src/middleware/requireNotificationCenter", () => ({
  notificationCenterOnFor: () => true,
}));

describe("validateReviewers", () => {
  const exists = (r: { type: string; userId?: string }) =>
    r.userId !== "u_ghost";
  const canReview = (r: { type: string; userId?: string }) =>
    r.userId !== "u_viewer";

  it("refuses reviewers that do not exist, even when allowed", () => {
    expect(() =>
      validateReviewers([{ type: "user", userId: "u_ghost" }], {
        exists,
        canReview,
        allowNonApprovers: true,
      }),
    ).toThrow("Unknown reviewer: user:u_ghost");
  });

  it("raises a typed error for a member who cannot review", () => {
    let caught: unknown;
    try {
      validateReviewers([{ type: "user", userId: "u_viewer" }], {
        exists,
        canReview,
        allowNonApprovers: false,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NonApproverReviewerError);
    expect((caught as NonApproverReviewerError).userIds).toEqual(["u_viewer"]);
  });

  it("allows non-approvers when the picker confirmed", () => {
    expect(() =>
      validateReviewers(
        [
          { type: "user", userId: "u_viewer" },
          { type: "team", teamId: "team_a" },
        ],
        { exists, canReview, allowNonApprovers: true },
      ),
    ).not.toThrow();
  });
});

describe("buildRequestedReviewers", () => {
  const context = {
    teams: [{ id: "team_platform", name: "Platform" }],
    auditUser: {
      type: "dashboard",
      id: "u_priya",
      name: "Priya",
      email: "priya@example.com",
    },
  } as unknown as Context;
  const now = new Date("2026-10-19T09:00:00Z");

  it("adds policy teams and carries live asks forward unchanged", () => {
    const previous: RequestedReviewer[] = [
      {
        type: "user",
        userId: "u_guy",
        requestedByUserId: "u_bryce",
        dateRequested: new Date("2026-10-01T00:00:00Z"),
        dateRemoved: null,
      },
    ];
    const out = buildRequestedReviewers({
      context,
      previous,
      policyRules: [{ requiredApproverTeams: ["team_platform", "team_gone"] }],
      manual: [],
      now,
    });
    expect(out).toEqual([
      previous[0],
      {
        type: "team",
        teamId: "team_platform",
        requestedByUserId: "u_priya",
        dateRequested: now,
        dateRemoved: null,
      },
    ]);
  });
});

describe("parseReviewRef", () => {
  it("parses feature refs by their last colon", () => {
    const ref = parseReviewRef("feature", "checkout:v2:5");
    expect(ref).toEqual({
      engine: "feature",
      featureId: "checkout:v2",
      version: 5,
    });
    expect(reviewRefKey(ref)).toBe("checkout:v2:5");
  });

  it("parses generic refs", () => {
    const ref = parseReviewRef("generic", "rev_abc");
    expect(ref).toEqual({ engine: "generic", id: "rev_abc" });
    expect(reviewRefKey(ref)).toBe("rev_abc");
  });

  it("rejects malformed refs", () => {
    expect(() => parseReviewRef("feature", "nope")).toThrow();
    expect(() => parseReviewRef("feature", "f:0")).toThrow();
    expect(() => parseReviewRef("generic", "frev_1")).toThrow();
    expect(() => parseReviewRef("experiment", "x")).toThrow();
  });
});
