import {
  encodeAnchor,
  isAnchorAllowedFor,
  reactionError,
} from "shared/enterprise";
import type { ReviewAnchor } from "shared/validators";
import type { RevisionEvent } from "back-end/src/notifications/types";

export function reviewTabPath(
  entityPath: string,
  version: number | undefined,
  anchor: ReviewAnchor | null | undefined,
): string {
  const query = [
    version !== undefined ? `v=${version}` : null,
    anchor ? `anchor=${encodeURIComponent(encodeAnchor(anchor))}` : null,
  ].filter((part): part is string => part !== null);
  return `${entityPath}${query.length ? `?${query.join("&")}` : ""}#review`;
}

const SAYS_SOMETHING = new Set<RevisionEvent["verb"]>([
  "commented",
  "commentEdited",
  "approved",
  "changesRequested",
]);

// Where a notification's link lands: the event's own anchor (a rule, or the
// comment a reply answers), else the comment the event itself carries. A
// verdict with no note names its log entry, but the page shows no comment there.
export function rowAnchor(
  event: Pick<
    RevisionEvent,
    "verb" | "anchor" | "commentId" | "reviewComment"
  > | null,
): ReviewAnchor | null {
  if (!event) return null;
  if (event.anchor) return event.anchor;
  return event.commentId &&
    event.reviewComment &&
    SAYS_SOMETHING.has(event.verb)
    ? { type: "comment", id: event.commentId }
    : null;
}

export function assertAnchorFor(
  anchor: ReviewAnchor | null | undefined,
  targetType: string,
): void {
  if (anchor && !isAnchorAllowedFor(anchor, targetType)) {
    throw new Error(
      `A ${anchor.type} anchor does not apply to a ${targetType}`,
    );
  }
}

export function assertReaction(
  anchor: ReviewAnchor | null | undefined,
  isComment: boolean,
  text: string,
): void {
  const problem = reactionError(anchor, isComment, text);
  if (problem) throw new Error(problem);
}
