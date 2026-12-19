import {
  askAnswered,
  isReaction,
  liveReviewers,
  reviewerEntries,
  reviewerRef,
  ReviewerState,
  ReviewerVerdict,
  teamMembersLookup,
  type PreviousVerdict,
} from "shared/enterprise";
import {
  ACTIVE_DRAFT_STATUSES,
  type NotificationEntity,
  type ReviewAnchor,
  type ReviewerRef,
  reviewAnchorSchema,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { hydrateRefs } from "back-end/src/notifications/hydrate";
import { refKey, reviewerEntity } from "back-end/src/notifications/entities";
import type { EntityRef } from "back-end/src/notifications/types";
import { reviewerChecks } from "back-end/src/reviews/requestedReviewers";
import type { ChangeSet } from "back-end/src/reviews/changeSet";
import { reviewRefKey, type ReviewTarget } from "back-end/src/reviews/targets";
import type { ReviewRights } from "back-end/src/reviews/rights";

export type Person = { id: string; name: string };

export type RawComment = {
  id: string;
  authorId: string | null;
  text: string;
  dateCreated: Date;
  anchor: ReviewAnchor | null;
  decision: "comment" | "approve" | "request-changes";
  // A change request its reviewer marked resolved.
  resolved: boolean;
  // Deleted while it had replies: a placeholder with no text or author. It
  // keeps its anchor, so its thread still says what it's about.
  deleted: boolean;
};

export function deletedComment(entry: {
  id: string;
  dateCreated: Date;
  anchor?: unknown;
}): RawComment {
  const anchor = reviewAnchorSchema.safeParse(entry.anchor);
  return {
    id: entry.id,
    authorId: null,
    text: "",
    dateCreated: entry.dateCreated,
    anchor: anchor.success ? anchor.data : null,
    decision: "comment",
    resolved: false,
    deleted: true,
  };
}

// A deleted comment stays only while a reply still hangs off it: a deleted
// verdict is kept as history, and has no card once its replies are gone.
export function withoutEmptyPlaceholders(comments: RawComment[]): RawComment[] {
  const replies = new Map<string, RawComment[]>();
  for (const c of comments) {
    if (c.anchor?.type !== "comment" || isReaction(c.anchor)) continue;
    replies.set(c.anchor.id, [...(replies.get(c.anchor.id) ?? []), c]);
  }
  const kept = (c: RawComment, seen: Set<string>): boolean =>
    !c.deleted ||
    (replies.get(c.id) ?? []).some(
      (r) => !seen.has(r.id) && kept(r, new Set([...seen, c.id])),
    );
  return comments.filter((c) => kept(c, new Set()));
}

export type ReviewComment = Omit<RawComment, "authorId"> & {
  author: Person | null;
  // Anchored to a rule that no longer exists: shown under "general".
  anchorMissing: boolean;
};

export type ReviewSchedule = {
  autoPublishOnApproval: boolean;
  scheduledPublishAt: Date | null;
};

export function reviewSchedule(r: {
  autoPublishOnApproval?: boolean | null;
  scheduledPublishAt?: Date | null;
}): ReviewSchedule {
  return {
    autoPublishOnApproval: !!r.autoPublishOnApproval,
    scheduledPublishAt: r.scheduledPublishAt ?? null,
  };
}

export type EngineReview = {
  versions: { draft: number | null; base: number | null; live: number | null };
  contributors: string[];
  verdicts: (ReviewerVerdict & { dateCreated: Date | null })[];
  comments: RawComment[];
  publish: { requiresReview: boolean; satisfied: boolean };
  divergence: boolean;
  changes: ChangeSet;
  ruleIds: string[];
  description: string;
  dateCreated: Date | null;
  schedule: ReviewSchedule;
  projectId: string | null;
  rights: ReviewRights;
  // Teams the approval rules require, judged on the state the engine read.
  policyTeamIds: string[];
  canPublish: boolean;
  canBypassApproval: boolean;
};

export type ReviewViewReviewer = ReviewerRef & {
  // "user": someone who reviewed; "ask": a live ask nobody has fulfilled yet.
  kind: "user" | "ask";
  name: string;
  state: ReviewerState;
  // The verdict given before a re-request, while the ask is open again.
  previousState: PreviousVerdict | null;
  // The team ask a reviewer's verdict fulfilled, when they weren't asked by
  // name. Re-review asks the team again.
  viaTeamId: string | null;
  canApprove: boolean;
  // Judged live from the org's approval rules; such an ask can't be removed.
  requiredByPolicy: boolean;
  // Who made the open ask, so only they and the one asked see it as such.
  askedById: string | null;
  // The one asked dismissed or commented on the ask since it was made. A first
  // ask stays awaiting a verdict.
  askAnswered: boolean;
};

export type ReviewRequestView = {
  engine: ReviewTarget["engine"];
  ref: string;
  target: NotificationEntity;
  status: string;
  reviewCycle: number;
  name: string;
  title: string | null;
  parent: { type: string; key: string; name: string };
  versions: EngineReview["versions"];
  author: Person | null;
  contributors: Person[];
  reviewers: ReviewViewReviewer[];
  verdicts: (EngineReview["verdicts"][number] & { name: string })[];
  comments: ReviewComment[];
  publish: EngineReview["publish"];
  divergence: boolean;
  changes: ChangeSet;
  description: string;
  opened: Date | null;
  schedule: ReviewSchedule;
  projectId: string | null;
  permissions: ReviewRights & {
    canManageAsks: boolean;
    canPublish: boolean;
    canBypassApproval: boolean;
  };
};

export function placeComments(
  comments: RawComment[],
  ruleIds: string[],
): (RawComment & { anchorMissing: boolean })[] {
  const present = new Set(ruleIds);
  return comments.map((c) => {
    const ruleId = c.anchor?.type === "rule" ? c.anchor.ruleId : undefined;
    return { ...c, anchorMissing: !!ruleId && !present.has(ruleId) };
  });
}

export async function buildReviewView(
  context: Context,
  target: ReviewTarget,
  engine: EngineReview,
): Promise<ReviewRequestView> {
  const live = liveReviewers(target.requestedReviewers);
  const comments = withoutEmptyPlaceholders(engine.comments);
  const personIds = [
    ...(target.authorId ? [target.authorId] : []),
    ...engine.contributors,
    ...engine.verdicts.map((v) => v.userId),
    ...comments.flatMap((c) => (c.authorId ? [c.authorId] : [])),
  ];
  const hydrated = await hydrateRefs(context, [
    target.target,
    ...personIds.map((id): EntityRef => ({ type: "user", id })),
    ...live.map(reviewerEntity),
  ]);
  const policyTeams = new Set(engine.policyTeamIds);
  const nameOf = (type: "user" | "team", id: string) =>
    hydrated.get(refKey({ type, id }))?.name ?? "";
  const person = (id: string | null): Person | null =>
    id ? { id, name: nameOf("user", id) } : null;
  const hydratedTarget = hydrated.get(refKey(target.target));
  const membersOf = teamMembersLookup(context.org);
  const { canReview } = reviewerChecks(context, target.reviewerScope);
  const closed = !(ACTIVE_DRAFT_STATUSES as readonly string[]).includes(
    target.status,
  );

  return {
    engine: target.engine,
    ref: reviewRefKey(target.ref),
    target: target.target,
    status: target.status,
    reviewCycle: target.reviewCycle,
    name: hydratedTarget?.name ?? "",
    title: hydratedTarget?.title ?? null,
    parent: {
      type: target.target.type,
      // What the entity's page and API are addressed by: a Constant's or
      // Config's key, otherwise the id.
      key: hydratedTarget?.key ?? target.target.id,
      name: hydratedTarget?.name ?? "",
    },
    versions: engine.versions,
    author: person(target.authorId),
    contributors: [...new Set(engine.contributors)]
      .filter((id) => id !== target.authorId)
      .map((id) => ({ id, name: nameOf("user", id) })),
    reviewers: reviewerEntries({
      asks: target.requestedReviewers,
      verdicts: engine.verdicts,
      membersOf,
      closed,
      participants: [...comments]
        .sort((a, b) => a.dateCreated.getTime() - b.dateCreated.getTime())
        .flatMap((c) =>
          !c.deleted &&
          c.authorId &&
          c.authorId !== target.authorId &&
          !engine.contributors.includes(c.authorId)
            ? [c.authorId]
            : [],
        ),
    }).map((e): ReviewViewReviewer => {
      const ref: ReviewerRef =
        e.kind === "user"
          ? { type: "user", userId: e.userId }
          : reviewerRef(e.ask);
      return {
        ...ref,
        kind: e.kind,
        name: hydrated.get(refKey(reviewerEntity(ref)))?.name ?? "",
        state: e.state,
        previousState: e.kind === "ask" ? e.previousState : null,
        viaTeamId: e.kind === "user" ? e.viaTeamId : null,
        canApprove: canReview(ref),
        requiredByPolicy:
          e.kind === "ask" &&
          ref.type === "team" &&
          policyTeams.has(ref.teamId),
        askedById: e.kind === "ask" ? e.ask.requestedByUserId : null,
        askAnswered: !!e.ask && askAnswered(e.ask),
      };
    }),
    verdicts: engine.verdicts.map((v) => ({
      ...v,
      name: nameOf("user", v.userId),
    })),
    comments: placeComments(comments, engine.ruleIds).map(
      ({ authorId, ...c }) => ({
        ...c,
        author: person(authorId),
      }),
    ),
    publish: engine.publish,
    divergence: engine.divergence,
    changes: engine.changes,
    description: engine.description,
    opened: engine.dateCreated,
    schedule: engine.schedule,
    projectId: engine.projectId,
    permissions: {
      ...engine.rights,
      canManageAsks: target.canManageAsks,
      canPublish: engine.canPublish,
      canBypassApproval: engine.canBypassApproval,
    },
  };
}
