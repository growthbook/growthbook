import type { ReviewRequestView } from "@/components/Notifications/types";
import {
  canRequestReviewNow,
  canSendOptionalReview,
  nonApproverIds,
} from "@/components/ReviewRequests/reviewerAsks";

const view = (overrides: {
  engine?: "feature" | "generic";
  status?: string;
  requiresReview?: boolean;
  canRequestReview?: boolean;
  asks?: number;
  // Reviewers whose verdict answered their ask.
  answered?: number;
  autoPublishOnApproval?: boolean;
  scheduledPublishAt?: string | null;
}): ReviewRequestView =>
  ({
    engine: overrides.engine ?? "feature",
    status: overrides.status ?? "draft",
    publish: {
      requiresReview: overrides.requiresReview ?? false,
      satisfied: true,
      unmet: [],
    },
    permissions: { canRequestReview: overrides.canRequestReview ?? true },
    reviewers: [
      ...Array.from({ length: overrides.asks ?? 1 }, (_, i) => ({
        type: "user",
        userId: `u_${i}`,
        kind: "ask",
      })),
      ...Array.from({ length: overrides.answered ?? 0 }, (_, i) => ({
        type: "user",
        userId: `u_answered_${i}`,
        kind: "user",
        state: "changes",
      })),
    ],
    schedule: {
      autoPublishOnApproval: overrides.autoPublishOnApproval ?? false,
      scheduledPublishAt: overrides.scheduledPublishAt ?? null,
    },
  }) as unknown as ReviewRequestView;

describe("canSendOptionalReview", () => {
  it("offers to send a draft's asks when review is optional", () => {
    expect(canSendOptionalReview(view({}))).toBe(true);
  });

  it("leaves a required review to the bar's Submit for review", () => {
    expect(canSendOptionalReview(view({ requiresReview: true }))).toBe(false);
  });

  it("needs someone asked and the right to request review", () => {
    expect(canSendOptionalReview(view({ asks: 0 }))).toBe(false);
    expect(canSendOptionalReview(view({ canRequestReview: false }))).toBe(
      false,
    );
  });

  // The state the server returns once the one asked reviewer requested changes.
  it("asks again after changes were requested, with no open ask", () => {
    const answered = { status: "changes-requested", asks: 0, answered: 1 };
    expect(
      canSendOptionalReview(view({ engine: "generic", ...answered })),
    ).toBe(true);
    expect(
      canSendOptionalReview(view({ engine: "feature", ...answered })),
    ).toBe(false);
  });

  // As each engine's request-review endpoint accepts it.
  it.each([
    { engine: "feature", status: "draft", offered: true },
    { engine: "feature", status: "changes-requested", offered: false },
    { engine: "feature", status: "pending-review", offered: false },
    { engine: "generic", status: "draft", offered: true },
    { engine: "generic", status: "changes-requested", offered: true },
    { engine: "generic", status: "pending-review", offered: false },
    { engine: "generic", status: "approved", offered: false },
  ] as const)(
    "offers a $engine revision in $status: $offered",
    ({ engine, status, offered }) => {
      expect(canSendOptionalReview(view({ engine, status }))).toBe(offered);
    },
  );

  it("never stands down a pending schedule", () => {
    expect(
      canSendOptionalReview(view({ scheduledPublishAt: "2026-12-01" })),
    ).toBe(false);
    expect(canSendOptionalReview(view({ autoPublishOnApproval: true }))).toBe(
      false,
    );
  });
});

describe("canRequestReviewNow", () => {
  it("submits a draft that needs review with its auto-publish saved", () => {
    expect(
      canRequestReviewNow(
        view({ requiresReview: true, autoPublishOnApproval: true }),
      ),
    ).toBe(true);
  });
});

describe("nonApproverIds", () => {
  it("reads the members a reviewers update refused as non-approvers", () => {
    expect(
      nonApproverIds({
        status: 400,
        message: "u_1 cannot approve this draft.",
        nonApproverIds: ["u_1"],
      }),
    ).toEqual(["u_1"]);
  });

  it("is empty for any other refusal", () => {
    expect(
      nonApproverIds({ status: 400, message: "Unknown reviewer" }),
    ).toEqual([]);
    expect(nonApproverIds(null)).toEqual([]);
    expect(nonApproverIds({ nonApproverIds: [1] })).toEqual([]);
  });
});
