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
import type { DismissedWork } from "back-end/src/models/NotificationBadgeStateModel";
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
import { workKey } from "back-end/src/work/types";

async function answerMyAsk(
  context: Context,
  target: ReviewTarget,
  { byComment }: { byComment: boolean },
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
      mine &&
      current.map((a) =>
        a === mine
          ? { ...a, dateAnswered: now, answeredByComment: byComment }
          : a,
      )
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
export function teamAskDismissal(
  dismissed: Map<string, DismissedWork>,
  target: NotificationEntity,
  ask: RequestedReviewer,
): DismissedWork | null {
  const mine = dismissed.get(teamAskKey(target, ask));
  return mine && mine.at >= new Date(ask.dateRequested) ? mine : null;
}

// Personal: a team's ask stays open for its other members.
async function dismissTeamAsk(
  context: Context,
  target: NotificationEntity,
  ask: ReviewerRef,
  { byComment }: { byComment: boolean },
): Promise<void> {
  await context.models.notificationBadgeStates.dismissMyWork(
    teamAskKey(target, ask),
    { byComment },
  );
  await context.models.notifications.markReadAbout(
    target,
    "reviews.requested",
    ask,
  );
}

async function acknowledgeMyTeamsAsks(
  context: Context,
  target: ReviewTarget,
): Promise<void> {
  const { userId } = context;
  // Their team's ask isn't shown to an author or contributor.
  const wroteDraft = [target.authorId, ...target.contributors].includes(userId);
  if (!userId || wroteDraft || !isInReviewCycle(target.status)) return;
  const verdicts = targetVerdicts(target);
  const membersOf = teamMembersLookup(context.org);
  const dismissed =
    await context.models.notificationBadgeStates.getMyDismissedWork();
  for (const teamId of context.models.notifications.myTeamIds()) {
    const team: ReviewerRef = { type: "team", teamId };
    const ask = openAskOf(target.requestedReviewers, team, verdicts, membersOf);
    if (!ask || teamAskDismissal(dismissed, target.target, ask)) continue;
    await dismissTeamAsk(context, target.target, team, { byComment: true });
  }
}

export async function dismissOwnAsk(
  context: Context,
  ref: ReviewRef,
  ask: ReviewerRef,
): Promise<void> {
  const target = await loadReviewTarget(context, ref);
  if (ask.type === "team") {
    await dismissTeamAsk(context, target.target, ask, { byComment: false });
    return;
  }
  if (ask.userId !== context.actorId) return;
  if (!canComment(context, target)) context.permissions.throwPermissionError();
  await answerMyAsk(context, target, { byComment: false });
}

export async function restoreOwnAsk(
  context: Context,
  ref: ReviewRef,
  ask: ReviewerRef,
): Promise<void> {
  const target = await loadReviewTarget(context, ref);
  const { notificationBadgeStates } = context.models;
  if (ask.type === "team") {
    await notificationBadgeStates.restoreMyWork(teamAskKey(target.target, ask));
    return;
  }
  if (ask.userId !== context.actorId) return;
  if (!canComment(context, target)) context.permissions.throwPermissionError();
  await target.setRequestedReviewers((current) =>
    current.map((a) =>
      sameReviewer(a, ask) ? { ...a, dateAnswered: null } : a,
    ),
  );
  await notificationBadgeStates.dangerousBump([ask]);
}

// Call after the comment is saved: it stands if this fails.
export async function answerAsksByComment(
  context: Context,
  ref: ReviewRef,
): Promise<void> {
  try {
    const target = await loadReviewTarget(context, ref);
    await answerMyAsk(context, target, { byComment: true });
    await acknowledgeMyTeamsAsks(context, target);
  } catch (e) {
    logger.warn(e, "Could not answer review asks for a comment");
  }
}
