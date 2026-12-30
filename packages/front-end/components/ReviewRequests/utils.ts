import type { IconType } from "react-icons";
import { PiBell, PiCode, PiFlag, PiUsersThree } from "react-icons/pi";
import {
  reviewerRef,
  type ReviewerState,
  type RevisionTargetType,
  isReaction,
} from "shared/enterprise";
import { formatShortAgo } from "shared/dates";
import {
  eventUserIdentity,
  reviewAnchorSchema,
  type EventUser,
  type ReviewerRef,
} from "shared/validators";
import type { RevisionLog } from "shared/types/feature-revision";
import type { RadixColor } from "@/ui/HelperText";
import { GBConfig, GBConstant } from "@/components/Icons";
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

const CLOSED_AS: Record<string, string> = {
  published: "Published",
  merged: "Published",
  discarded: "Discarded",
};

// Once published, live is the draft itself, and a discarded draft stops
// following live: both are compared against their base revision.
export const isClosed = (view: Pick<ReviewRequestView, "status">) =>
  view.status in CLOSED_AS;

// What the two sides of a change are called.
export function sideLabels(view: Parameters<typeof reviewVersions>[0]): {
  before: string;
  after: string;
} {
  const { before, after } = reviewVersions(view);
  const was = isClosed(view) ? "Before" : "Live";
  return {
    before: before === "live" ? was : `${was} · ${before}`,
    after: `${CLOSED_AS[view.status] ?? "Draft"} · ${after}`,
  };
}

export function reviewVersions(
  view: Pick<ReviewRequestView, "status" | "versions">,
): { before: string; after: string } {
  const before = isClosed(view)
    ? view.versions.base
    : (view.versions.live ?? view.versions.base);
  return {
    before: before !== null ? `v${before}` : "live",
    after: view.versions.draft !== null ? `v${view.versions.draft}` : "draft",
  };
}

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

type EntityInfo = { noun: string; route: string; Icon: IconType };
// Every type a review can be about, so a new revision target type fails the
// type-check here instead of leaving its notifications without a link.
const ENTITY: Record<RevisionTargetType | "feature", EntityInfo> = {
  feature: { noun: "Feature Flag", route: "/features/", Icon: PiFlag },
  "saved-group": {
    noun: "Saved Group",
    route: "/saved-groups/",
    Icon: PiUsersThree,
  },
  constant: { noun: "Constant", route: "/constants/", Icon: GBConstant },
  config: { noun: "Config", route: "/configs/", Icon: GBConfig },
  "sdk-connection": { noun: "SDK Connection", route: "/sdks/", Icon: PiCode },
};
const ENTITY_BY_TYPE = new Map<string, EntityInfo>(Object.entries(ENTITY));

export function entityNoun(type: string | undefined): string {
  return (type && ENTITY_BY_TYPE.get(type)?.noun) || "Revision";
}

