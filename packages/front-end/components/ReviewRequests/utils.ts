import { reviewerRef, type ReviewerState } from "shared/enterprise";
import { formatShortAgo } from "shared/dates";
import {
  eventUserIdentity,
  type EventUser,
  type ReviewerRef,
} from "shared/validators";
import type { RevisionLog } from "shared/types/feature-revision";
import type { RadixColor } from "@/ui/HelperText";
import type { ReviewTodoSummary } from "@/components/Reviews/ApprovalStatusBand";
import type {
  ReviewComment,
  ReviewEngine,
  ReviewRequestView,
  ReviewViewReviewer,
} from "@/components/Notifications/types";

// The two sides Changes compares, as its column heads name them. A closed
// request shows what it changed from its base; an open one, from what is live.
export type ReviewVersions = {
  before: string;
  after: string;
  beforeLabel: string;
  afterLabel: string;
};

export function reviewVersions(
  view: Pick<ReviewRequestView, "status" | "versions" | "liveNow">,
): ReviewVersions {
  const published = view.status === "published" || view.status === "merged";
  const discarded = view.status === "discarded";
  const before =
    published || discarded
      ? view.versions.base
      : (view.liveNow.version ?? view.versions.live ?? view.versions.base);
  return {
    before: before !== null ? `v${before}` : "live",
    after: view.versions.draft !== null ? `v${view.versions.draft}` : "draft",
    beforeLabel: published || discarded ? "Before" : "Live now",
    afterLabel: published
      ? "Published"
      : discarded
        ? "Proposed"
        : "After publishing",
  };
}

// One side of a keyed change (a Config's fields), each key marked by what the
// change does to it: added or changed on the after side, removed on the side
// before it.
export type KeyedRow = {
  key: string;
  value: unknown;
  status: "new" | "changed" | "removed" | null;
  // An empty row, where the other side has this key and this one does not.
  absent?: boolean;
  // The other side's value for this key, when it has one: a row is drawn as
  // tall as the taller of the two, so later rows stay level.
  other?: { value: unknown };
};

export function keyedDiff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: KeyedRow[]; after: KeyedRow[] } {
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  // Live order, then new keys: a key a side lacks keeps an empty row there,
  // so a removed key and a new one never share a line.
  const keys = [
    ...Object.keys(before),
    ...Object.keys(after).filter((key) => !(key in before)),
  ];
  const gap = (key: string, value: unknown): KeyedRow => ({
    key,
    value: undefined,
    status: null,
    absent: true,
    other: { value },
  });
  return {
    before: keys.map((key) =>
      key in before
        ? {
            key,
            value: before[key],
            status: key in after ? null : "removed",
            ...(key in after && { other: { value: after[key] } }),
          }
        : gap(key, after[key]),
    ),
    after: keys.map((key) =>
      key in after
        ? {
            key,
            value: after[key],
            status: !(key in before)
              ? "new"
              : same(before[key], after[key])
                ? null
                : "changed",
            ...(key in before && { other: { value: before[key] } }),
          }
        : gap(key, before[key]),
    ),
  };
}

// The path a comment on one of a field's keys anchors to (JSON Pointer).
export function keyPath(field: string, key: string): string {
  return `/${field}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

export function splitFeatureRef(ref: string): {
  featureId: string;
  version: number;
} {
  const i = ref.lastIndexOf(":");
  return { featureId: ref.slice(0, i), version: Number(ref.slice(i + 1)) };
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

// A review lives in its entity page's Review & Publish tab, on its revision.
// Same shape as the server's notification links.
export function reviewHref(
  parent: { type: string; key: string } | null,
  version: number | null,
  params: { anchor?: string | null; comment?: string | null } = {},
): string | null {
  const route = entityRoute(parent);
  if (!route) return null;
  const query = [
    version !== null ? `v=${version}` : null,
    params.anchor ? `anchor=${encodeURIComponent(params.anchor)}` : null,
    params.comment ? `comment=${encodeURIComponent(params.comment)}` : null,
  ].filter((part): part is string => part !== null);
  return `${route}${query.length ? `?${query.join("&")}` : ""}#review`;
}

// "Roll back" from the live revision to the one published before it, or
// "Revert to this revision" from an earlier published one.
export type RevertChoice<R> = {
  label: "Roll back" | "Revert to this revision";
  target: R;
};

