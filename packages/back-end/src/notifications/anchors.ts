import { encodeAnchor, isAnchorAllowedFor } from "shared/enterprise";
import type { ReviewAnchor } from "shared/validators";
import type { RevisionEvent } from "back-end/src/notifications/types";

// A review's link: its entity page's Review & Publish tab, on the revision,
// with the anchor it lands on.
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
// comment a reply answers), else the comment the event itself carries.
export function rowAnchor(
  event: Pick<RevisionEvent, "verb" | "anchor" | "commentId"> | null,
): ReviewAnchor | null {
  if (!event) return null;
  if (event.anchor) return event.anchor;
  return event.commentId && SAYS_SOMETHING.has(event.verb)
    ? { type: "comment", id: event.commentId }
    : null;
}

// Write-time guard for comment anchors on either engine.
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
