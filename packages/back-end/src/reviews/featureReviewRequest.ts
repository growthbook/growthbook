import type { RequestedReviewer, ReviewerInput } from "shared/validators";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { Context } from "back-end/src/models/BaseModel";
import { notificationCenterOnFor } from "back-end/src/middleware/requireNotificationCenter";
import { getLiveRevisionForFeature } from "back-end/src/services/features";
import {
  buildRequestedReviewers,
  featurePolicyRules,
  featureReviewerScope,
  reviewerChecks,
  validateReviewers,
} from "back-end/src/reviews/requestedReviewers";

// Undefined while the notification center is off: the request then asks no
// one and leaves the stored asks as they are.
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
}): Promise<RequestedReviewer[] | undefined> {
  if (!notificationCenterOnFor(context)) return undefined;
  validateReviewers(reviewers, {
    ...reviewerChecks(
      context,
      featureReviewerScope(context, feature, revision),
    ),
    allowNonApprovers,
  });
  const live = await getLiveRevisionForFeature(context, feature);
  return buildRequestedReviewers({
    context,
    previous: revision.requestedReviewers,
    policyRules: featurePolicyRules(context, feature, revision, live),
    manual: reviewers,
  });
}
