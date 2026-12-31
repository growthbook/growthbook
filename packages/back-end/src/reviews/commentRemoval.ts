import omit from "lodash/omit";
import { isReaction, standingReviews, type Revision } from "shared/enterprise";
import { eventUserIdentity, type ReviewAnchor } from "shared/validators";
import type { FeatureRevisionLogInterface } from "back-end/src/validators/feature-revision-log";
import { logPayload } from "back-end/src/models/featureRevisionLogValue";
import { standingVerdictEntries } from "back-end/src/reviews/verdictLog";

export const STANDING_VERDICT_MESSAGE =
  "This verdict still counts. Retract it before deleting it.";

type CommentEntry = {
  id: string;
  anchor?: ReviewAnchor | null;
  deleted?: boolean;
};

const parentOf = (entry: CommentEntry) =>
  entry.anchor?.type === "comment" ? entry.anchor.id : null;

// Replies keep their thread through a placeholder; a verdict is history, so never removed.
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

export function deletedCommentPayload(
  payload: Record<string, unknown>,
): string {
  return JSON.stringify({ ...omit(payload, "comment"), commentDeleted: true });
}

type Review = Revision["reviews"][number];
type ActivityEntry = Revision["activityLog"][number];
type RevisionThread = Pick<Revision, "reviews" | "activityLog">;

const isVerdict = (r: Pick<Review, "decision">) => r.decision !== "comment";

// Older retractions didn't record the verdict's id.
const legacyRetractedVerdictId = (activityId: string) =>
  `${activityId}-verdict`;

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

// Marked deleted, not removed: it still folds into the standing verdicts.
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

export const isCommentDeletedLogEntry = (entry: { value: string }) =>
  logPayload(entry.value).commentDeleted === true;

// `active` is needed because a retraction or an edit's reset isn't always logged.
export function featureVerdictStands(
  entry: Pick<FeatureRevisionLogInterface, "id" | "user">,
  thread: Pick<
    FeatureRevisionLogInterface,
    "id" | "user" | "action" | "dateCreated" | "value"
  >[],
  active: readonly { userId: string; status: string }[],
): boolean {
  const key = eventUserIdentity(entry.user ?? null);
  const counts = active.some(
    (r) =>
      r.userId === key &&
      (r.status === "approved" || r.status === "changes-requested"),
  );
  if (!key || !counts) return false;
  return (
    standingVerdictEntries(thread, (e) => e.dateCreated).get(key)?.id ===
    entry.id
  );
}