export function revertChoice<R>({
  isLive,
  isPublished,
  self,
  previousPublished,
}: {
  isLive: boolean;
  isPublished: boolean;
  self: R;
  previousPublished: R | null;
}): RevertChoice<R> | null {
  if (isLive) {
    return previousPublished
      ? { label: "Roll back", target: previousPublished }
      : null;
  }
  return isPublished
    ? { label: "Revert to this revision", target: self }
    : null;
}

// The Feature Flag revision published before the live one: what a roll back
// restores.
export function previousPublishedFeatureVersion(
  revisionList: {
    version: number;
    status: string;
    datePublished?: Date | string | null;
  }[],
  liveVersion: number,
): number | null {
  const time = (d: Date | string | null | undefined) =>
    d ? new Date(d).getTime() : 0;
  const live = revisionList.find((r) => r.version === liveVersion);
  const livePublishedAt = live?.datePublished
    ? time(live.datePublished)
    : Infinity;
  return (
    revisionList
      .filter(
        (r) =>
          r.status === "published" &&
          r.version !== liveVersion &&
          !!r.datePublished &&
          time(r.datePublished) < livePublishedAt,
      )
      .sort((a, b) => time(b.datePublished) - time(a.datePublished))[0]
      ?.version ?? null
  );
}

// The generic revision that is live: the most recently merged one.
export function mergedNewestFirst<
  R extends { status: string; dateUpdated: Date | string },
