import { describe, it, expect } from "vitest";
import {
  checklistReadiness,
  getReviewAndPublishState,
  publishBlocker,
  RnPStateInput,
} from "@/components/Reviews/reviewAndPublishState";

function base(overrides: Partial<RnPStateInput> = {}): RnPStateInput {
  return {
    requireReviews: false,
    status: "draft",
    // Default to the FEATURE engine, which is what most of these cases model.
    editsResetStatus: true,
    mergeSuccess: true,
    hasChanges: true,
    canManageDraft: false,
    isReviewRequester: false,
    isContributor: false,
    isDraftOwner: false,
    isReviewer: false,
    adminPublish: false,
    hasSelectedExperiments: false,
    onlyScheduledSelected: false,
    scheduledStartDay: null,
    experimentsStep: false,
    featureLockedByRamp: false,
    featureLockedBySchedule: false,
    checklistIncomplete: false,
    checklistBlocked: false,
    checklistAcknowledged: false,
    governanceCanPublish: true,
    ...overrides,
  };
}

describe("getReviewAndPublishState", () => {
  describe("conflict mode", () => {
    it("flags fix-conflicts and disables publish when the merge failed", () => {
      const s = getReviewAndPublishState(base({ mergeSuccess: false }));
      expect(s.mode).toBe("fix-conflicts");
      expect(s.submitAction).toBe("publish");
      expect(s.ctaEnabled).toBe(false);
    });

    it("still allows requesting a review while conflicted", () => {
      const s = getReviewAndPublishState(
        base({
          mergeSuccess: false,
          requireReviews: true,
          canManageDraft: true,
        }),
      );
      expect(s.mode).toBe("fix-conflicts");
      expect(s.submitAction).toBe("request-review");
      expect(s.ctaLabel).toBe("Ready for review");
      expect(s.ctaEnabled).toBe(true);
    });

    it("blocks publishing an approved draft while conflicted", () => {
      const s = getReviewAndPublishState(
        base({
          mergeSuccess: false,
          requireReviews: true,
          status: "approved",
        }),
      );
      expect(s.submitAction).toBe("publish");
      expect(s.ctaEnabled).toBe(false);
    });
  });

  describe("direct-publish path (approvals off)", () => {
    it("publishes a draft with changes", () => {
      const s = getReviewAndPublishState(base());
      expect(s.mode).toBe("main");
      expect(s.ctaLabel).toBe("Publish");
      expect(s.submitAction).toBe("publish");
      expect(s.ctaEnabled).toBe(true);
      expect(s.hasSubmit).toBe(true);
    });

    it("disables publish when there are no changes", () => {
      const s = getReviewAndPublishState(base({ hasChanges: false }));
      expect(s.ctaEnabled).toBe(false);
    });

    it("disables publish when governance blocks (stale draft, setting on)", () => {
      const s = getReviewAndPublishState(base({ governanceCanPublish: false }));
      expect(s.ctaEnabled).toBe(false);
      expect(s.submitAction).toBe("publish");
    });

    it("lets admins bypass a forced rebase (but not conflicts)", () => {
      const bypassed = getReviewAndPublishState(
        base({ governanceCanPublish: false, adminPublish: true }),
      );
      expect(bypassed.ctaEnabled).toBe(true);

      const conflicted = getReviewAndPublishState(
        base({
          governanceCanPublish: false,
          adminPublish: true,
          mergeSuccess: false,
        }),
      );
      expect(conflicted.mode).toBe("fix-conflicts");
      expect(conflicted.ctaEnabled).toBe(false);
    });

    it("advances to the experiments step when experiments are selected", () => {
      const s = getReviewAndPublishState(
        base({ hasSelectedExperiments: true }),
      );
      expect(s.ctaLabel).toBe("Next");
      expect(s.submitAction).toBe("next-experiments");
    });

    it("publishes from within the experiments step", () => {
      const s = getReviewAndPublishState(
        base({ hasSelectedExperiments: true, experimentsStep: true }),
      );
      expect(s.ctaLabel).toBe("Publish");
      expect(s.submitAction).toBe("publish");
    });

    it("uses 'Schedule to start' when only scheduled experiments are selected, naming the day they share", () => {
      const scheduled = {
        hasSelectedExperiments: true,
        experimentsStep: true,
        onlyScheduledSelected: true,
      };
      expect(getReviewAndPublishState(base(scheduled)).ctaLabel).toBe(
        "Schedule to start",
      );
      expect(
        getReviewAndPublishState(
          base({ ...scheduled, scheduledStartDay: "Oct 29" }),
        ).ctaLabel,
      ).toBe("Schedule to start (Oct 29)");
    });

    it("requires admin bypass to publish through a ramp lockdown", () => {
      const locked = getReviewAndPublishState(
        base({ featureLockedByRamp: true }),
      );
      expect(locked.ctaEnabled).toBe(false);
      expect(locked.ctaLocked).toBe(true);

      const bypassed = getReviewAndPublishState(
        base({ featureLockedByRamp: true, adminPublish: true }),
      );
      expect(bypassed.ctaEnabled).toBe(true);
    });

    it("locks publish when a sibling draft's scheduled publish locks others", () => {
      const locked = getReviewAndPublishState(
        base({ featureLockedBySchedule: true }),
      );
      expect(locked.ctaEnabled).toBe(false);
      expect(locked.ctaLocked).toBe(true);

      const bypassed = getReviewAndPublishState(
        base({ featureLockedBySchedule: true, adminPublish: true }),
      );
      expect(bypassed.ctaEnabled).toBe(true);
    });
  });

  describe("review path (approvals on)", () => {
    it("requests review for a fresh draft", () => {
      const s = getReviewAndPublishState(
        base({ requireReviews: true, status: "draft" }),
      );
      expect(s.ctaLabel).toBe("Ready for review");
      expect(s.submitAction).toBe("request-review");
      expect(s.hasSubmit).toBe(true);
    });

    it("is read-only for a non-reviewer viewing a pending draft", () => {
      const s = getReviewAndPublishState(
        base({
          requireReviews: true,
          status: "pending-review",
        }),
      );
      expect(s.hasSubmit).toBe(false);
      expect(s.submitAction).toBe("none");
    });

    it("reviewer in pending-review has no step CTA (uses popover instead)", () => {
      const s = getReviewAndPublishState(
        base({
          requireReviews: true,
          status: "pending-review",
        }),
      );
      // Review submission now handled by ReviewCommentPopover, not the state machine CTA.
      expect(s.submitAction).toBe("none");
      expect(s.hasSubmit).toBe(false);
    });

    it("publishes an approved draft", () => {
      const s = getReviewAndPublishState(
        base({ requireReviews: true, status: "approved" }),
      );
      expect(s.ctaLabel).toBe("Publish");
      expect(s.submitAction).toBe("publish");
      expect(s.ctaEnabled).toBe(true);
    });

    it("blocks publishing an approved-but-stale draft (governance), unless admin bypass", () => {
      const blocked = getReviewAndPublishState(
        base({
          requireReviews: true,
          status: "approved",
          governanceCanPublish: false,
        }),
      );
      expect(blocked.ctaEnabled).toBe(false);

      const bypassed = getReviewAndPublishState(
        base({
          requireReviews: true,
          status: "approved",
          governanceCanPublish: false,
          adminPublish: true,
        }),
      );
      expect(bypassed.ctaEnabled).toBe(true);
    });

    it("approved + experiments selected: Next then publish", () => {
      const next = getReviewAndPublishState(
        base({
          requireReviews: true,
          status: "approved",
          hasSelectedExperiments: true,
        }),
      );
      expect(next.ctaLabel).toBe("Next");
      expect(next.submitAction).toBe("next-experiments");
    });

    it("blocks the CTA when a checklist is incomplete in the experiments step", () => {
      const s = getReviewAndPublishState(
        base({
          requireReviews: true,
          status: "approved",
          hasSelectedExperiments: true,
          experimentsStep: true,
          checklistIncomplete: true,
        }),
      );
      expect(s.ctaEnabled).toBe(false);
    });
  });

  describe("checklist acknowledgment", () => {
    const softBlocked = {
      hasSelectedExperiments: true,
      experimentsStep: true,
      checklistIncomplete: true,
      checklistBlocked: false,
    } as const;

    it("offers acknowledgment for soft-only blockers (direct-publish path)", () => {
      const s = getReviewAndPublishState(base(softBlocked));
      expect(s.submitAction).toBe("publish");
      expect(s.ctaEnabled).toBe(false);
      expect(s.showChecklistAcknowledgment).toBe(true);
    });

    it("offers acknowledgment for soft-only blockers (review path)", () => {
      const s = getReviewAndPublishState(
        base({ ...softBlocked, requireReviews: true, status: "approved" }),
      );
      expect(s.submitAction).toBe("publish");
      expect(s.ctaEnabled).toBe(false);
      expect(s.showChecklistAcknowledgment).toBe(true);
    });

    it("enables the primary CTA after acknowledging soft blockers", () => {
      const direct = getReviewAndPublishState(
        base({ ...softBlocked, checklistAcknowledged: true }),
      );
      expect(direct.ctaEnabled).toBe(true);
      expect(direct.showChecklistAcknowledgment).toBe(true);

      const review = getReviewAndPublishState(
        base({
          ...softBlocked,
          checklistAcknowledged: true,
          requireReviews: true,
          status: "approved",
        }),
      );
      expect(review.ctaEnabled).toBe(true);
      expect(review.showChecklistAcknowledgment).toBe(true);
    });

    it("never offers acknowledgment when a hard blocker exists", () => {
      const direct = getReviewAndPublishState(
        base({
          ...softBlocked,
          checklistBlocked: true,
          checklistAcknowledged: true,
        }),
      );
      expect(direct.ctaEnabled).toBe(false);
      expect(direct.showChecklistAcknowledgment).toBe(false);

      const review = getReviewAndPublishState(
        base({
          ...softBlocked,
          checklistBlocked: true,
          requireReviews: true,
          status: "approved",
        }),
      );
      expect(review.ctaEnabled).toBe(false);
      expect(review.showChecklistAcknowledgment).toBe(false);
    });

    it("never offers acknowledgment while the checklist is loading", () => {
      const s = getReviewAndPublishState(
        base({ ...softBlocked, checklistBlocked: true }),
      );
      expect(s.showChecklistAcknowledgment).toBe(false);
    });

    it("does not offer acknowledgment outside the experiments step", () => {
      const s = getReviewAndPublishState(
        base({
          hasSelectedExperiments: true,
          experimentsStep: false,
          checklistIncomplete: true,
        }),
      );
      expect(s.submitAction).toBe("next-experiments");
      expect(s.showChecklistAcknowledgment).toBe(false);
    });

    it("admin bypass clears soft blockers without acknowledgment", () => {
      const s = getReviewAndPublishState(
        base({ ...softBlocked, adminPublish: true }),
      );
      expect(s.ctaEnabled).toBe(true);
      expect(s.showChecklistAcknowledgment).toBe(false);
    });

    it("admin bypass does NOT clear a hard blocker", () => {
      const direct = getReviewAndPublishState(
        base({ ...softBlocked, checklistBlocked: true, adminPublish: true }),
      );
      expect(direct.ctaEnabled).toBe(false);
      expect(direct.showChecklistAcknowledgment).toBe(false);

      const review = getReviewAndPublishState(
        base({
          ...softBlocked,
          checklistBlocked: true,
          adminPublish: true,
          requireReviews: true,
          status: "approved",
        }),
      );
      expect(review.ctaEnabled).toBe(false);
      expect(review.showChecklistAcknowledgment).toBe(false);
    });

    it("does not offer acknowledgment when publishing is otherwise blocked", () => {
      const s = getReviewAndPublishState(
        base({ ...softBlocked, featureLockedByRamp: true }),
      );
      expect(s.ctaEnabled).toBe(false);
      expect(s.showChecklistAcknowledgment).toBe(false);
    });
  });

  describe("return to draft (recall review)", () => {
    const pending = { requireReviews: true, status: "pending-review" } as const;

    it("allows the review requester", () => {
      const s = getReviewAndPublishState(
        base({ ...pending, canManageDraft: true, isReviewRequester: true }),
      );
      expect(s.canRecallReview).toBe(true);
    });

    it("allows an author/contributor who didn't request the review", () => {
      const s = getReviewAndPublishState(
        base({ ...pending, canManageDraft: true, isContributor: true }),
      );
      expect(s.canRecallReview).toBe(true);
    });

    it("blocks an unrelated draft manager", () => {
      const s = getReviewAndPublishState(
        base({ ...pending, canManageDraft: true }),
      );
      expect(s.canRecallReview).toBe(false);
    });

    it("blocks a contributor who is not the draft's owner", () => {
      // The generic engine's rule: only the AUTHOR gets the free pass, so a
      // contributor without draft-manage authority is refused there.
      const s = getReviewAndPublishState(
        base({ ...pending, isContributor: true }),
      );
      expect(s.canRecallReview).toBe(false);
    });

    it("allows the draft's owner with no permissions at all", () => {
      // Both engines short-circuit for the owner before any permission check —
      // withdrawing a request you made is not authority over the entity. The
      // dashboard used to require draft-manage of them too, so an author who lost
      // that authority could recall over REST but had no button.
      const s = getReviewAndPublishState(
        base({ ...pending, isDraftOwner: true }),
      );
      expect(s.canRecallReview).toBe(true);
    });

    it("still refuses the owner once the revision is out of review", () => {
      // The owner pass widens WHO, never WHEN.
      const s = getReviewAndPublishState(
        base({ requireReviews: true, status: "draft", isDraftOwner: true }),
      );
      expect(s.canRecallReview).toBe(false);
    });

    it("is unavailable once the revision is back in plain draft", () => {
      const s = getReviewAndPublishState(
        base({
          requireReviews: true,
          status: "draft",
          canManageDraft: true,
          isContributor: true,
          isReviewRequester: true,
        }),
      );
      expect(s.canRecallReview).toBe(false);
    });
  });

  it.each(["approved", "changes-requested"] as const)(
    "lets a reviewer withdraw their %s verdict, whatever their permissions",
    (status) => {
      const s = getReviewAndPublishState(
        base({ requireReviews: true, status, isReviewer: true }),
      );
      expect(s.canUndoReview).toBe(true);
    },
  );
});

