import { z } from "zod";
import type {
  ReviewEngine,
  ReviewRequestView,
  ReviewViewReviewer,
} from "@/components/Notifications/types";

// Editing returns a feature draft to draft; a generic one resubmits from changes-requested.
const REQUESTABLE: Record<ReviewEngine, readonly string[]> = {
  feature: ["draft"],
  generic: ["draft", "changes-requested"],
};

// With a schedule armed, a request would hold it for an approval nothing requires.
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

// An author or contributor can't answer for their team, so don't show them its request.
export function askToAnswer(
  view: Pick<ReviewRequestView, "author" | "contributors">,
  mine: ReviewViewReviewer[],
  userId: string | undefined,
): ReviewViewReviewer | undefined {
  const wroteDraft = [view.author, ...view.contributors].some(
    (p) => !!p && p.id === userId,
  );
  const open = mine.filter((r) => !r.askAnswered);
  return (
    open.find((r) => r.type === "user") ?? (wroteDraft ? undefined : open[0])
  );
}

export function canRequestReviewNow(view: ReviewRequestView): boolean {
  if (!view.publish.requiresReview) return canSendOptionalReview(view);
  return (
    REQUESTABLE[view.engine].includes(view.status) &&
    view.permissions.canRequestReview
  );
}

const nonApproverRefusal = z.object({ nonApproverIds: z.array(z.string()) });

export function nonApproverIds(response: unknown): string[] {
  const parsed = nonApproverRefusal.safeParse(response);
  return parsed.success ? parsed.data.nonApproverIds : [];
}
