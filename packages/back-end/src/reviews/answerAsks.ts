import {
  isInReviewCycle,
  openAskOf,
  reviewerKey,
  sameReviewer,
  teamMembersLookup,
} from "shared/enterprise";
import type {
  NotificationEntity,
  RequestedReviewer,
  ReviewerRef,
} from "shared/validators";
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
import { workKey } from "back-end/src/work/types";

async function answerMyAsk(
  context: Context,
  target: ReviewTarget,
): Promise<void> {
  const userId = context.actorId;
  if (!userId || !isInReviewCycle(target.status)) return;
  const me: ReviewerRef = { type: "user", userId };
  const verdicts = targetVerdicts(target);
  const membersOf = teamMembersLookup(context.org);
  const now = new Date();
  let answered = false;
  await target.setRequestedReviewers((current) => {
    const mine = openAskOf(current, me, verdicts, membersOf);
    answered = !!mine;
    return (
      mine && current.map((a) => (a === mine ? { ...a, dateAnswered: now } : a))
    );
  });
  if (answered) await closeAnsweredAsks(context, target.target, [me], now);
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

const teamAskKey = (target: NotificationEntity, ask: ReviewerRef) =>
  `${workKey("reviews.requested", target)}:${reviewerKey(ask)}`;

// A team's ask made again since is new.
export function teamAskDismissedAt(
  dismissed: Map<string, Date>,
  target: NotificationEntity,
  ask: RequestedReviewer,
): Date | null {
  const at = dismissed.get(teamAskKey(target, ask));
  return at && at >= new Date(ask.dateRequested) ? at : null;
}

// Personal: a team's ask stays open for its other members.
async function dismissMyTeamsAsks(
  context: Context,
  target: ReviewTarget,
): Promise<void> {
  if (!isInReviewCycle(target.status)) return;
  const { notificationBadgeStates, notifications } = context.models;
  const verdicts = targetVerdicts(target);
  const membersOf = teamMembersLookup(context.org);
  const dismissed = await notificationBadgeStates.getMyDismissedWork();
  for (const teamId of notifications.myTeamIds()) {
    const team: ReviewerRef = { type: "team", teamId };
    const ask = openAskOf(target.requestedReviewers, team, verdicts, membersOf);
    if (!ask || teamAskDismissedAt(dismissed, target.target, ask)) continue;
    await notificationBadgeStates.dismissMyWork(
      teamAskKey(target.target, team),
    );
    await notifications.markReadAbout(target.target, "reviews.requested", team);
  }
}

// A draft is one to-do however many ways I was asked, so these cover them all.
export async function dismissMyAsks(
  context: Context,
  ref: ReviewRef,
  shown: ReviewerRef,
): Promise<void> {
  const target = await loadReviewTarget(context, ref);
  if (shown.type === "user") {
    if (shown.userId !== context.actorId) return;
    if (!canComment(context, target)) {
      context.permissions.throwPermissionError();
    }
    await answerMyAsk(context, target);
  }
  await dismissMyTeamsAsks(context, target);
}

export async function restoreMyAsks(
  context: Context,
  ref: ReviewRef,
  shown: ReviewerRef,
): Promise<void> {
  const target = await loadReviewTarget(context, ref);
  const { notificationBadgeStates, notifications } = context.models;
  if (shown.type === "user") {
    if (shown.userId !== context.actorId) return;
    if (!canComment(context, target)) {
      context.permissions.throwPermissionError();
    }
    await target.setRequestedReviewers((current) =>
      current.map((a) =>
        sameReviewer(a, shown) ? { ...a, dateAnswered: null } : a,
      ),
    );
    await notificationBadgeStates.dangerousBump([shown]);
  }
  for (const teamId of notifications.myTeamIds()) {
    await notificationBadgeStates.restoreMyWork(
      teamAskKey(target.target, { type: "team", teamId }),
    );
  }
}