describe("waitingForReview", () => {
  it("is set for a pending review with no primary action", () => {
    const s = getReviewAndPublishState(
      base({ requireReviews: true, status: "pending-review" }),
    );
    expect(s.submitAction).toBe("none");
    expect(s.waitingForReview).toBe(true);
  });

  it("is not set once the draft is approved", () => {
    const s = getReviewAndPublishState(
      base({ requireReviews: true, status: "approved" }),
    );
    expect(s.waitingForReview).toBe(false);
  });

  it("is not set for changes-requested (the author holds the ball)", () => {
    const s = getReviewAndPublishState(
      base({ requireReviews: true, status: "changes-requested" }),
    );
    expect(s.waitingForReview).toBe(false);
  });

  it("is not set when an admin bypass makes the draft publishable", () => {
    const s = getReviewAndPublishState(
      base({
        requireReviews: true,
        status: "pending-review",
        adminPublish: true,
      }),
    );
    expect(s.submitAction).toBe("publish");
    expect(s.waitingForReview).toBe(false);
  });

  it("is never set on the direct-publish path", () => {
    const s = getReviewAndPublishState(base({ status: "pending-review" }));
    expect(s.waitingForReview).toBe(false);
  });
});

/**
 * The two revision engines disagree about what an edit does to a
 * `changes-requested` draft, and this state has to model both.
 *
 * Feature edits demote the revision to `draft`, so its author naturally lands back
 * on "Request Review" — and the feature request-review endpoint only accepts
 * `draft`. The generic engine leaves the status alone and its `submitForReview`
 * explicitly accepts `changes-requested` as the re-submit path. Assuming feature
 * semantics on the generic tab dead-ended the draft: no CTA at all until a reviewer
 * retracted their own verdict.
 */
