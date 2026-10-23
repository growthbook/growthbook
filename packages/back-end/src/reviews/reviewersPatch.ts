import {
  applyReviewersPatch,
  reviewerKey,
  teamMembersLookup,
  verdictsFromFeatureReviews,
  verdictsFromRevisionReviews,
  type ReviewersChange,
  type ReviewersPatch,
} from "shared/enterprise";
import type { ReviewerRef } from "shared/validators";
import type { ReqContext } from "back-end/types/request";
import { BadRequestError } from "back-end/src/util/errors";
import {
  requesterUserId,
  reviewerChecks,
  validateReviewers,
} from "back-end/src/reviews/requestedReviewers";
import {
  loadReviewTarget,
  policyRequiredTeamIds,
  type ReviewTarget,
} from "back-end/src/reviews/targets";
import { dispatchFeatureRevisionEvent } from "back-end/src/services/featureRevisionEvents";
import { getRevisionWebhookAdapter } from "back-end/src/events/revisionWebhookAdapters";
import { reviewersChangedFields } from "back-end/src/events/reviewSnapshots";

// One reviewersChanged event per save, on whichever engine holds the draft.
async function dispatchReviewerEvent(
  context: ReqContext,
  target: ReviewTarget,
  change: ReviewersChange,
) {
  const fields = reviewersChangedFields(change);
  if (target.engine === "generic") {
    await getRevisionWebhookAdapter(target.revision.target.type)?.dispatch(
      context,
      target.revision,
      { type: "reviewersChanged", ...fields },
    );
    return;
  }
  await dispatchFeatureRevisionEvent(
    context,
    target.feature,
    target.revision,
    "revision.reviewersChanged",
    fields,
  );
}

function hasReviewerChanges(change: ReviewersChange): boolean {
  return (
    change.added.length + change.removed.length + change.reRequested.length > 0
  );
}

const patchErrors = {
  conflict: (ref: ReviewerRef) =>
    `A reviewer can only be in one of add, remove and reRequest: ${reviewerKey(ref)}`,
  policy: () =>
    "This team is required by the review policy and cannot be removed",
  "not-reviewed": (ref: ReviewerRef) =>
    `Only a reviewer who already reviewed this round can be asked again: ${reviewerKey(ref)}`,
};

// Adds, removes and re-requests reviewers in one write, then emits one
// reviewersChanged event listing only what changed. Returns the reloaded
// target. The caller has checked canManageAsks and that the draft is open.
export async function saveReviewers(
  context: ReqContext,
  target: ReviewTarget,
  patch: ReviewersPatch & { allowNonApprovers?: boolean },
): Promise<ReviewTarget> {
  const { add = [], remove = [], reRequest = [] } = patch;
  if (reRequest.length && target.status === "draft") {
    throw new BadRequestError("Request a review before asking reviewers again");
  }
  validateReviewers(add, {
    ...reviewerChecks(context, target.permissionModel, target.projects),
    allowNonApprovers: !!patch.allowNonApprovers,
  });
  const policyTeams = remove.length
    ? await policyRequiredTeamIds(context, target)
    : new Set<string>();
  const verdicts =
    target.engine === "feature"
      ? verdictsFromFeatureReviews(target.revision.reviews)
      : verdictsFromRevisionReviews(target.revision.reviews);
  const opts = {
    verdicts,
    membersOf: teamMembersLookup(context.org),
    requiredByPolicy: (r: ReviewerRef) =>
      r.type === "team" && policyTeams.has(r.teamId),
    requestedByUserId: requesterUserId(context),
    now: new Date(),
  };
  let change: ReviewersChange = { added: [], removed: [], reRequested: [] };
  await target.setRequestedReviewers((current) => {
    const result = applyReviewersPatch(
      current,
      { add, remove, reRequest },
      opts,
    );
    if (!result.ok) {
      throw new BadRequestError(patchErrors[result.error](result.reviewer));
    }
    change = result.change;
    return hasReviewerChanges(change) ? result.list : null;
  });
  if (!hasReviewerChanges(change)) return target;
  const reloaded = await loadReviewTarget(context, target.ref);
  // A draft not yet in review asks no one until review is requested.
  if (reloaded.status !== "draft") {
    await dispatchReviewerEvent(context, reloaded, change);
  }
  return reloaded;
}
