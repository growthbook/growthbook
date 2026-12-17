import omit from "lodash/omit";
import { isReaction, standingReviews, type Revision } from "shared/enterprise";
import { eventUserIdentity, type ReviewAnchor } from "shared/validators";
import type { FeatureRevisionLogInterface } from "back-end/src/validators/feature-revision-log";
import { logPayload } from "back-end/src/models/featureRevisionLogValue";

export const STANDING_VERDICT_MESSAGE =
  "This verdict still counts. Retract it before deleting it.";

type CommentEntry = {
  id: string;
  anchor?: ReviewAnchor | null;
  deleted?: boolean;
};

const parentOf = (entry: CommentEntry) =>
  entry.anchor?.type === "comment" ? entry.anchor.id : null;

// Deleting a comment with replies leaves a scrubbed placeholder so the replies
// keep their thread. Deleting the last reply under a placeholder removes the
// placeholder too. Reactions keep nothing alive and go with their comment.
// A record (a verdict) is marked deleted, never removed: it is also the review's
// history. An emptied chain stops at one, and the review view hides it.
export function planCommentRemoval<T extends CommentEntry>(
  entries: T[],
  id: string,
  isRecord: (entry: NoInfer<T>) => boolean = () => false,
): { placeholder: boolean; remove: string[] } {
  const children = (parentId: string) =>
    entries.filter((e) => parentOf(e) === parentId);
  const reactionsTo = (parentId: string) =>
    children(parentId)
      .filter((e) => isReaction(e.anchor))
      .map((e) => e.id);
  const hasReplies = (parentId: string, ignoring: Set<string>) =>
    children(parentId).some(
      (e) => !ignoring.has(e.id) && !isReaction(e.anchor),
    );

  if (hasReplies(id, new Set())) {
    return { placeholder: true, remove: reactionsTo(id) };
  }

  const target = entries.find((e) => e.id === id);
  const remove = new Set([id, ...reactionsTo(id)]);
  let parentId = target && !isRecord(target) ? parentOf(target) : null;
  while (parentId && !remove.has(parentId)) {
    const parent = entries.find((e) => e.id === parentId);
    if (!parent?.deleted || isRecord(parent) || hasReplies(parent.id, remove))
      break;
    remove.add(parent.id);
    reactionsTo(parent.id).forEach((r) => remove.add(r));
    parentId = parentOf(parent);
  }
  if (target && isRecord(target)) remove.delete(id);
  return { placeholder: false, remove: [...remove] };
}

// What a deleted verdict card keeps in its log entry: all but what it said.
export function deletedCommentPayload(
  payload: Record<string, unknown>,
): string {
  return JSON.stringify({ ...omit(payload, "comment"), commentDeleted: true });
}

type Review = Revision["reviews"][number];
type ActivityEntry = Revision["activityLog"][number];
type RevisionThread = Pick<Revision, "reviews" | "activityLog">;

const isVerdict = (r: Pick<Review, "decision">) => r.decision !== "comment";

// Before retractions recorded the verdict's id, its card went by this one.
export const legacyRetractedVerdictId = (activityId: string) =>
  `${activityId}-verdict`;

// The review-retracted entry behind a retracted verdict's card.
export function retractedVerdictEntry(
  activityLog: ActivityEntry[],
  cardId: string,
): { entry: ActivityEntry; payload: Record<string, unknown> } | null {
  for (const entry of activityLog) {
    if (entry.action !== "review-retracted") continue;
    const payload = logPayload(entry.description ?? "");
    if (
      payload.reviewId === cardId ||
      legacyRetractedVerdictId(entry.id) === cardId
    ) {
      return { entry, payload };
    }
  }
  return null;
}

// Deletes one of `userId`'s cards from a generic revision's thread. A verdict
// that still counts is refused. One that doesn't stays as a record: kept in
// reviews[] marked deleted (its decision still folds into the standing
// verdicts), or, once retracted, marked on its review-retracted entry.
export function deleteRevisionThreadEntry(
  thread: RevisionThread,
  id: string,
  userId: string,
): RevisionThread {
  const entry = thread.reviews.find((r) => r.id === id);
  if (entry) {
    if (entry.userId !== userId) {
      throw new Error("You can only delete your own comment");
    }
    if (isVerdict(entry) && standingReviews(thread.reviews).includes(entry)) {
      throw new Error(STANDING_VERDICT_MESSAGE);
    }
    const plan = planCommentRemoval(thread.reviews, id, isVerdict);
    return {
      activityLog: thread.activityLog,
      reviews: thread.reviews
        .filter((r) => !plan.remove.includes(r.id))
        .map((r): Review => {
          if (r.id !== id) return r;
          // Its text goes; who decided what stays, so it folds as before.
          if (isVerdict(r)) {
            return {
              id: r.id,
              userId: r.userId,
              decision: r.decision,
              dateCreated: r.dateCreated,
              ...(r.stale ? { stale: true } : {}),
              ...(r.resolved ? { resolved: true } : {}),
              ...(r.anchor ? { anchor: r.anchor } : {}),
              deleted: true,
            };
          }
          if (!plan.placeholder) return r;
          return {
            id: r.id,
            userId: "",
            decision: "comment",
            dateCreated: r.dateCreated,
            ...(r.anchor ? { anchor: r.anchor } : {}),
            deleted: true,
          };
        }),
    };
  }

  const retracted = retractedVerdictEntry(thread.activityLog, id);
  if (!retracted) throw new Error("Comment not found");
  if (retracted.entry.userId !== userId) {
    throw new Error("You can only delete your own comment");
  }
  const plan = planCommentRemoval(
    [...thread.reviews, { id, deleted: true }],
    id,
  );
  return {
    reviews: thread.reviews.filter((r) => !plan.remove.includes(r.id)),
    activityLog: thread.activityLog.map((a) =>
      a === retracted.entry
        ? {
            ...a,
            description: deletedCommentPayload(retracted.payload),
          }
        : a,
    ),
  };
}

const VERDICT_ACTIONS = new Set(["Approved", "Requested Changes"]);

export const isVerdictLogEntry = (entry: { action: string }) =>
  VERDICT_ACTIONS.has(entry.action);

// A verdict entry's card was deleted; the entry stays as the review's history.
export const isCommentDeletedLogEntry = (entry: { value: string }) =>
  logPayload(entry.value).commentDeleted === true;

// Whether a Feature Flag verdict entry is the one its reviewer's verdict rests
// on. `active` is the revision's verdicts as stored (or replayed from the log
// for revisions predating that), which a retraction updates before its log
// entry lands. A verdict that still counts rests on its reviewer's latest one.
export function featureVerdictStands(
  entry: Pick<FeatureRevisionLogInterface, "id" | "user" | "action">,
  thread: Pick<
    FeatureRevisionLogInterface,
    "id" | "user" | "action" | "dateCreated"
  >[],
  active: readonly { userId: string; status: string }[],
): boolean {
  const key = eventUserIdentity(entry.user ?? null);
  if (!key || !isVerdictLogEntry(entry)) return false;
  const counts = active.some(
    (r) =>
      r.userId === key &&
      (r.status === "approved" || r.status === "changes-requested"),
  );
  if (!counts) return false;
  const latest = thread
    .filter(
      (e) => isVerdictLogEntry(e) && eventUserIdentity(e.user ?? null) === key,
    )
    .sort((a, b) => a.dateCreated.getTime() - b.dateCreated.getTime())
    .at(-1);
  return latest?.id === entry.id;
}