describe("changes-requested depends on whether edits reset the status", () => {
  const changesRequested = (editsResetStatus: boolean) =>
    getReviewAndPublishState(
      base({
        requireReviews: true,
        status: "changes-requested",
        editsResetStatus,
      }),
    );

  it("offers a re-submit CTA on the generic engine", () => {
    const s = changesRequested(false);
    expect({
      hasSubmit: s.hasSubmit,
      submitAction: s.submitAction,
      ctaLabel: s.ctaLabel,
    }).toEqual({
      hasSubmit: true,
      submitAction: "request-review",
      ctaLabel: "Re-request review",
    });
  });

  it("offers none on the feature engine, whose endpoint would refuse it", () => {
    const s = changesRequested(true);
    expect({ hasSubmit: s.hasSubmit, submitAction: s.submitAction }).toEqual({
      hasSubmit: false,
      submitAction: "none",
    });
  });

  it("leaves the OTHER in-review status alone on both engines", () => {
    // A canary: a fix that simply un-gated `isPendingReview` would hand
    // pending-review a CTA too, which is someone else's ball on either engine.
    for (const editsResetStatus of [true, false]) {
      const s = getReviewAndPublishState(
        base({
          requireReviews: true,
          status: "pending-review",
          editsResetStatus,
        }),
      );
      expect({ editsResetStatus, submitAction: s.submitAction }).toEqual({
        editsResetStatus,
        submitAction: "none",
      });
    }
  });
});

