import { reviewerRef, type ReviewerState } from "shared/enterprise";
import type { ReviewerRef } from "shared/validators";
import type { RadixColor } from "@/ui/HelperText";
import type {
  ReviewEngine,
  ReviewViewReviewer,
} from "@/components/Notifications/types";

export function splitFeatureRef(ref: string): {
  featureId: string;
  version: number;
} {
  const i = ref.lastIndexOf(":");
  return { featureId: ref.slice(0, i), version: Number(ref.slice(i + 1)) };
}

export function reviewPath(engine: ReviewEngine, ref: string): string {
  if (engine === "feature") {
    const { featureId, version } = splitFeatureRef(ref);
    return `/reviews/feature/${encodeURIComponent(featureId)}/${version}`;
  }
  return `/reviews/generic/${encodeURIComponent(ref)}`;
}

export function reviewApiPath(engine: ReviewEngine, ref: string): string {
  return `/reviews/${engine}/${encodeURIComponent(ref)}`;
}

const ENTITY: Record<string, { noun: string; route: string }> = {
  feature: { noun: "Feature Flag", route: "/features/" },
  "saved-group": { noun: "Saved Group", route: "/saved-groups/" },
  constant: { noun: "Constant", route: "/constants/" },
  config: { noun: "Config", route: "/configs/" },
};

export function entityNoun(type: string | undefined): string {
  return (type && ENTITY[type]?.noun) || "Revision";
}

export function entityRoute(
  parent: { type: string; key: string } | null,
): string | null {
  if (!parent || !ENTITY[parent.type]) return null;
  return `${ENTITY[parent.type].route}${encodeURIComponent(parent.key)}`;
}

export function statusLabel(status: string): string {
  switch (status) {
    case "draft":
      return "Draft";
    case "pending-review":
      return "Pending review";
    case "approved":
      return "Approved";
    case "changes-requested":
      return "Changes requested";
    case "published":
    case "merged":
      return "Published";
    case "discarded":
    case "closed":
      return "Discarded";
    default:
      return status;
  }
}

export function statusColor(status: string): RadixColor {
  switch (status) {
    case "pending-review":
      return "orange";
    case "approved":
      return "green";
    case "changes-requested":
      return "red";
    case "draft":
      return "amber";
    default:
      return "gray";
  }
}

export const REVIEWER_STATE: Record<
  ReviewerState,
  { label: string; color: RadixColor }
> = {
  awaiting: { label: "Awaiting review", color: "orange" },
  approved: { label: "Approved", color: "green" },
  changes: { label: "Requested changes", color: "red" },
  stale: { label: "Stale", color: "gray" },
  "not-reviewed": { label: "Not reviewed", color: "gray" },
};

export function firstName(name: string | undefined): string {
  return (name ?? "").split(" ")[0] || "Someone";
}

// Who a re-review asks: only someone with a verdict this round. A verdict
// given under a team ask asks the team again.
export function reRequestRef(r: ReviewViewReviewer): ReviewerRef | null {
  if (r.kind !== "user" || (r.state !== "approved" && r.state !== "changes")) {
    return null;
  }
  return r.viaTeamId ? { type: "team", teamId: r.viaTeamId } : reviewerRef(r);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// "now", "5m", "2h", "4d", "3w", "1y": fits a narrow column without wrapping.
export function compactAge(
  date: string | Date,
  now: number = Date.now(),
): string {
  const ms = Math.max(0, now - new Date(date).getTime());
  if (ms < MINUTE) return "now";
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h`;
  if (ms < 7 * DAY) return `${Math.floor(ms / DAY)}d`;
  if (ms < 365 * DAY) return `${Math.floor(ms / (7 * DAY))}w`;
  return `${Math.floor(ms / (365 * DAY))}y`;
}
