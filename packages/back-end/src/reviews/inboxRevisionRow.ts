import {
  entityProjects,
  type Revision,
  type RevisionTargetType,
} from "shared/enterprise";
import type { RequestedReviewer } from "shared/validators";
import { migrateRevision } from "back-end/src/revisions/migrateRevision";

// What the review inbox reads of every generic revision: the fields that decide
// lane, visibility and order, and the ones migrateRevision reads.
export const REVISION_INBOX_PROJECTION = {
  id: 1,
  version: 1,
  title: 1,
  status: 1,
  authorId: 1,
  requestedReviewers: 1,
  reviewRequestedAt: 1,
  lastActivityAt: 1,
  dateUpdated: 1,
  "target.type": 1,
  "target.id": 1,
  // entityProjects; an SDK Connection's scope is one level down.
  "target.snapshot.project": 1,
  "target.snapshot.projects": 1,
  "target.snapshot.sdkConnection.project": 1,
  "target.snapshot.sdkConnection.projects": 1,
  "reviews.userId": 1,
  "reviews.decision": 1,
  "reviews.stale": 1,
  "reviews.dateCreated": 1,
  "activityLog.action": 1,
  "activityLog.dateCreated": 1,
} as const;

export type ReviewInboxRevisionRow = Pick<
  Revision,
  "id" | "version" | "title" | "status" | "authorId" | "dateUpdated"
> & {
  target: { type: RevisionTargetType; id: string; projects: string[] };
  requestedReviewers: RequestedReviewer[];
  reviews: Pick<
    Revision["reviews"][number],
    "userId" | "decision" | "stale" | "dateCreated"
  >[];
  reviewRequestedAt: Date | null;
  lastActivityAt: Date | null;
};

// A revision as REVISION_INBOX_PROJECTION reads it, migrated like any read.
export function toReviewInboxRevisionRow(
  projected: unknown,
): ReviewInboxRevisionRow {
  const doc = migrateRevision(projected);
  return {
    id: doc.id,
    ...(doc.version !== undefined ? { version: doc.version } : {}),
    ...(doc.title ? { title: doc.title } : {}),
    status: doc.status,
    authorId: doc.authorId,
    dateUpdated: doc.dateUpdated,
    target: {
      type: doc.target.type,
      id: doc.target.id,
      projects: entityProjects(doc.target.snapshot),
    },
    requestedReviewers: doc.requestedReviewers ?? [],
    reviews: doc.reviews ?? [],
    reviewRequestedAt: doc.reviewRequestedAt ?? null,
    lastActivityAt: doc.lastActivityAt ?? null,
  };
}