describe("checklistReadiness", () => {
  const ready = {
    hasHardBlockers: false,
    hasSoftBlockers: false,
    loading: false,
  };
  const hard = { ...ready, hasHardBlockers: true };
  const soft = { ...ready, hasSoftBlockers: true };

  it.each<{
    name: string;
    selected: string[];
    reports: Parameters<typeof checklistReadiness>[1];
    want: boolean[];
  }>([
    {
      name: "nothing selected",
      selected: [],
      reports: {},
      want: [false, false, false],
    },
    {
      name: "a real blocker",
      selected: ["a"],
      reports: { a: hard },
      want: [false, true, true],
    },
    {
      name: "only to-do items",
      selected: ["a"],
      reports: { a: soft },
      want: [false, false, true],
    },
    {
      name: "a checklist still loading",
      selected: ["a"],
      reports: { a: { ...hard, loading: true } },
      want: [true, false, true],
    },
    {
      name: "a selected one that hasn't reported",
      selected: ["a", "b"],
      reports: { a: ready },
      want: [true, false, true],
    },
    {
      name: "a deselected one's blockers",
      selected: ["a"],
      reports: { a: ready, b: hard },
      want: [false, false, false],
    },
  ])("$name", ({ selected, reports, want }) => {
    const { loading, blocked, incomplete } = checklistReadiness(
      selected,
      reports,
    );
    expect([loading, blocked, incomplete]).toEqual(want);
  });
});

