import { isShownComment, Revision } from "shared/enterprise";
import { RevisionLog } from "shared/types/feature-revision";
import {
  EventUser,
  eventUser,
  ReviewAnchor,
  reviewAnchorSchema,
} from "shared/validators";

type ResolveUser = (id: string) => { name?: string; email?: string };

const ACTIVITY_ACTION_MAP: Record<string, string> = {
  created: "new revision",
  updated: "update",
  merged: "publish",
  discarded: "discard",
  reopened: "reopen",
  recalled: "Recall Review",
  "review-requested": "Review Requested",
  "scheduled-publish": "schedule publish",
  "scheduled-publish-updated": "update scheduled publish",
  "scheduled-publish-canceled": "cancel scheduled publish",
  "merge-recovered": "re-publish",
};

// Activity actions that duplicate entries already surfaced from reviews[].
const REVIEW_DUPLICATE_ACTIONS = new Set([
  "reviewed",
  "commented",
  "approved",
  "requested-changes",
]);

// Shape encoded into a "review-retracted" activity entry's description by the
// backend (RevisionModel.undoReview). The verdict is hard-deleted from
// reviews[], so the timeline reconstructs the original verdict card + a follow
// -up "Undo Review" marker from this so the shared retraction scan can render
// the muted "Retracted" badge (parity with feature soft-retain).
type RetractedVerdictPayload = {
  // The verdict's id in reviews[]; absent on retractions recorded before it was.
  reviewId?: string;
  decision?: "approve" | "request-changes" | "comment";
  verdictDate?: string;
  comment?: string;
  anchor?: ReviewAnchor;
  user?: EventUser;
  // Its author deleted the card; the retraction stays in the history.
  commentDeleted?: boolean;
};

// Marks a verdict row whose card its author deleted (as the feature engine's
// log does), so the review thread leaves it out.
const DELETED_CARD_VALUE = JSON.stringify({ commentDeleted: true });

function parseRetractedVerdict(
  description: string | null | undefined,
): RetractedVerdictPayload | null {
  if (!description) return null;
  try {
    const parsed: unknown = JSON.parse(description);
    if (typeof parsed !== "object" || parsed === null) return null;
    const {
      reviewId,
      decision,
      verdictDate,
      comment,
      anchor,
      user,
      commentDeleted,
    } = parsed as Record<string, unknown>;
    return {
      reviewId: typeof reviewId === "string" ? reviewId : undefined,
      commentDeleted: commentDeleted === true,
      decision:
        decision === "approve" ||
        decision === "request-changes" ||
        decision === "comment"
          ? decision
          : undefined,
      verdictDate: typeof verdictDate === "string" ? verdictDate : undefined,
      comment: typeof comment === "string" ? comment : undefined,
      anchor: reviewAnchorSchema.safeParse(anchor).data,
      user: eventUser.safeParse(user).data,
    };
  } catch {
    return null;
  }
}

export function revisionTimelineLogs(
  revision: Revision,
  resolveUser: ResolveUser,
): RevisionLog[] {
  const toUser = (id: string): RevisionLog["user"] => {
    const u = resolveUser(id);
    return {
      type: "dashboard",
      id,
      name: u.name ?? "",
      email: u.email ?? "",
    };
  };
  // The shared timeline sorts by ISO timestamp string, so emit ISO strings
  // (the runtime shape feature log data also uses) rather than Date objects.
  const iso = (d: Date | string): Date =>
    new Date(d).toISOString() as unknown as Date;

  const logs: RevisionLog[] = [];

  // This timeline doesn't thread replies, so a deleted comment's placeholder
  // has nothing to hold together. A deleted verdict is still history.
  for (const r of revision.reviews.filter(
    (r) => isShownComment(r) || r.decision !== "comment",
  )) {
    const action =
      r.decision === "approve"
        ? "Approved"
        : r.decision === "request-changes"
          ? "Requested Changes"
          : "Comment";
    logs.push({
      id: r.id,
      user: r.user ?? toUser(r.userId),
      timestamp: iso(r.dateCreated),
      action,
      subject: "",
      value: r.deleted
        ? DELETED_CARD_VALUE
        : r.comment
          ? JSON.stringify({ comment: r.comment })
          : "",
    });
  }

  for (const a of revision.activityLog) {
    if (REVIEW_DUPLICATE_ACTIONS.has(a.action)) continue;

    // A retracted verdict: hard-deleted from reviews[], so reconstruct the
    // original verdict row (so the shared scan can mark it "Retracted") plus
    // the "Undo Review" marker the scan looks for.
    if (a.action === "review-retracted") {
      const payload = parseRetractedVerdict(a.description);
      const verdictAction =
        payload?.decision === "approve"
          ? "Approved"
          : payload?.decision === "request-changes"
            ? "Requested Changes"
            : null;
      if (verdictAction && payload?.verdictDate) {
        // Its text isn't under `comment`, so the timeline renders it inline
        // and never offers Edit/Delete on a now-deleted reviews[] entry. The
        // shared retraction scan still pairs it with the "Undo Review" row
        // below to mark it "Retracted".
        logs.push({
          // The verdict's own id, so replies to it keep their thread.
          id: payload.reviewId ?? `${a.id}-verdict`,
          user: payload.user ?? a.user ?? toUser(a.userId),
          timestamp: iso(payload.verdictDate),
          action: verdictAction,
          subject: "",
          value: payload.commentDeleted
            ? DELETED_CARD_VALUE
            : payload.comment || payload.anchor
              ? JSON.stringify({
                  withdrawnComment: payload.comment,
                  anchor: payload.anchor,
                })
              : "",
        });
      }
      logs.push({
        id: a.id,
        user: a.user ?? toUser(a.userId),
        timestamp: iso(a.dateCreated),
        action: "Undo Review",
        subject: "",
        value: "",
      });
      continue;
    }

    const action = ACTIVITY_ACTION_MAP[a.action];
    if (!action) continue;
    logs.push({
      id: a.id,
      user: a.user ?? toUser(a.userId),
      timestamp: iso(a.dateCreated),
      action,
      subject: "",
      // Generic activity lacks per-entry snapshots, so no safe Details payload exists.
      value: "",
    });
  }

  return logs;
}
