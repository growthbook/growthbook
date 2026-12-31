import {
  answerAsks,
  isInReviewCycle,
  teamMembersLookup,
} from "shared/enterprise";
import type { ReviewerRef } from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { closeAnsweredAsks } from "back-end/src/notifications/pipeline";
import { canCommentOnRevision } from "back-end/src/revisions/revisionActions";
import {
  canCommentOnFeatureReview,
  holdsAnyFeatureReview,
} from "back-end/src/reviews/rights";
import { targetVerdicts } from "back-end/src/reviews/requestedReviewers";
import {
  loadReviewTarget,
  type ReviewRef,
  type ReviewTarget,
} from "back-end/src/reviews/targets";
import { logger } from "back-end/src/util/logger";

// An author or contributor answers only asks naming them: their team's still waits on others.
async function answerOpenAsks(
  context: Context,
  target: ReviewTarget,
  only?: ReviewerRef,
): Promise<void> {
  const userId = context.actorId;
  if (!userId || !isInReviewCycle(target.status)) return;
  const verdicts = targetVerdicts(target);
  const opts = {
    userId,
    verdicts,
    membersOf: teamMembersLookup(context.org),
    now: new Date(),
    byNameOnly:
      userId === target.authorId || target.contributors.includes(userId),
    only,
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

export async function dismissOwnAsk(
  context: Context,
  ref: ReviewRef,
  ask: ReviewerRef,
): Promise<void> {
  const target = await loadReviewTarget(context, ref);
  if (!canComment(context, target)) context.permissions.throwPermissionError();
  await answerOpenAsks(context, target, ask);
}

// Call after the comment is saved: it stands if this fails.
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