describe("publishBlocker", () => {
  const clear = { canPublish: true, approvalOwed: null, mustRebase: false };
  const reason = (
    state: Partial<RnPStateInput> = {},
    facts: Partial<Parameters<typeof publishBlocker>[1]> = {},
  ) => publishBlocker(base(state), { ...clear, ...facts });

  it("has nothing to say about a draft that can publish", () => {
    expect(reason()).toBeNull();
  });

  it("names conflicts ahead of the approval they also hold up", () => {
    expect(
      reason({ mergeSuccess: false }, { approvalOwed: "Needs approval" }),
    ).toBe("Fix conflicts with live first");
  });

  it("moves on to what an admin bypass can't clear", () => {
    const toDo = {
      experimentsStep: true,
      checklistIncomplete: true,
      checklistBlocked: true,
      featureLockedByRamp: true,
    };
    const owed = { approvalOwed: "Needs approval", mustRebase: true };
    expect(reason(toDo, owed)).toBe("Needs approval");
    expect(reason({ ...toDo, adminPublish: true }, owed)).toBe(
      "Finish the experiment to-do list first",
    );
  });

  // The tooltip shows only on a greyed-out button, so each way of greying it
  // out needs a reason.
  it.each<Partial<RnPStateInput>>([
    { mergeSuccess: false },
    { hasChanges: false },
    { featureLockedByRamp: true },
    { featureLockedBySchedule: true },
    { experimentsStep: true, checklistIncomplete: true },
    {
      experimentsStep: true,
      checklistIncomplete: true,
      checklistBlocked: true,
      checklistAcknowledged: true,
    },
  ])("explains a button disabled by %o", (state) => {
    expect(getReviewAndPublishState(base(state)).ctaEnabled).toBe(false);
    expect(reason(state)).not.toBeNull();
  });
});
