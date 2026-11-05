import { reviewerRef, type ReviewerState } from "shared/enterprise";
import { formatShortAgo } from "shared/dates";
import type { ReviewerRef } from "shared/validators";
import type { RadixColor } from "@/ui/HelperText";
import type { ReviewTodoSummary } from "@/components/Reviews/ApprovalStatusBand";
import type {
  ReviewComment,
  ReviewEngine,
  ReviewRequestView,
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
      return "amber";
    case "approved":
      return "green";
    case "changes-requested":
      return "red";
    default:
      return "gray";
  }
}

export const REVIEWER_STATE: Record<
  ReviewerState,
  { label: string; color: RadixColor }
> = {
  awaiting: { label: "Awaiting review", color: "amber" },
  approved: { label: "Approved", color: "green" },
  changes: { label: "Changes requested", color: "red" },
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

// "Bob", "Bob and Carol", "Bob, Carol and Dave".
export function joinNames(list: string[]): string {
  if (list.length <= 1) return list[0] ?? "";
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

// The Publish section's review row: who the review waits on, who asked for
// changes, or who approved.
export function reviewTodoSummary(
  view: Pick<ReviewRequestView, "status" | "reviewers" | "verdicts">,
): ReviewTodoSummary {
  const live = view.verdicts.filter((v) => !v.stale);
  if (view.status === "changes-requested") {
    const who = live
      .filter((v) => v.decision === "changes-requested")
      .map((v) => v.name);
    return {
      tone: "changes",
      detail: who.length ? `${joinNames(who)} requested changes` : null,
    };
  }
  if (view.status === "approved") {
    const latest = live
      .filter((v) => v.decision === "approved")
      .sort((a, b) => (b.dateCreated ?? "").localeCompare(a.dateCreated ?? ""))
      .at(0);
    return {
      tone: "approved",
      detail: latest
        ? [
            `${latest.name} approved`,
            latest.dateCreated
              ? formatShortAgo(new Date(latest.dateCreated))
              : null,
          ]
            .filter(Boolean)
            .join(" ")
        : null,
    };
  }
  if (view.status === "pending-review") {
    const asked = view.reviewers.filter(
      (r) =>
        r.state === "awaiting" ||
        r.state === "approved" ||
        r.state === "changes",
    );
    const waiting = asked
      .filter((r) => r.state === "awaiting")
      .map((r) => r.name);
    const approved = asked.filter((r) => r.state === "approved").length;
    const count = asked.length
      ? `${approved} of ${asked.length} approved`
      : null;
    return {
      tone: "waiting",
      detail:
        [waiting.length ? `Waiting on ${joinNames(waiting)}` : null, count]
          .filter(Boolean)
          .join(" · ") || null,
    };
  }
  return { tone: "draft", detail: null };
}

export type ReviewRequestEvent = {
  id: string;
  userId: string | null;
  name: string;
  comment: string;
  date: string;
};

export type ReviewActivity =
  | { kind: "request"; event: ReviewRequestEvent }
  | { kind: "verdict"; comment: ReviewComment };

const time = (date: string) => new Date(date).getTime();

// What the top of the page leads with: a review requested of you, else the
// verdict that set the status, else the latest request or verdict.
export function leadingActivity(
  view: Pick<ReviewRequestView, "status" | "reviewers" | "comments">,
  requests: ReviewRequestEvent[],
  userId: string | undefined,
): ReviewActivity | null {
  const latestRequest = [...requests]
    .sort((a, b) => time(b.date) - time(a.date))
    .at(0);
  const verdicts = view.comments
    .filter((c) => c.decision !== "comment")
    .sort((a, b) => time(b.dateCreated) - time(a.dateCreated));
  const askedOfMe = view.reviewers.some(
    (r) => r.type === "user" && r.userId === userId && r.state === "awaiting",
  );
  if (latestRequest && askedOfMe) {
    return { kind: "request", event: latestRequest };
  }
  const settling =
    view.status === "changes-requested"
      ? "request-changes"
      : view.status === "approved"
        ? "approve"
        : null;
  const settled = settling
    ? verdicts.find((c) => c.decision === settling)
    : undefined;
  if (settled) return { kind: "verdict", comment: settled };
  const latestVerdict = verdicts.at(0);
  if (
    latestVerdict &&
    (!latestRequest ||
      time(latestVerdict.dateCreated) > time(latestRequest.date))
  ) {
    return { kind: "verdict", comment: latestVerdict };
  }
  return latestRequest ? { kind: "request", event: latestRequest } : null;
}
