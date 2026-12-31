import {
  askAnswered,
  askFulfilled,
  isInReviewCycle,
  liveReviewers,
  reviewerKey,
  reviewerRef,
  teamMembersLookup,
  type ReviewerVerdict,
} from "shared/enterprise";
import type { NotificationEntity, RequestedReviewer } from "shared/validators";
import { getFeatureRevisionsAskingReviewers } from "back-end/src/models/FeatureRevisionModel";
import type { DismissedWork } from "back-end/src/models/NotificationBadgeStateModel";
import {
  featureDraftEntity,
  refKey,
  revisionEntity,
} from "back-end/src/notifications/entities";
import { hydrateRefs, rowContext } from "back-end/src/notifications/hydrate";
import { getFactory } from "back-end/src/notifications/registry";
import { recipientsOf } from "back-end/src/notifications/rowQueries";
import {
  dismissOwnAsk,
  restoreOwnAsk,
  teamAskDismissal,
} from "back-end/src/reviews/answerAsks";
import type { ReviewRef } from "back-end/src/reviews/targets";
import type { WorkSource } from "back-end/src/work/types";

const MAX_PAGES = 5;

const time = (d: Date | string | null | undefined) =>
  d ? new Date(d).getTime() : 0;

function reviewRef(subject: NotificationEntity): ReviewRef | null {
  if (subject.type === "feature") {
    return subject.version === undefined
      ? null
      : { engine: "feature", featureId: subject.id, version: subject.version };
  }
  return subject.revisionId
    ? { engine: "generic", id: subject.revisionId }
    : null;
}

type MyAsk = {
  ask: RequestedReviewer;
  dismissedAt: Date | null;
  acknowledged: boolean;
};

// The one ask a draft is listed for: a dismissed one only once none is open.
function myAsk(
  asks: RequestedReviewer[],
  verdicts: ReviewerVerdict[],
  userId: string,
  teamIds: string[],
  membersOf: (teamId: string) => string[],
  teamDismissal: (ask: RequestedReviewer) => DismissedWork | null,
): MyAsk | null {
  const mine = liveReviewers(asks).flatMap((ask): MyAsk[] => {
    const isMine =
      ask.type === "user"
        ? ask.userId === userId
        : teamIds.includes(ask.teamId);
    // Without its answer, which would count a dismissed re-ask as fulfilled.
    if (
      !isMine ||
      askFulfilled({ ...ask, dateAnswered: null }, verdicts, membersOf)
    ) {
      return [];
    }
    if (ask.type === "team") {
      const mine = teamDismissal(ask);
      return [
        {
          ask,
          dismissedAt: mine?.at ?? null,
          acknowledged: !!mine?.byComment,
        },
      ];
    }
    const answered = askAnswered(ask) && ask.dateAnswered;
    return [
      {
        ask,
        dismissedAt: answered ? new Date(answered) : null,
        acknowledged: !!answered && !!ask.answeredByComment,
      },
    ];
  });
  const open = mine.filter((m) => !m.dismissedAt);
  const from = open.length ? open : mine;
  return from.find((m) => m.ask.type === "user") ?? from[0] ?? null;
}

export const reviewRequestsSource: WorkSource = {
  type: "reviews.requested",
  standsFor: ["reviews.requested"],
  async list(ctx, limit, wantDismissed) {
    const userId = ctx.userId;
    if (!userId) return [];
    const mine = recipientsOf(userId, ctx.org, ctx.teams ?? []);
    const keys = mine.map(reviewerKey);
    const teamIds = mine.flatMap((r) => (r.type === "team" ? [r.teamId] : []));
    const membersOf = teamMembersLookup(ctx.org);
    const dismissed =
      await ctx.models.notificationBadgeStates.getMyDismissedWork();

    const openIn = async (subjects: NotificationEntity[]) => {
      const live = await hydrateRefs(ctx, subjects);
      return subjects.flatMap((subject) => {
        const entity = live.get(refKey(subject));
        if (!entity?.exists || !entity.canView) return [];
        if (!isInReviewCycle(entity.status)) return [];
        const verdicts = entity.verdicts ?? [];
        // A team asked to review its own member's draft waits on the others.
        const mine = myAsk(
          entity.asks ?? [],
          verdicts,
          userId,
          entity.authors?.includes(userId) ? [] : teamIds,
          membersOf,
          (a) => teamAskDismissal(dismissed, subject, a),
        );
        return mine && !!mine.dismissedAt === wantDismissed
          ? [{ subject, entity, verdicts, ...mine }]
          : [];
      });
    };

    // The query also returns asks already settled, so read on past those.
    const found: Awaited<ReturnType<typeof openIn>> = [];
    for (let page = 0; page < MAX_PAGES && found.length < limit; page++) {
      const range = { limit, skip: page * limit };
      const [features, generic] = await Promise.all([
        getFeatureRevisionsAskingReviewers(ctx.org.id, keys, range),
        ctx.models.revisions.dangerousGetAskingReviewers(keys, range),
      ]);
      found.push(
        ...(await openIn([
          ...features.map(featureDraftEntity),
          ...generic.map(revisionEntity),
        ])),
      );
      if (features.length < limit && generic.length < limit) break;
    }

    const people = await hydrateRefs(ctx, [
      ...found.flatMap(({ ask }) =>
        ask.requestedByUserId
          ? [{ type: "user" as const, id: ask.requestedByUserId }]
          : [],
      ),
      ...found.flatMap(({ ask }) =>
        ask.type === "team" ? [{ type: "team" as const, id: ask.teamId }] : [],
      ),
    ]);
    const nameOf = (ref: { type: "user" | "team"; id: string }) =>
      people.get(refKey(ref))?.name || null;

    return found.map((item) => {
      const { subject, entity, ask, verdicts, dismissedAt, acknowledged } =
        item;
      const asker = ask.requestedByUserId
        ? nameOf({ type: "user", id: ask.requestedByUserId })
        : null;
      const team =
        ask.type === "team"
          ? (nameOf({ type: "team", id: ask.teamId }) ?? "your team")
          : null;
      const again =
        ask.type === "user" &&
        verdicts.some(
          (v) =>
            v.userId === userId &&
            time(v.dateCreated) <= time(ask.dateRequested),
        );
      return {
        subject,
        recipient: reviewerRef(ask),
        since: new Date(ask.dateRequested),
        dismissedAt,
        acknowledged,
        severity: "action",
        icon: "clipboard",
        sentence: {
          actorName: asker,
          verb: team
            ? `${asker ? "asked" : "Asked"} ${team} to review`
            : `${asker ? "asked" : "Asked"} you to review`,
          objectName: entity.name,
          title: entity.title ?? null,
          ...(again ? { suffix: "again" } : {}),
        },
        context: rowContext(subject, entity),
        path: getFactory(subject.type)?.route(subject, null, entity) ?? null,
      };
    });
  },
  async dismiss(ctx, { subject, recipient }) {
    const ref = reviewRef(subject);
    if (ref) await dismissOwnAsk(ctx, ref, recipient);
  },
  async restore(ctx, { subject, recipient }) {
    const ref = reviewRef(subject);
    if (ref) await restoreOwnAsk(ctx, ref, recipient);
  },
};
