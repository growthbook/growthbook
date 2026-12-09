import {
  reviewerRef,
  type ReviewerState,
  type RevisionTargetType,
  isReaction,
} from "shared/enterprise";
import { formatShortAgo } from "shared/dates";
import {
  eventUserIdentity,
  type EventUser,
  type ReviewerRef,
} from "shared/validators";
import type { RevisionLog } from "shared/types/feature-revision";
import type { RadixColor } from "@/ui/HelperText";
import {
  escapePointer,
  pathSegments,
} from "@/components/ReviewRequests/diffAnchors";
import type { ReviewTodoSummary } from "@/components/Reviews/ApprovalStatusBand";
import type {
  ReviewComment,
  ReviewEngine,
  ReviewRequestView,
  ReviewViewReviewer,
} from "@/components/Notifications/types";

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
  return `/${field}/${escapePointer(key)}`;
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

// Every type a review can be about, so a new revision target type fails the
// type-check here instead of leaving its notifications without a link.
const ENTITY: Record<
  RevisionTargetType | "feature",
  { noun: string; route: string }
> = {
  feature: { noun: "Feature Flag", route: "/features/" },
  "saved-group": { noun: "Saved Group", route: "/saved-groups/" },
  constant: { noun: "Constant", route: "/constants/" },
  config: { noun: "Config", route: "/configs/" },
  "sdk-connection": { noun: "SDK Connection", route: "/sdks/" },
};
const ENTITY_BY_TYPE = new Map<string, { noun: string; route: string }>(
  Object.entries(ENTITY),
);

export function entityNoun(type: string | undefined): string {
  return (type && ENTITY_BY_TYPE.get(type)?.noun) || "Revision";
}

export function entityRoute(
  parent: { type: string; key: string } | null,
): string | null {
  const entity = parent ? ENTITY_BY_TYPE.get(parent.type) : undefined;
  if (!parent || !entity) return null;
  return `${entity.route}${encodeURIComponent(parent.key)}`;
}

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

// Same order as getLiveRevision and the landing engine: the saved merge date,
// then the version. dateUpdated moves on any later write, such as a comment.
export function mergedNewestFirst<
  R extends {
    status: string;
    dateUpdated: Date | string;
    resolution?: { dateCreated: Date | string } | null;
    version?: number | null;
  },
>(revisions: R[]): R[] {
  const mergedAt = (r: R) =>
    new Date(r.resolution?.dateCreated ?? r.dateUpdated).getTime();
  return revisions
    .filter((r) => r.status === "merged")
    .sort(
      (a, b) =>
        mergedAt(b) - mergedAt(a) || (b.version ?? -1) - (a.version ?? -1),
    );
}

export function statusLabel(status: string): string {
  switch (status) {
    case "draft":
      return "Draft";
    case "pending-review":
      return "Ready for review";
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
  commented: { label: "Commented", color: "gray" },
};

export function firstName(name: string | undefined): string {
  return (name ?? "").split(" ")[0] || "Someone";
}

export function humanizeField(field: string): string {
  const spaced = field.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const ENV_TOGGLE = "environmentsEnabled.";

export function envToggleField(env: string): string {
  return `${ENV_TOGGLE}${env}`;
}

// Metadata is the General card's, as the changes title it.
export function fieldName(field: string): string {
  return field === "metadata" ? "General" : humanizeField(field);
}

export function anchorFieldLabel(
  anchor: { type: "field"; field: string } | { type: "path"; path: string },
): string {
  if (anchor.type === "field") {
    return anchor.field.startsWith(ENV_TOGGLE)
      ? `${anchor.field.slice(ENV_TOGGLE.length)} environment`
      : fieldName(anchor.field);
  }
  // Its last key, past any list positions.
  const last = pathSegments(anchor.path)
    .filter((k) => k && !/^\d+$/.test(k))
    .pop();
  return last ? fieldName(last) : "Changes";
}

// A verdict given under a team ask asks the team again; one on an earlier
// version of the draft (stale) asks that person by name.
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

export function joinNames(list: string[], conjunction = "and"): string {
  if (list.length <= 1) return list[0] ?? "";
  return `${list.slice(0, -1).join(", ")} ${conjunction} ${list[list.length - 1]}`;
}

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
  // Any one approval clears the review; required teams are listed apart.
  if (view.status === "pending-review") {
    const waiting = view.reviewers
      .filter((r) => r.state === "awaiting")
      .map((r) => r.name);
    return {
      tone: "waiting",
      detail: !waiting.length
        ? null
        : waiting.length === 1
          ? `Approval needed from ${waiting[0]}`
          : `One approval needed from ${joinNames(waiting, "or")}`,
    };
  }
  return { tone: "draft", detail: null };
}

const time = (date: string | null | undefined) =>
  date ? new Date(date).getTime() : 0;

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

function logPayload(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value || "{}");
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return {};
  }
  return {};
}

function logComment(value: string): string {
  const { comment } = logPayload(value);
  return typeof comment === "string" ? comment : "";
}

// A deleted comment's card: no text, author or verdict.
function placeholder(id: string, dateCreated: string): ReviewComment {
  return {
    id,
    author: null,
    text: "",
    dateCreated,
    anchor: null,
    decision: "comment",
    resolved: false,
    anchorMissing: false,
    deleted: true,
  };
}