export function entityIcon(type: string): IconType {
  return ENTITY_BY_TYPE.get(type)?.Icon ?? PiBell;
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

// This page's review, opened at one comment.
export function commentLink(id: string): string {
  const url = new URL(window.location.href);
  url.searchParams.delete("anchor");
  url.searchParams.set("comment", id);
  url.hash = "review";
  return url.toString();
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

export const REVIEWER_STATE: Record<
  ReviewerState,
  { label: string; color: RadixColor }
> = {
  awaiting: { label: "Awaiting review", color: "amber" },
  approved: { label: "Approved", color: "green" },
  changes: { label: "Changes requested", color: "red" },
  stale: { label: "Stale", color: "gray" },
  "not-reviewed": { label: "Not reviewed", color: "gray" },
  commented: { label: "Commented", color: "gray" },
};

export function humanizeField(field: string): string {
  const spaced = field.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const ENV_TOGGLE = "environmentsEnabled.";

export function envToggleField(env: string): string {
  return `${ENV_TOGGLE}${env}`;
}

const PREREQUISITE = "prerequisites.";
const RAMP = "rampAction.";

// A comment on a ramp change; ramp keys are already in this shape.
export function rampField(key: string): string {
  return key.startsWith(RAMP) ? key : `${RAMP}${key}`;
}

export function prerequisiteField(featureId: string): string {
  return `${PREREQUISITE}${featureId}`;
}

// Metadata is the General card's, as the changes title it.
function fieldName(field: string): string {
  return field === "metadata" ? "General" : humanizeField(field);
}

export function anchorFieldLabel(
  anchor: { type: "field"; field: string } | { type: "path"; path: string },
): string {
  if (anchor.type === "field") {
    if (anchor.field.startsWith(RAMP)) return "Ramp schedule";
    if (anchor.field.startsWith(PREREQUISITE)) {
      return `${anchor.field.slice(PREREQUISITE.length)} prerequisite`;
    }
    return anchor.field.startsWith(ENV_TOGGLE)
      ? `${anchor.field.slice(ENV_TOGGLE.length)} environment`
      : fieldName(anchor.field);
  }
  const segments = pathSegments(anchor.path);
  if (segments[0]?.startsWith(RAMP)) return "Ramp schedule";
  // Its last key, past any list positions.
  const last = segments.filter((k) => k && !/^\d+$/.test(k)).pop();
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
  // Everything the revision recorded, for its History.
  logs: RevisionLog[];
};

export const NO_HISTORY: ReviewHistory = {
  events: [],
  withdrawn: [],
  logs: [],
};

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
        const said = logPayload(l.value);
        return [
          {
            id: l.id,
            author: { id: uid, name: nameOf(l.user ?? null) },
            // The other engine deletes the verdict and keeps its text apart.
            text:
              [said.comment, said.withdrawnComment].find(
                (t): t is string => typeof t === "string",
              ) ?? "",
            dateCreated: String(l.timestamp),
            anchor: reviewAnchorSchema.safeParse(said.anchor).data ?? null,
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
  return { events, withdrawn, logs: sorted };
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
      // Kept only in the history, so there's no entry left to edit.
      readOnly: boolean;
      // No longer counts: a later verdict of its reviewer's took its place,
      // or it went stale.
      superseded: boolean;
      // Given on an earlier version, or before the draft went back for review.
      stale: boolean;
    }
  | { kind: "event"; date: string; event: ReviewEvent };

export type CommentItem = Extract<ThreadItem, { kind: "comment" }>;

// Its verdict was resolved, retracted or replaced. A plain comment can't be.
export function isSettled(item: CommentItem): boolean {
  return item.comment.resolved || item.withdrawn || item.superseded;
}

export function lastSaidAt(item: CommentItem): string {
  return (
    item.replies.filter((r) => !r.deleted).at(-1)?.dateCreated ?? item.date
  );
}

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

// The card a standing verdict was given in: the newest, where a reviewer has
// several open change requests.
export function verdictThread<T extends { item: CommentItem }>(
  threads: T[],
  verdict: ReviewRequestView["verdicts"][number],
): T | undefined {
  const decision =
    verdict.decision === "approved" ? "approve" : "request-changes";
  return threads
    .filter(
      ({ item }) =>
        item.comment.author?.id === verdict.userId &&
        item.comment.decision === decision &&
        !item.comment.resolved &&
        !item.superseded,
    )
    .sort((a, b) => time(b.item.date) - time(a.item.date))[0];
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

// Oldest first, as replies are, so a new thread lands under those beside it.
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
  const historyOnly = history.withdrawn.filter((c) => !shown.has(c.id));
  const readOnly = new Set(historyOnly.map((c) => c.id));
  const said = [...view.comments, ...verdictLines(view), ...historyOnly];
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
        readOnly: readOnly.has(c.id),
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
  return items.sort((a, b) => time(a.date) - time(b.date));
}

// How many comments these threads hold, replies too, but not deleted ones.
export function commentsIn(threads: ThreadItem[]): number {
  return threads
    .flatMap((t) => (t.kind === "comment" ? [t.comment, ...t.replies] : []))
    .filter((c) => !c.deleted).length;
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
