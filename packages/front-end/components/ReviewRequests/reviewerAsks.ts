import { z } from "zod";
import type {
  ReviewEngine,
  ReviewRequestView,
} from "@/components/Notifications/types";

// The statuses each engine's request-review endpoint takes. Editing a Feature
// Flag draft returns it to draft; a generic revision is re-submitted from
// changes-requested.
const REQUESTABLE: Record<ReviewEngine, readonly string[]> = {
  feature: ["draft"],
  generic: ["draft", "changes-requested"],
};

// Asks reach nobody until review is requested. When the approval rules require
// no review, the publish panel offers Publish only, so the request is offered
// beside the asks. After changes were requested, the request starts a new round
// that asks the same reviewers again. Requesting review stands a pending
// schedule down, so it is not offered while one is armed.
export function canSendOptionalReview(view: ReviewRequestView): boolean {
  return (
    REQUESTABLE[view.engine].includes(view.status) &&
    !view.publish.requiresReview &&
    view.permissions.canRequestReview &&
    (view.status === "changes-requested" ||
      view.reviewers.some((r) => r.kind === "ask")) &&
    !view.schedule.autoPublishOnApproval &&
    view.schedule.scheduledPublishAt === null
  );
}

// One click from anywhere in the review: required review from a draft, or the
// optional request beside the asks. An armed schedule leaves it to the panel,
// which says what requesting stands down.
export function canRequestReviewNow(view: ReviewRequestView): boolean {
  if (!view.publish.requiresReview) return canSendOptionalReview(view);
  return (
    REQUESTABLE[view.engine].includes(view.status) &&
    view.permissions.canRequestReview &&
    !view.schedule.autoPublishOnApproval &&
    view.schedule.scheduledPublishAt === null
  );
}

const nonApproverRefusal = z.object({ nonApproverIds: z.array(z.string()) });

export function nonApproverIds(response: unknown): string[] {
  const parsed = nonApproverRefusal.safeParse(response);
  return parsed.success ? parsed.data.nonApproverIds : [];
}
