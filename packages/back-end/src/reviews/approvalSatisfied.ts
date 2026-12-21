import type { Context } from "back-end/src/models/BaseModel";
import { featureApprovalSatisfied } from "back-end/src/reviews/adapters/feature";
import { genericPublishApproval } from "back-end/src/reviews/adapters/generic";
import { loadReviewTarget, type ReviewRef } from "back-end/src/reviews/targets";

// Whether its approvals let it publish, by the same check its review shows.
export async function reviewApprovalSatisfied(
  context: Context,
  ref: ReviewRef,
): Promise<boolean> {
  const target = await loadReviewTarget(context, ref);
  return target.engine === "feature"
    ? featureApprovalSatisfied(context, target.feature, target.revision)
    : (await genericPublishApproval(context, target.revision)).satisfied;
}
