import type { RequestedReviewer, ReviewerInput } from "shared/validators";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { Context } from "back-end/src/models/BaseModel";
import { getLiveAndBaseRevisionsForFeature } from "back-end/src/services/features";
import {
  buildRequestedReviewers,
  featurePolicyRules,
  reviewerChecks,
  validateReviewers,
} from "back-end/src/reviews/requestedReviewers";

export function featureProjects(feature: FeatureInterface): string[] {
  return feature.project ? [feature.project] : [];
}

// The full ask list a feature review request writes: policy teams for this
// change, the caller's picks, and earlier manual asks carried forward.
export async function prepareFeatureReviewRequest({
  context,
  feature,
  revision,
  reviewers,
  allowNonApprovers,
}: {
  context: Context;
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
  reviewers: ReviewerInput[];
  allowNonApprovers: boolean;
}): Promise<RequestedReviewer[]> {
  validateReviewers(reviewers, {
    ...reviewerChecks(context, "feature", featureProjects(feature)),
    allowNonApprovers,
  });
  const { live } = await getLiveAndBaseRevisionsForFeature({
    context,
    feature,
    revision,
  });
  return buildRequestedReviewers({
    context,
    previous: revision.requestedReviewers,
    policyRules: featurePolicyRules(context, feature, revision, live),
    manual: reviewers,
  });
}