export type ReviewHistory = {
  events: ReviewEvent[];
  // Verdicts their reviewer withdrew. The generic engine drops them from the
  // request's comments, so they come back from the log. One whose card its
  // reviewer deleted comes back as a placeholder, kept only for its replies.
  withdrawn: ReviewComment[];
};

export const NO_HISTORY: ReviewHistory = { events: [], withdrawn: [] };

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
        if (logPayload(l.value).commentDeleted === true) {
          return [placeholder(l.id, String(l.timestamp))];
        }
        return [
          {
            id: l.id,
            author: { id: uid, name: nameOf(l.user ?? null) },
            text: "",
            dateCreated: String(l.timestamp),
            anchor: null,
            decision,
            resolved: false,
            anchorMissing: false,
            deleted: false,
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
      // Each comment's reactions, by its id, oldest first.
      reactions: Record<string, ReviewComment[]>;
      withdrawn: boolean;
      // No longer counts: a later verdict of its reviewer's took its place,
      // or it went stale.
      superseded: boolean;
      // Given on an earlier version, or before the draft went back for review.
      stale: boolean;
    }
  | { kind: "event"; date: string; event: ReviewEvent };

const VERDICT_LINE = "verdict:";

// A verdict line stands in for a verdict with no comment of its own: there is
// nothing to edit or resolve.
export function isVerdictLine(c: ReviewComment): boolean {
  return c.id.startsWith(VERDICT_LINE);
}

// As on GitHub, a reviewer's latest verdict stands. A later verdict replaces
// an approval; only a later approval replaces a change request, since each
// change request stands until it's resolved.
export function supersededVerdicts(comments: ReviewComment[]): Set<string> {
  const verdicts = comments
    .filter((c) => c.decision !== "comment" && !!c.author?.id)
    .sort((a, b) => time(a.dateCreated) - time(b.dateCreated));
  return new Set(
    verdicts
      .filter((c, i) =>
        verdicts
          .slice(i + 1)
          .some(
            (n) =>
              n.author?.id === c.author?.id &&
              (c.decision === "approve" || n.decision === "approve"),
          ),
      )
      .map((c) => c.id),
  );
}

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
    // A stale verdict no longer counts: it shows only where it was given,
    // and not at all once its reviewer deleted that card.
    if (said || !v.dateCreated || v.stale) return [];
    return [
      {
        id: `${VERDICT_LINE}${v.userId}:${v.dateCreated}`,
        author: { id: v.userId, name: v.name },
        text: "",
        dateCreated: v.dateCreated,
        anchor: null,
        decision,
        resolved: false,
        anchorMissing: false,
        deleted: false,
      },
    ];
  });
}

// `matches` narrows the top level to an anchor (e.g. one rule's comments),
// keeping their replies.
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
  const said = [
    ...view.comments,
    ...verdictLines(view),
    ...history.withdrawn.filter((c) => !shown.has(c.id)),
  ];
  const all = said.filter((c) => !isReaction(c.anchor));
  const reactions: Record<string, ReviewComment[]> = {};
  said
    .filter((c) => isReaction(c.anchor) && !c.deleted)
    .sort((a, b) => time(a.dateCreated) - time(b.dateCreated))
    .forEach((c) => {
      if (c.anchor?.type !== "comment") return;
      (reactions[c.anchor.id] ??= []).push(c);
    });
  const superseded = supersededVerdicts(all);
  const counts = (c: ReviewComment) =>
    view.verdicts.some(
      (v) =>
        !v.stale &&
        v.userId === c.author?.id &&
        v.decision ===
          (c.decision === "approve" ? "approved" : "changes-requested"),
    );
  const stale = (c: ReviewComment) =>
    c.decision !== "comment" &&
    !c.resolved &&
    !withdrawn.has(c.id) &&
    !superseded.has(c.id) &&
    !counts(c);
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
  // A deleted card stays only to hold its replies together.
  const holds = (c: ReviewComment) =>
    !c.deleted || (replies.get(c.id) ?? []).some((r) => !r.deleted);
  const items: ThreadItem[] = [
    ...roots
      .filter((c) => holds(c) && (!matches || matches(c)))
      .map((c) => ({
        kind: "comment" as const,
        date: c.dateCreated,
        comment: c,
        replies: (replies.get(c.id) ?? []).sort(
          (a, b) => time(a.dateCreated) - time(b.dateCreated),
        ),
        reactions,
        // Resolving your last change request withdraws it; it reads resolved.
        withdrawn: withdrawn.has(c.id) && !c.resolved && !c.deleted,
        superseded: superseded.has(c.id) || stale(c),
        stale: stale(c),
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

export function threadHas(item: ThreadItem, commentId: string): boolean {
  return (
    item.kind === "comment" &&
    (item.comment.id === commentId ||
      item.replies.some((r) => r.id === commentId))
  );
}

// Strings holding a JSON object or list, such as a flag's value, opened up so
// a diff shows them line by line. A string that doesn't parse stays as it is.
export function expandJsonStrings(v: unknown): unknown {
  if (typeof v === "string") {
    const s = v.trim();
    if (!s.startsWith("{") && !s.startsWith("[")) return v;
    try {
      return expandJsonStrings(JSON.parse(s));
    } catch {
      return v;
    }
  }
  if (Array.isArray(v)) return v.map(expandJsonStrings);
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, expandJsonStrings(x)]),
    );
  }
  return v;
}
