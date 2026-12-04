import { canCommentOnRevisionEntity } from "shared/permissions";
import {
  ANY_REVIEW_FOOTPRINT,
  featureReviewCandidateProjects,
  getReviewSetting,
} from "shared/util";
import {
  isInReviewCycle,
  isUserBlockedFromApproving,
  type Revision,
} from "shared/enterprise";
import { eventUserIdentity } from "shared/validators";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { Context } from "back-end/src/models/BaseModel";
import {
  getFeatureReviewApproverProjects,
  getFeatureReviewFootprint,
} from "back-end/src/services/features";
import {
  canAdvanceFeatureDraft,
  canDiscardFeatureDraft,
  canRecallFeatureReview,
  canReopenFeatureDraft,
} from "back-end/src/revisions/featureDraftAuthority";
import {
  canAdvanceRevision,
  canDiscardRevision,
  isOwnRevision,
  isRevisionAuthor,
  mayBeRevisionAuthor,
} from "back-end/src/revisions/revisionAuthority";
import {
  canCommentOnRevision,
  canRevisionOwnedAction,
} from "back-end/src/revisions/revisionActions";

// One right per review control. The endpoints call the helpers below, so a
// control is never offered where its endpoint refuses.
export type ReviewRights = {
  canApprove: boolean;
  canRequestChanges: boolean;
  canComment: boolean;
  canRequestReview: boolean;
  canRecall: boolean;
  canDiscard: boolean;
  canReopen: boolean;
  canEditTitle: boolean;
  canEditDescription: boolean;
};

export type Verdict = "approve" | "request-changes";

export type VerdictFacts = {
  inReview: boolean;
  ownDraft: boolean;
  holdsReview: boolean;
  blockedFromApproving: boolean;
};

export type VerdictRefusal =
  | "no-review-authority"
  | "own-draft"
  | "blocked-contributor"
  | "not-in-review";

// Every reason a verdict is refused. Each endpoint reports them in its own
// order and words.
export function verdictRefusals(
  verdict: Verdict,
  facts: VerdictFacts,
): VerdictRefusal[] {
  const refusals: VerdictRefusal[] = [];
  if (!facts.holdsReview) refusals.push("no-review-authority");
  if (facts.ownDraft) refusals.push("own-draft");
  if (verdict === "approve" && facts.blockedFromApproving) {
    refusals.push("blocked-contributor");
  }
  if (!facts.inReview) refusals.push("not-in-review");
  return refusals;
}

export function verdictRights(
  facts: VerdictFacts,
): Pick<ReviewRights, "canApprove" | "canRequestChanges"> {
  return {
    canApprove: !verdictRefusals("approve", facts).length,
    canRequestChanges: !verdictRefusals("request-changes", facts).length,
  };
}

export function featureBlocksSelfApproval(
  context: Context,
  feature: FeatureInterface,
): boolean {
  const requireReviews = context.org.settings?.requireReviews;
  return Array.isArray(requireReviews)
    ? !!getReviewSetting(requireReviews, feature)?.blockSelfApproval
    : false;
}

// Asked before the revision is read, so a caller with no review rights cannot
// probe which versions exist.
export function holdsAnyFeatureReview(
  context: Context,
  feature: FeatureInterface,
): boolean {
  return context.permissions.canReviewFeatureDrafts(
    feature,
    ANY_REVIEW_FOOTPRINT,
    featureReviewCandidateProjects(feature, context.org.settings),
  );
}

// Feature revisions carry no origin snapshot, so this asks about live.
export function canCommentOnFeatureReview(
  context: Context,
  feature: FeatureInterface,
): boolean {
  return canCommentOnRevisionEntity(context.permissions, "feature", null, {
    project: feature.project,
  });
}

// `revisions` are live and the draft's base, as the caller read them.
export async function featureVerdictFacts(
  context: Context,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  revisions: { live: FeatureRevisionInterface; base: FeatureRevisionInterface },
): Promise<VerdictFacts> {
  const holdsReview =
    holdsAnyFeatureReview(context, feature) &&
    context.permissions.canReviewFeatureDrafts(
      feature,
      await getFeatureReviewFootprint({
        context,
        feature,
        revision,
        loaded: revisions,
      }),
      await getFeatureReviewApproverProjects({
        context,
        feature,
        revision,
        loadedLive: revisions.live,
      }),
    );
  return {
    inReview: isInReviewCycle(revision.status),
    ownDraft: eventUserIdentity(revision.createdBy) === context.actorId,
    holdsReview,
    // Drafts from before contributor tracking have no contributors, so only
    // the author check above covers them.
    blockedFromApproving:
      featureBlocksSelfApproval(context, feature) &&
      (revision.contributors ?? []).some((id) => id === context.userId),
  };
}

// The early refusals of POST /revision/:id/review. Its CAS asks the same of the
// row it writes.
export function genericVerdictFacts(
  context: Context,
  revision: Revision,
): VerdictFacts {
  return {
    inReview: isInReviewCycle(revision.status),
    ownDraft:
      mayBeRevisionAuthor(revision.authorId, context.userId) ||
      isOwnRevision(context, revision),
    holdsReview: canRevisionOwnedAction(context, revision, "review"),
    blockedFromApproving:
      context.hasPremiumFeature("require-approvals") &&
      isUserBlockedFromApproving({
        settings: context.org.settings,
        entityType: revision.target.type,
        revision,
        userId: context.userId,
      }),
  };
}

// Recall and reopen: the author, or draft authority over the revision.
export function canRecallRevision(
  context: Context,
  revision: Revision,
): boolean {
  return (
    isRevisionAuthor(revision.authorId, context.userId) ||
    canRevisionOwnedAction(context, revision, "draft")
  );
}

export const canReopenRevision = canRecallRevision;

export async function featureReviewRights(
  context: Context,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  revisions: { live: FeatureRevisionInterface; base: FeatureRevisionInterface },
): Promise<ReviewRights> {
  const draft = { context, feature, draft: revision };
  const [facts, canRequestReview, canRecall, canDiscard, canReopen] =
    await Promise.all([
      featureVerdictFacts(context, feature, revision, revisions),
      canAdvanceFeatureDraft(draft),
      canRecallFeatureReview(draft),
      canDiscardFeatureDraft(draft),
      canReopenFeatureDraft(draft),
    ]);
  const canDraft = context.permissions.canEditFeatureDrafts(feature);
  return {
    ...verdictRights(facts),
    canComment: canCommentOnFeatureReview(context, feature),
    canRequestReview,
    canRecall,
    canDiscard,
    canReopen,
    canEditTitle: canDraft,
    // The endpoint takes comment authority. Offered, as on the Feature Flag
    // page, to draft authority, which always holds it.
    canEditDescription: canDraft,
  };
}

export async function genericReviewRights(
  context: Context,
  revision: Revision,
): Promise<ReviewRights> {
  const snapshot = revision.target.snapshot as Record<string, unknown>;
  const canDraft = canRevisionOwnedAction(context, revision, "draft");
  const [canRequestReview, canDiscard] = await Promise.all([
    canAdvanceRevision(context, revision),
    canDiscardRevision(context, revision),
  ]);
  return {
    ...verdictRights(genericVerdictFacts(context, revision)),
    canComment: canCommentOnRevision(revision.target.type, context, snapshot),
    canRequestReview,
    canRecall: canRecallRevision(context, revision),
    canDiscard,
    canReopen: canReopenRevision(context, revision),
    canEditTitle: canDraft,
    canEditDescription: canDraft,
  };
}
