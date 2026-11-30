import type { ReviewRequestView } from "@/components/Notifications/types";
import {
  canSendOptionalReview,
  nonApproverIds,
} from "@/components/ReviewRequests/reviewerAsks";

const view = (overrides: {
  status?: string;
  requiresReview?: boolean;
  canRequestReview?: boolean;
  asks?: number;
  autoPublishOnApproval?: boolean;
  scheduledPublishAt?: string | null;
}): ReviewRequestView =>
  ({
    status: overrides.status ?? "draft",
    publish: {
      requiresReview: overrides.requiresReview ?? false,
      satisfied: true,
      unmet: [],
    },
    permissions: { canRequestReview: overrides.canRequestReview ?? true },
    reviewers: Array.from({ length: overrides.asks ?? 1 }, (_, i) => ({
      type: "user",
      userId: `u_${i}`,
      kind: "ask",
    })),
    schedule: {
      autoPublishOnApproval: overrides.autoPublishOnApproval ?? false,
      scheduledPublishAt: overrides.scheduledPublishAt ?? null,
    },
  }) as unknown as ReviewRequestView;

describe("canSendOptionalReview", () => {
  it("offers to send a draft's asks when review is optional", () => {
    expect(canSendOptionalReview(view({}))).toBe(true);
  });

  it("leaves a required review to the publish panel's Request Review", () => {
    expect(canSendOptionalReview(view({ requiresReview: true }))).toBe(false);
  });

  it("needs a draft, someone asked, and the right to request review", () => {
    expect(canSendOptionalReview(view({ status: "pending-review" }))).toBe(
      false,
    );
    expect(canSendOptionalReview(view({ asks: 0 }))).toBe(false);
    expect(canSendOptionalReview(view({ canRequestReview: false }))).toBe(
      false,
    );
  });

  it("never stands down a pending schedule", () => {
    expect(
      canSendOptionalReview(view({ scheduledPublishAt: "2026-12-01" })),
    ).toBe(false);
    expect(canSendOptionalReview(view({ autoPublishOnApproval: true }))).toBe(
      false,
    );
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
