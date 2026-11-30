import { REVIEW_CYCLE_STATUSES } from "shared/enterprise";
import { ACTIVE_DRAFT_STATUSES } from "shared/validators";

// Lanes and read access are decided in memory (reviews/inbox.ts), over every
// match: a cap here would hide whatever falls past it.
export function reviewInboxFilter({
  keys,
  userId,
  authorField,
}: {
  // Reviewer keys ("user:<id>", "team:<id>").
  keys: string[];
  userId: string;
  // Where the engine stores the author.
  authorField: "createdBy.id" | "authorId";
}) {
  const inReview = { $in: [...REVIEW_CYCLE_STATUSES] };
  return {
    $or: [
      { status: inReview, reviewerKeys: { $in: keys } },
      // Asked of nobody, so open to every reviewer: `reviewerKeys` is absent
      // on requests from before asks existed, and empty when none is live.
      { status: inReview, "reviewerKeys.0": { $exists: false } },
      { status: { $in: [...ACTIVE_DRAFT_STATUSES] }, [authorField]: userId },
    ],
  };
}
