import { encodeAnchor, isAnchorAllowedFor } from "shared/enterprise";
import type { ReviewAnchor } from "shared/validators";

// The query string a review deep link carries for an anchor.
export function anchorParam(anchor: ReviewAnchor | null | undefined): string {
  return anchor ? `?anchor=${encodeURIComponent(encodeAnchor(anchor))}` : "";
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
