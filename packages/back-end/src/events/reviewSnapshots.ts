import {
  liveReviewers,
  type ReviewersChange,
  type Revision,
} from "shared/enterprise";
import {
  eventUserPersonId,
  type RequestedReviewer,
  type ReviewAnchor,
  type ReviewerRef,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { parseMentions } from "back-end/src/notifications/mentions";

export type CommentInput = {
  id: string;
  body: string;
  anchor?: ReviewAnchor | null;
};

export type ReviewDecision = "approve" | "request-changes";

export type { ReviewersChange };

export type ReviewSnapshotAction =
  | { verb: "reviewRequested" }
  | ({ verb: "reviewersChanged" } & ReviewersChange)
  | { verb: "approved" | "changesRequested"; comment: CommentInput | null }
  | { verb: "reviewRetracted"; previousDecision: ReviewDecision | null }
  | { verb: "commented" | "commentDeleted"; comment: CommentInput }
  | { verb: "commentEdited"; before: CommentInput; after: CommentInput }
  | { verb: "published" | "discarded" | "recalled" };

export const REVIEW_VERBS = [
  "reviewRequested",
  "reviewersChanged",
  "approved",
  "changesRequested",
  "reviewRetracted",
  "commented",
  "commentEdited",
  "commentDeleted",
  "published",
  "discarded",
  "recalled",
] as const;
export type ReviewVerb = (typeof REVIEW_VERBS)[number];

export function isReviewVerb(verb: string): verb is ReviewVerb {
  return (REVIEW_VERBS as readonly string[]).includes(verb);
}

// Members and teams of this org only; a mention token can name anyone.
export function mentionedRefs(
  context: Pick<Context, "org" | "teams">,
  body: string,
): ReviewerRef[] {
  const memberIds = new Set((context.org.members ?? []).map((m) => m.id));
  const teamIds = new Set((context.teams ?? []).map((t) => t.id));
  return parseMentions(body).filter((m) =>
    m.type === "user" ? memberIds.has(m.userId) : teamIds.has(m.teamId),
  );
}

function mentionIds(context: Pick<Context, "org" | "teams">, body: string) {
  const refs = mentionedRefs(context, body);
  return {
    mentionedUserIds: refs.flatMap((r) =>
      r.type === "user" ? [r.userId] : [],
    ),
    mentionedTeamIds: refs.flatMap((r) =>
      r.type === "team" ? [r.teamId] : [],
    ),
  };
}

export function requestedReviewerRefs(
  requestedReviewers: RequestedReviewer[] | undefined | null,
): ReviewerRef[] {
  return liveReviewers(requestedReviewers).map((r) =>
    r.type === "user"
      ? { type: "user", userId: r.userId }
      : { type: "team", teamId: r.teamId },
  );
}

type ReviewContext = Pick<Context, "org" | "teams" | "auditUser">;
type LiveAsks = RequestedReviewer[] | undefined | null;

function commentLocation(c: CommentInput) {
  return { commentId: c.id, anchor: c.anchor ?? null };
}

// Requested teams the actor is on: any verdict answers their ask.
function fulfilledTeamIds(
  context: ReviewContext,
  requestedReviewers: LiveAsks,
): string[] {
  const actorId = eventUserPersonId(context.auditUser);
  if (!actorId) return [];
  const actor = (context.org.members ?? []).find((m) => m.id === actorId);
  return liveReviewers(requestedReviewers).flatMap((r) =>
    r.type === "team" && (actor?.teams ?? []).includes(r.teamId)
      ? [r.teamId]
      : [],
  );
}

export function commentFields(
  context: Pick<Context, "org" | "teams">,
  comment: CommentInput,
) {
  return {
    ...commentLocation(comment),
    ...mentionIds(context, comment.body),
  };
}

// The verdict's text is the payload's `reviewComment`.
export function verdictFields(
  context: ReviewContext,
  requestedReviewers: LiveAsks,
  comment: CommentInput | null,
) {
  return {
    ...(comment ? commentFields(context, comment) : {}),
    fulfilledTeamIds: fulfilledTeamIds(context, requestedReviewers),
  };
}

export function retractedFields(
  context: ReviewContext,
  requestedReviewers: LiveAsks,
  previousDecision: ReviewDecision | null,
) {
  return {
    previousDecision,
    fulfilledTeamIds: fulfilledTeamIds(context, requestedReviewers),
  };
}

export function reviewersChangedFields(
  change: ReviewersChange,
): ReviewersChange {
  return {
    added: change.added,
    removed: change.removed,
    reRequested: change.reRequested,
  };
}

export function commentEditedFields(
  context: Pick<Context, "org" | "teams">,
  before: CommentInput,
  after: CommentInput,
) {
  return {
    ...commentFields(context, after),
    previousComment: before.body,
    reviewComment: after.body,
  };
}

export function commentDeletedFields(
  context: Pick<Context, "org" | "teams">,
  comment: CommentInput,
) {
  return { ...commentFields(context, comment), reviewComment: comment.body };
}

// An edit that leaves the text as it was (e.g. only the anchor moved) emits
// no commentEdited event.
export function commentTextChanged(
  before: Pick<CommentInput, "body">,
  after: Pick<CommentInput, "body">,
): boolean {
  return before.body !== after.body;
}

// The log entry a verdict or comment wrote, as the comment its event carries.
// A verdict with no note names its entry too: an edit can add a note later,
// and the rows that show the verdict find it by this id.
export function reviewEntryComment(
  entry: { id?: string; anchor?: ReviewAnchor | null } | undefined,
  text: string | null | undefined,
): CommentInput | null {
  return entry?.id
    ? { id: entry.id, body: text ?? "", anchor: entry.anchor ?? null }
    : null;
}

// A verdict or comment just appended to a generic revision's reviews.
export function latestReviewComment(
  revision: Pick<Revision, "reviews">,
  text: string | null | undefined,
): CommentInput | null {
  return reviewEntryComment(
    revision.reviews[revision.reviews.length - 1],
    text,
  );
}

export function reviewEventFields(
  context: ReviewContext,
  requestedReviewers: LiveAsks,
  action: ReviewSnapshotAction,
) {
  switch (action.verb) {
    case "reviewersChanged":
      return reviewersChangedFields(action);
    case "approved":
    case "changesRequested":
      return verdictFields(context, requestedReviewers, action.comment);
    case "reviewRetracted":
      return retractedFields(
        context,
        requestedReviewers,
        action.previousDecision,
      );
    case "commented":
      return commentFields(context, action.comment);
    case "commentEdited":
      return commentEditedFields(context, action.before, action.after);
    case "commentDeleted":
      return commentDeletedFields(context, action.comment);
    case "reviewRequested":
    case "published":
    case "discarded":
    case "recalled":
      return {};
  }
}

export function defaultSnapshotAction(
  verb: string,
): ReviewSnapshotAction | null {
  switch (verb) {
    case "reviewRequested":
    case "published":
    case "discarded":
    case "recalled":
      return { verb };
    case "approved":
    case "changesRequested":
      return { verb, comment: null };
    case "reviewRetracted":
      return { verb, previousDecision: null };
    default:
      return null;
  }
}

// The verdict a user had standing on a revision, before they withdraw it.
export function standingDecision(
  revision: Pick<Revision, "reviews">,
  userId: string | null | undefined,
): ReviewDecision | null {
  const verdict = [...revision.reviews]
    .reverse()
    .find(
      (r) =>
        r.userId === userId &&
        (r.decision === "approve" || r.decision === "request-changes"),
    );
  return verdict?.decision === "approve" ||
    verdict?.decision === "request-changes"
    ? verdict.decision
    : null;
}
