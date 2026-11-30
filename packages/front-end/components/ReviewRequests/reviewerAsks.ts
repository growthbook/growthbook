import { z } from "zod";
import type { ReviewRequestView } from "@/components/Notifications/types";

// A draft's asks reach nobody until review is requested. When the approval
// rules require no review, the publish panel offers Publish only, so the
// request is offered beside the asks. Requesting review stands a pending
// schedule down, so it is not offered while one is armed.
export function canSendOptionalReview(view: ReviewRequestView): boolean {
  return (
    view.status === "draft" &&
    !view.publish.requiresReview &&
    view.permissions.canRequestReview &&
    view.reviewers.some((r) => r.kind === "ask") &&
    !view.schedule.autoPublishOnApproval &&
    view.schedule.scheduledPublishAt === null
  );
}

const nonApproverRefusal = z.object({ nonApproverIds: z.array(z.string()) });

export function nonApproverIds(response: unknown): string[] {
  const parsed = nonApproverRefusal.safeParse(response);
  return parsed.success ? parsed.data.nonApproverIds : [];
}
