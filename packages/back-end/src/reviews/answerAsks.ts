import {
  answerAsks,
  isInReviewCycle,
  teamMembersLookup,
  verdictsFromFeatureReviews,
  verdictsFromRevisionReviews,
} from "shared/enterprise";
import type { ReviewerRef } from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { closeAnsweredAsks } from "back-end/src/notifications/pipeline";
import { canCommentOnRevision } from "back-end/src/revisions/revisionActions";
import {
  canCommentOnFeatureReview,
  holdsAnyFeatureReview,
} from "back-end/src/reviews/rights";
import {
  loadReviewTarget,
  type ReviewRef,
  type ReviewTarget,
} from "back-end/src/reviews/targets";
import { logger } from "back-end/src/util/logger";

// Answers the caller's asks still waiting on them, by name or through a team:
// no verdict and no activity entry, only the date on each ask.
async function answerOpenAsks(
  context: Context,
  target: ReviewTarget,
): Promise<void> {
  const userId = context.actorId;
  if (!userId || !isInReviewCycle(target.status)) return;
  const verdicts =
    target.engine === "feature"
      ? verdictsFromFeatureReviews(target.revision.reviews)
      : verdictsFromRevisionReviews(target.revision.reviews);
  const opts = {
    userId,
    verdicts,
    membersOf: teamMembersLookup(context.org),
    now: new Date(),
  };
  let answered: ReviewerRef[] = [];
  await target.setRequestedReviewers((current) => {
    const result = answerAsks(current, opts);
    answered = result.answered;
    return answered.length ? result.list : null;
  });
  await closeAnsweredAsks(context, target.target, answered, opts.now);
}

function canComment(context: Context, target: ReviewTarget): boolean {
  if (target.engine === "feature") {
    return (
      canCommentOnFeatureReview(context, target.feature) ||
      holdsAnyFeatureReview(context, target.feature)
    );
  }
  return canCommentOnRevision(
    target.revision.target.type,
    context,
    target.revision.target.snapshot as Record<string, unknown>,
  );
}

// Nothing waiting on the caller changes nothing.
export async function dismissOwnAsks(
  context: Context,
  ref: ReviewRef,
): Promise<void> {
  const target = await loadReviewTarget(context, ref);
  if (!canComment(context, target)) context.permissions.throwPermissionError();
  await answerOpenAsks(context, target);
}

// Call after the comment is saved. The comment stands if this fails.
export async function answerAsksByComment(
  context: Context,
  ref: ReviewRef,
): Promise<void> {
  try {
    await answerOpenAsks(context, await loadReviewTarget(context, ref));
  } catch (e) {
    logger.warn(e, "Could not answer review asks for a comment");
  }
}
