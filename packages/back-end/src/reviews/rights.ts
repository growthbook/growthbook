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

// One right per review control, each asked the way that control's endpoint
// asks it, so a control is never offered where its endpoint refuses.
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

// Both verdicts need a revision in review, review authority and someone other
// than its author; approving also refuses a contributor blockSelfApproval bars.
export function verdictRights({
  inReview,
  ownDraft,
  holdsReview,
  blockedFromApproving,
}: {
  inReview: boolean;
  ownDraft: boolean;
  holdsReview: boolean;
  blockedFromApproving: boolean;
}): Pick<ReviewRights, "canApprove" | "canRequestChanges"> {
  const canRequestChanges = inReview && !ownDraft && holdsReview;
  return {
    canRequestChanges,
    canApprove: canRequestChanges && !blockedFromApproving,
  };
}

// As postFeatureReviewOrComment and the feature draft endpoints ask.
export async function featureReviewRights(
  context: Context,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
): Promise<ReviewRights> {
  const inReview = isInReviewCycle(revision.status);
  const holdsReview = async () =>
    context.permissions.canReviewFeatureDrafts(
      feature,
      ANY_REVIEW_FOOTPRINT,
      featureReviewCandidateProjects(feature, context.org.settings),
    ) &&
    context.permissions.canReviewFeatureDrafts(
      feature,
      await getFeatureReviewFootprint({ context, feature, revision }),
      await getFeatureReviewApproverProjects({ context, feature, revision }),
    );
  const requireReviews = context.org.settings?.requireReviews;
  const blockSelfApproval = Array.isArray(requireReviews)
    ? !!getReviewSetting(requireReviews, feature)?.blockSelfApproval
    : false;
  const canComment = canCommentOnRevisionEntity(
    context.permissions,
    "feature",
    null,
    { project: feature.project },
  );
  const draft = { context, feature, draft: revision };
  const [canRequestReview, canRecall, canDiscard, canReopen] =
    await Promise.all([
      canAdvanceFeatureDraft(draft),
      canRecallFeatureReview(draft),
      canDiscardFeatureDraft(draft),
      canReopenFeatureDraft(draft),
    ]);
  return {
    ...verdictRights({
      inReview,
      ownDraft: eventUserIdentity(revision.createdBy) === context.actorId,
      // Only asked in review: the footprint needs a base revision to measure.
      holdsReview: inReview && (await holdsReview()),
      blockedFromApproving:
        blockSelfApproval &&
        (revision.contributors ?? []).some((id) => id === context.userId),
    }),
    canComment,
    canRequestReview,
    canRecall,
    canDiscard,
    canReopen,
    canEditTitle: context.permissions.canEditFeatureDrafts(feature),
    // The endpoint takes comment authority; offered, as on the Feature Flag
    // page, to draft authority, which always holds it.
    canEditDescription: context.permissions.canEditFeatureDrafts(feature),
  };
}

// As the /revision/:id endpoints ask, and the CAS each one re-asks on the row.
export async function genericReviewRights(
  context: Context,
  revision: Revision,
): Promise<ReviewRights> {
  const snapshot = revision.target.snapshot as Record<string, unknown>;
  const canDraft = canRevisionOwnedAction(context, revision, "draft");
  const isAuthor = isRevisionAuthor(revision.authorId, context.userId);
  const [canRequestReview, canDiscard] = await Promise.all([
    canAdvanceRevision(context, revision),
    canDiscardRevision(context, revision),
  ]);
  return {
    ...verdictRights({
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
    }),
    canComment: canCommentOnRevision(revision.target.type, context, snapshot),
    canRequestReview,
    canRecall: isAuthor || canDraft,
    canDiscard,
    canReopen: isAuthor || canDraft,
    canEditTitle: canDraft,
    canEditDescription: canDraft,
  };
}
