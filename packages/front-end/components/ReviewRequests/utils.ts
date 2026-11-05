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

const time = (date: string | null | undefined) =>
  date ? new Date(date).getTime() : 0;

// One row of the Reviews section, in the side panel's reviewer order of
// truth: `view.reviewers`.
export type ReviewRow = {
  key: string;
  name: string;
  team: boolean;
  state: ReviewerState;
  date: string | null;
  // The comment left with the reviewer's current verdict, if any.
  commentId: string | null;
};

const ROW_ORDER: Record<ReviewerState, number> = {
  changes: 0,
  approved: 1,
  awaiting: 2,
  stale: 3,
  "not-reviewed": 4,
};

const VERDICT_DECISION = {
  approved: "approve",
  changes: "request-changes",
} as const;

// Changes requested, then approved, then awaiting; newest first within each.
export function reviewRows(
  view: Pick<ReviewRequestView, "reviewers" | "verdicts" | "comments">,
): ReviewRow[] {
  return view.reviewers
    .map((r): ReviewRow => {
      const userId = r.type === "user" ? r.userId : null;
      const verdict =
        r.kind === "user" && userId
          ? view.verdicts
              .filter((v) => v.userId === userId)
              .sort(
                (a, b) =>
                  Number(a.stale) - Number(b.stale) ||
                  time(b.dateCreated) - time(a.dateCreated),
              )
              .at(0)
          : undefined;
      const date = verdict?.dateCreated ?? null;
      let commentId: string | null = null;
      if (userId && (r.state === "approved" || r.state === "changes")) {
        // The verdict's own comment: their latest verdict, said with it.
        const latest = view.comments
          .filter((c) => c.author?.id === userId && c.decision !== "comment")
          .sort((a, b) => time(b.dateCreated) - time(a.dateCreated))
          .at(0);
        const sameRound =
          !latest || !date || time(latest.dateCreated) >= time(date) - 60_000;
        if (
          latest &&
          sameRound &&
          latest.decision === VERDICT_DECISION[r.state] &&
          latest.text.trim()
        ) {
          commentId = latest.id;
        }
      }
      return {
        key: `${r.kind}:${r.type === "team" ? `team:${r.teamId}` : `user:${r.userId}`}`,
        name: r.name,
        team: r.type === "team",
        state: r.state,
        date,
        commentId,
      };
    })
    .sort(
      (a, b) =>
        ROW_ORDER[a.state] - ROW_ORDER[b.state] || time(b.date) - time(a.date),
    );
}

export type ReviewCounts = {
  asked: number;
  approved: number;
  changes: number;
};

export function reviewCounts(rows: ReviewRow[]): ReviewCounts {
  const live = rows.filter(
    (r) =>
      r.state === "approved" || r.state === "changes" || r.state === "awaiting",
  );
  return {
    asked: live.length,
    approved: live.filter((r) => r.state === "approved").length,
    changes: live.filter((r) => r.state === "changes").length,
  };
}

export type CommentFilter = "all" | "reviews" | "comments";

export type ThreadItem =
  | {
      kind: "comment";
      date: string;
      comment: ReviewComment;
      replies: ReviewComment[];
    }
  | { kind: "request"; date: string; event: ReviewRequestEvent };

// A verdict without a comment isn't a comment on the generic engine; it
// still belongs in the timeline as a single line.
function verdictLines(
  view: Pick<ReviewRequestView, "verdicts" | "comments">,
): ReviewComment[] {
  return view.verdicts.flatMap((v): ReviewComment[] => {
    const decision =
      v.decision === "approved" ? "approve" : ("request-changes" as const);
    const said = view.comments.some(
      (c) =>
        c.author?.id === v.userId &&
        c.decision === decision &&
        Math.abs(time(c.dateCreated) - time(v.dateCreated)) < 60_000,
    );
    if (said || !v.dateCreated) return [];
    return [
      {
        id: `verdict:${v.userId}:${v.dateCreated}`,
        author: { id: v.userId, name: v.name },
        text: "",
        dateCreated: v.dateCreated,
        anchor: null,
        decision,
        anchorMissing: false,
      },
    ];
  });
}

// The Comments tab: verdicts carry their comment, replies nest under the
// comment they answer, newest first. `matches` narrows the top level to an
// anchor (e.g. one rule's comments), keeping their replies.
export function commentThreads({
  view,
  requests,
  filter,
  matches,
}: {
  view: Pick<ReviewRequestView, "verdicts" | "comments">;
  requests: ReviewRequestEvent[];
  filter: CommentFilter;
  matches?: (c: ReviewComment) => boolean;
}): ThreadItem[] {
  const all = [...view.comments, ...verdictLines(view)];
  const byId = new Map(all.map((c) => [c.id, c]));
  // Replies to replies thread under the first comment.
  const rootOf = (c: ReviewComment): ReviewComment => {
    const seen = new Set<string>();
    let at = c;
    while (at.anchor?.type === "comment" && !seen.has(at.id)) {
      seen.add(at.id);
      const parent = byId.get(at.anchor.id);
      if (!parent) break;
      at = parent;
    }
    return at;
  };
  const replies = new Map<string, ReviewComment[]>();
  const roots: ReviewComment[] = [];
  all.forEach((c) => {
    const root = rootOf(c);
    if (root.id === c.id) roots.push(c);
    else replies.set(root.id, [...(replies.get(root.id) ?? []), c]);
  });
  const keep = (c: ReviewComment) =>
    (!matches || matches(c)) &&
    (filter === "all" ||
      (filter === "reviews"
        ? c.decision !== "comment"
        : c.decision === "comment"));
  const items: ThreadItem[] = [
    ...roots.filter(keep).map((c) => ({
      kind: "comment" as const,
      date: c.dateCreated,
      comment: c,
      replies: (replies.get(c.id) ?? []).sort(
        (a, b) => time(a.dateCreated) - time(b.dateCreated),
      ),
    })),
    ...(filter === "all" && !matches
      ? requests.map((e) => ({
          kind: "request" as const,
          date: e.date,
          event: e,
        }))
      : []),
  ];
  return items.sort((a, b) => time(b.date) - time(a.date));
}

// Where a deep link lands: the thread item that shows the comment.
export function threadHas(item: ThreadItem, commentId: string): boolean {
  return (
    item.kind === "comment" &&
    (item.comment.id === commentId ||
      item.replies.some((r) => r.id === commentId))
  );
}