>(revisions: R[]): R[] {
  return revisions
    .filter((r) => r.status === "merged")
    .sort(
      (a, b) =>
        new Date(b.dateUpdated).getTime() - new Date(a.dateUpdated).getTime(),
    );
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
  { label: string; color: RadixColor; hint?: string }
> = {
  awaiting: { label: "Awaiting review", color: "amber" },
  approved: { label: "Approved", color: "green" },
  changes: { label: "Changes requested", color: "red" },
  stale: {
    label: "Stale",
    color: "gray",
    hint: "Reviewed an earlier version of this draft",
  },
  "not-reviewed": { label: "Not reviewed", color: "gray" },
};

export function firstName(name: string | undefined): string {
  return (name ?? "").split(" ")[0] || "Someone";
}

// "defaultValue" -> "Default value".
export function humanizeField(field: string): string {
  const spaced = field.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const ENV_TOGGLE = "environmentsEnabled.";

// The field a comment on an environment switched on or off is anchored to.
export function envToggleField(env: string): string {
  return `${ENV_TOGGLE}${env}`;
}

// What a comment anchored to a field or a path is about, in words: the field,
// or the path's last step ("/values" -> "Values").
export function anchorFieldLabel(
  anchor: { type: "field"; field: string } | { type: "path"; path: string },
): string {
  if (anchor.type === "field") {
    return anchor.field.startsWith(ENV_TOGGLE)
      ? `${anchor.field.slice(ENV_TOGGLE.length)} environment`
      : humanizeField(anchor.field);
  }
  const last = anchor.path.split("/").filter(Boolean).pop();
  return last ? humanizeField(last) : "Changes";
}

// Who a re-review asks: only someone who has reviewed. A verdict given under
// a team ask asks the team again; one on an earlier version of the draft
// (stale) asks that person by name.
export function reRequestRef(r: ReviewViewReviewer): ReviewerRef | null {
  if (r.kind !== "user") return null;
  if (r.state === "stale") return reviewerRef(r);
  if (r.state !== "approved" && r.state !== "changes") return null;
  return r.viaTeamId ? { type: "team", teamId: r.viaTeamId } : reviewerRef(r);
}

// Changes whenever the request's review state does (status, round, verdicts,
// what is live) and not on a comment, so a part of the page that keeps its
// own copy of the draft knows when to refetch it.
export function reviewStamp(
  view: Pick<
    ReviewRequestView,
    "status" | "reviewCycle" | "versions" | "verdicts" | "description"
  >,
): string {
  return [
    view.status,
    view.reviewCycle,
    view.versions.live,
    view.description,
    ...view.verdicts.map((v) => `${v.userId}:${v.decision}:${v.stale}`),
  ].join("|");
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

const time = (date: string | null | undefined) =>
  date ? new Date(date).getTime() : 0;

// A one-line entry in the Comments tab: someone did something to the request.
export type ReviewEvent = {
  id: string;
  userId: string | null;
  name: string;
  // What they did, after their name: "published this revision".
  verb: string;
  comment: string;
  date: string;
};

// Worded as the revision timeline words them. Draft content edits stay in
// each page's audit history.
const HISTORY_VERB: Record<string, string> = {
  "Review Requested": "requested review",
  publish: "published this revision",
  "re-publish": "re-published this revision",
  discard: "discarded this revision",
  reopen: "reopened this revision as a draft",
  "Recall Review": "recalled their review request",
  "schedule publish": "scheduled this revision to publish",
  "update scheduled publish": "updated the publish schedule",
  "cancel scheduled publish": "canceled the publish schedule",
  "Undo Review": "withdrew their review",
};

const VERDICT_DECISION: Record<string, ReviewComment["decision"]> = {
  Approved: "approve",
  "Requested Changes": "request-changes",
};

function logComment(value: string): string {
  try {
    const parsed: unknown = JSON.parse(value || "{}");
    if (
      parsed &&
      typeof parsed === "object" &&
      "comment" in parsed &&
      typeof parsed.comment === "string"
    ) {
      return parsed.comment;
    }
  } catch {
    return "";
  }
  return "";
}

export type ReviewHistory = {
  events: ReviewEvent[];
  // Verdicts their reviewer withdrew. The generic engine drops them from the
  // request's comments, so they come back from the log.
  withdrawn: ReviewComment[];
};

export const NO_HISTORY: ReviewHistory = { events: [], withdrawn: [] };

// The request's lifecycle from its revision log (the Feature Flag log, or a
// generic revision's activity in the same shape).
export function reviewHistory(
  logs: RevisionLog[],
  nameOf: (user: EventUser) => string,
): ReviewHistory {
  const sorted = logs
    .map((l, i) => ({ ...l, id: l.id ?? `log-${i}` }))
    .sort((a, b) => time(String(a.timestamp)) - time(String(b.timestamp)));
  const events = sorted.flatMap((l): ReviewEvent[] => {
    const verb = HISTORY_VERB[l.action];
    if (!verb) return [];
    return [
      {
        id: l.id,
        userId: eventUserIdentity(l.user ?? null),
        name: nameOf(l.user ?? null),
        verb,
        comment: l.action === "Review Requested" ? logComment(l.value) : "",
        date: String(l.timestamp),
      },
    ];
  });
  // A verdict is withdrawn by its reviewer's next Undo Review, unless a new
  // request or recall, or their own next verdict, comes first.
  const withdrawn = sorted.flatMap((l, i): ReviewComment[] => {
    const decision = VERDICT_DECISION[l.action];
    const uid = eventUserIdentity(l.user ?? null);
    if (!decision || !uid) return [];
    for (const next of sorted.slice(i + 1)) {
      if (next.action === "Review Requested" || next.action === "Recall Review")
        return [];
      if (eventUserIdentity(next.user ?? null) !== uid) continue;
      if (VERDICT_DECISION[next.action]) return [];
      if (next.action === "Undo Review") {
        return [
          {
            id: l.id,
            author: { id: uid, name: nameOf(l.user ?? null) },
            text: "",
            dateCreated: String(l.timestamp),
            anchor: null,
            decision,
            anchorMissing: false,
          },
        ];
      }
    }
    return [];
  });
  return { events, withdrawn };
}

export type ThreadItem =
  | {
      kind: "comment";
      date: string;
      comment: ReviewComment;
      replies: ReviewComment[];
      withdrawn: boolean;
    }
  | { kind: "event"; date: string; event: ReviewEvent };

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
// comment they answer, lifecycle lines sit between them, newest first. `matches` narrows the top level to an
// anchor (e.g. one rule's comments), keeping their replies.
export function commentThreads({
  view,
  history,
  matches,
}: {
  view: Pick<ReviewRequestView, "verdicts" | "comments">;
  history: ReviewHistory;
  matches?: (c: ReviewComment) => boolean;
}): ThreadItem[] {
  const withdrawn = new Set(history.withdrawn.map((c) => c.id));
  const shown = new Set(view.comments.map((c) => c.id));
  const all = [
    ...view.comments,
    ...verdictLines(view),
    ...history.withdrawn.filter((c) => !shown.has(c.id)),
  ];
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
  const items: ThreadItem[] = [
    ...roots
      .filter((c) => !matches || matches(c))
      .map((c) => ({
        kind: "comment" as const,
        date: c.dateCreated,
        comment: c,
        replies: (replies.get(c.id) ?? []).sort(
          (a, b) => time(a.dateCreated) - time(b.dateCreated),
        ),
        withdrawn: withdrawn.has(c.id),
      })),
    ...(!matches
      ? history.events.map((e) => ({
          kind: "event" as const,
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
