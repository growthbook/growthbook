import type {
  RequestedReviewer,
  ReviewerInput,
  ReviewerRef,
} from "../validators/review-requests";
import { latestVerdicts } from "../enterprise/reviewCycle";

// `not-reviewed` = still awaiting when the revision was published, merged or
// discarded; there is nothing left to review. `commented` = unasked, joined in
// with a comment or reaction but no verdict.
export type ReviewerState =
  | "awaiting"
  | "approved"
  | "changes"
  | "stale"
  | "not-reviewed"
  | "commented";

// `stale` = superseded by a later cycle.
export type ReviewerVerdict = {
  userId: string;
  decision: "approved" | "changes-requested";
  stale: boolean;
  // When given; an ask re-requested after this date is open again.
  dateCreated?: Date | null;
};

type TeamLookup = (teamId: string) => string[];

const time = (d: Date | string | null | undefined) =>
  d ? new Date(d).getTime() : 0;

function staleSince(
  userId: string,
  verdicts: ReviewerVerdict[],
): number | null {
  const own = verdicts.filter((v) => v.userId === userId);
  if (!own.length || own.some((v) => !v.stale || !v.dateCreated)) return null;
  return Math.max(...own.map((v) => time(v.dateCreated)));
}

export function reviewerKey(ref: ReviewerRef): string {
  return ref.type === "user" ? `user:${ref.userId}` : `team:${ref.teamId}`;
}

export function sameReviewer(a: ReviewerRef, b: ReviewerRef): boolean {
  return reviewerKey(a) === reviewerKey(b);
}

export function reviewerRef(r: ReviewerRef): ReviewerRef {
  return r.type === "user"
    ? { type: "user", userId: r.userId }
    : { type: "team", teamId: r.teamId };
}

// Every write of requestedReviewers goes through this, on both engines, so the
// derived reviewerKeys never drift from the asks.
export function withReviewerKeys(requestedReviewers: RequestedReviewer[]): {
  requestedReviewers: RequestedReviewer[];
  reviewerKeys: string[];
} {
  return {
    requestedReviewers,
    reviewerKeys: [
      ...new Set(liveReviewers(requestedReviewers).map(reviewerKey)),
    ],
  };
}

export function liveReviewers(
  list: RequestedReviewer[] | undefined | null,
): RequestedReviewer[] {
  return (list ?? []).filter((r) => (r.dateRemoved ?? null) === null);
}

export function verdictsFromFeatureReviews(
  reviews:
    | {
        userId: string;
        status:
          | "approved"
          | "changes-requested"
          | "approved-stale"
          | "changes-requested-stale";
        timestamp?: Date | string;
      }[]
    | undefined,
): ReviewerVerdict[] {
  return (reviews ?? []).map((r) => ({
    userId: r.userId,
    decision: r.status.startsWith("approved")
      ? "approved"
      : "changes-requested",
    stale: r.status.endsWith("-stale"),
    dateCreated: r.timestamp ? new Date(r.timestamp) : null,
  }));
}

export function verdictsFromRevisionReviews(
  reviews:
    | {
        userId: string;
        decision: "approve" | "request-changes" | "comment";
        stale?: boolean;
        resolved?: boolean;
        dateCreated?: Date | string;
      }[]
    | undefined,
): ReviewerVerdict[] {
  return latestVerdicts(
    (reviews ?? []).filter((r) => r.decision !== "comment"),
  ).map((r) => ({
    userId: r.userId,
    decision: r.decision === "approve" ? "approved" : "changes-requested",
    stale: !!r.stale,
    dateCreated: r.dateCreated ? new Date(r.dateCreated) : null,
  }));
}

function verdictsFor(
  reviewer: ReviewerRef,
  verdicts: ReviewerVerdict[],
  membersOf: TeamLookup,
): ReviewerVerdict[] {
  if (reviewer.type === "user") {
    return verdicts.filter((v) => v.userId === reviewer.userId);
  }
  const members = new Set(membersOf(reviewer.teamId));
  return verdicts.filter((v) => members.has(v.userId));
}

// Verdict staleness carries the cycle: a verdict from an earlier cycle of the
// revision is stale, so asks need no cycle of their own.
export function reviewerState(
  reviewer: ReviewerRef,
  verdicts: ReviewerVerdict[],
  membersOf: TeamLookup = () => [],
  closed = false,
): ReviewerState {
  const own = verdictsFor(reviewer, verdicts, membersOf);
  const active = own.filter((v) => !v.stale);
  if (active.some((v) => v.decision === "changes-requested")) return "changes";
  if (active.some((v) => v.decision === "approved")) return "approved";
  if (own.length) return "stale";
  return closed ? "not-reviewed" : "awaiting";
}

type AskDates = {
  dateRequested?: Date | string | null;
  dateAnswered?: Date | string | null;
};

// Dismissed or commented on by the one asked since it was made. Asking again
// opens it again.
export function askAnswered(ask: AskDates): boolean {
  return (
    (ask.dateAnswered ?? null) !== null &&
    time(ask.dateAnswered) > time(ask.dateRequested)
  );
}

// Asked after a verdict: the user's own, current or stale, or a current one
// from a member of the team.
function askedAfterVerdict(
  ask: ReviewerRef & AskDates,
  verdicts: ReviewerVerdict[],
  membersOf: TeamLookup,
): boolean {
  const asked = time(ask.dateRequested);
  return verdictsFor(ask, verdicts, membersOf).some(
    (v) => time(v.dateCreated) <= asked && (ask.type === "user" || !v.stale),
  );
}

// Like GitHub: an ask is fulfilled by a current verdict, approve or request
// changes; a team's by any one current member's. A verdict older than the ask
// (it was re-requested) no longer answers it, but an answer to that re-ask
// does. An answered first ask still waits for a verdict.
export function askFulfilled(
  ask: ReviewerRef & AskDates,
  verdicts: ReviewerVerdict[],
  membersOf: TeamLookup,
): boolean {
  const asked = time(ask.dateRequested);
  return (
    verdictsFor(ask, verdicts, membersOf).some(
      (v) => !v.stale && (!v.dateCreated || time(v.dateCreated) > asked),
    ) ||
    (askAnswered(ask) && askedAfterVerdict(ask, verdicts, membersOf))
  );
}

// Answers every live ask still waiting on this member, by name or, unless
// `byNameOnly`, through a team they're on. `answered` is empty when nothing
// was waiting.
export function answerAsks(
  list: RequestedReviewer[],
  {
    userId,
    verdicts,
    membersOf,
    now,
    byNameOnly = false,
  }: {
    userId: string;
    verdicts: ReviewerVerdict[];
    membersOf: TeamLookup;
    now: Date;
    byNameOnly?: boolean;
  },
): { list: RequestedReviewer[]; answered: ReviewerRef[] } {
  const answered: ReviewerRef[] = [];
  const next = list.map((a) => {
    const mine =
      a.type === "user"
        ? a.userId === userId
        : !byNameOnly && membersOf(a.teamId).includes(userId);
    if (
      !mine ||
      (a.dateRemoved ?? null) !== null ||
      askAnswered(a) ||
      askFulfilled(a, verdicts, membersOf)
    ) {
      return a;
    }
    answered.push(reviewerRef(a));
    return { ...a, dateAnswered: now };
  });
  return { list: next, answered };
}

export type PreviousVerdict = "approved" | "changes";

function previousVerdict(
  ask: ReviewerRef,
  verdicts: ReviewerVerdict[],
  membersOf: TeamLookup,
): PreviousVerdict | null {
  const state = reviewerState(ask, verdicts, membersOf);
  if (state === "approved" || state === "changes") return state;
  if (state !== "stale" || ask.type !== "user") return null;
  // Asked again after their verdict went stale: what they said last.
  const [latest] = verdicts
    .filter((v) => v.userId === ask.userId)
    .sort((a, b) => time(b.dateCreated) - time(a.dateCreated));
  return latest.decision === "approved" ? "approved" : "changes";
}

export type ReviewerEntry =
  | {
      kind: "user";
      userId: string;
      state: "approved" | "changes" | "stale" | "commented";
      // The team ask their verdict fulfilled, when they weren't asked directly.
      viaTeamId: string | null;
      ask: RequestedReviewer | null;
    }
  | {
      // A live ask nobody has fulfilled yet, or re-requested since.
      kind: "ask";
      state: "awaiting" | "not-reviewed";
      ask: RequestedReviewer;
      // The verdict given before a re-request.
      previousState: PreviousVerdict | null;
    };

export function reviewerEntries({
  asks,
  verdicts,
  membersOf,
  closed = false,
  participants = [],
}: {
  asks: RequestedReviewer[] | undefined | null;
  verdicts: ReviewerVerdict[];
  membersOf: TeamLookup;
  closed?: boolean;
  // Who commented or reacted, in order; listed when nothing else lists them.
  participants?: string[];
}): ReviewerEntry[] {
  const live = liveReviewers(asks);
  const open = (a: RequestedReviewer) => !askFulfilled(a, verdicts, membersOf);
  const current = (userId: string) =>
    verdicts.some((v) => v.userId === userId && !v.stale);
  // Asked again since their verdict, whether it still stands or went stale.
  const reasked = new Set(
    live.flatMap((a) => {
      if (a.type !== "user" || !open(a)) return [];
      if (current(a.userId)) return [a.userId];
      const since = staleSince(a.userId, verdicts);
      return since !== null && time(a.dateRequested) > since ? [a.userId] : [];
    }),
  );
  const reviewed = [...new Set(verdicts.map((v) => v.userId))].filter(
    (userId) => !reasked.has(userId),
  );
  const users = reviewed.map((userId): ReviewerEntry => {
    const direct =
      live.find((a) => a.type === "user" && a.userId === userId) ?? null;
    const team =
      !direct && current(userId)
        ? live.find(
            (a) =>
              a.type === "team" &&
              membersOf(a.teamId).includes(userId) &&
              !open(a),
          )
        : undefined;
    const state = reviewerState({ type: "user", userId }, verdicts);
    return {
      kind: "user",
      userId,
      state: state === "approved" || state === "changes" ? state : "stale",
      viaTeamId: team?.type === "team" ? team.teamId : null,
      ask: direct ?? team ?? null,
    };
  });
  const listed = new Set(reviewed);
  // A user already listed (even with a stale verdict) isn't listed twice.
  const pending = live
    .filter((a) => open(a) && !(a.type === "user" && listed.has(a.userId)))
    .map(
      (a): ReviewerEntry => ({
        kind: "ask",
        state: closed ? "not-reviewed" : "awaiting",
        ask: a,
        previousState: previousVerdict(a, verdicts, membersOf),
      }),
    );
  const asked = new Set(
    live.flatMap((a) => (a.type === "user" ? [a.userId] : [])),
  );
  const commenters = [...new Set(participants)]
    .filter((userId) => !listed.has(userId) && !asked.has(userId))
    .map(
      (userId): ReviewerEntry => ({
        kind: "user",
        userId,
        state: "commented",
        viaTeamId: null,
        ask: null,
      }),
    );
  return [...users, ...pending, ...commenters];
}

type AskOptions = { requestedByUserId: string | null; now: Date };

function newAsk(ref: ReviewerRef, { requestedByUserId, now }: AskOptions) {
  return {
    ...reviewerRef(ref),
    requestedByUserId,
    dateRequested: now,
    dateRemoved: null,
  } as RequestedReviewer;
}

// Whether an ask is required is never stored; it is judged live from the rules.
export function expandPolicyReviewers(
  rules: { requiredApproverTeams?: string[] }[],
  {
    existingTeamIds,
    ...opts
  }: AskOptions & {
    // Teams that still exist; a rule naming a deleted team asks no one.
    existingTeamIds?: string[];
  },
): RequestedReviewer[] {
  const exists = existingTeamIds ? new Set(existingTeamIds) : null;
  const seen = new Set<string>();
  const out: RequestedReviewer[] = [];
  for (const rule of rules) {
    for (const teamId of rule.requiredApproverTeams ?? []) {
      if (seen.has(teamId) || (exists && !exists.has(teamId))) continue;
      seen.add(teamId);
      out.push(newAsk({ type: "team", teamId }, opts));
    }
  }
  return out;
}

export function mergeRequestedReviewers({
  previous,
  policy,
  manual,
  ...opts
}: AskOptions & {
  previous: RequestedReviewer[] | undefined | null;
  policy: RequestedReviewer[];
  manual: ReviewerInput[];
}): RequestedReviewer[] {
  const out = new Map<string, RequestedReviewer>();
  // A new request for review opens every answered ask again.
  for (const r of previous ?? []) {
    out.set(
      reviewerKey(r),
      (r.dateAnswered ?? null) === null ? r : { ...r, dateAnswered: null },
    );
  }
  for (const ask of [...manual.map((m) => newAsk(m, opts)), ...policy]) {
    const prior = out.get(reviewerKey(ask));
    if (prior && (prior.dateRemoved ?? null) === null) continue;
    out.set(reviewerKey(ask), ask);
  }
  return [...out.values()];
}

export function teamMembersLookup(org: {
  members?: { id: string; teams?: string[] }[];
}): TeamLookup {
  const byTeam = new Map<string, string[]>();
  for (const m of org.members ?? []) {
    for (const t of m.teams ?? []) {
      byTeam.set(t, [...(byTeam.get(t) ?? []), m.id]);
    }
  }
  return (teamId) => byTeam.get(teamId) ?? [];
}

export type ReviewersChange = {
  added: ReviewerRef[];
  removed: ReviewerRef[];
  reRequested: ReviewerRef[];
};

export type ReviewersPatch = {
  add?: ReviewerInput[];
  remove?: ReviewerRef[];
  reRequest?: ReviewerRef[];
};

export type ReviewersPatchResult =
  | { ok: true; list: RequestedReviewer[]; change: ReviewersChange }
  | {
      ok: false;
      // conflict: in more than one list; policy: required by the approval
      // rules; not-reviewed: no verdict to ask again about.
      error: "conflict" | "policy" | "not-reviewed";
      reviewer: ReviewerRef;
    };

export function uniqueReviewerRefs(
  refs: ReviewerRef[] | undefined,
): ReviewerRef[] {
  const seen = new Map<string, ReviewerRef>();
  for (const r of refs ?? []) seen.set(reviewerKey(r), reviewerRef(r));
  return [...seen.values()];
}

// `change` lists only what moved: adding someone already asked, removing
// someone not asked, or re-requesting an ask already open again are dropped.
// Removal is soft, so history reads "asked, then removed". Re-requesting dates
// the ask now, so an earlier verdict no longer answers it (it still counts for
// the publish gate).
export function applyReviewersPatch(
  current: RequestedReviewer[],
  patch: ReviewersPatch,
  {
    verdicts,
    membersOf,
    requiredByPolicy = () => false,
    ...opts
  }: AskOptions & {
    verdicts: ReviewerVerdict[];
    membersOf: TeamLookup;
    requiredByPolicy?: (ref: ReviewerRef) => boolean;
  },
): ReviewersPatchResult {
  const lists = {
    add: uniqueReviewerRefs(patch.add),
    remove: uniqueReviewerRefs(patch.remove),
    reRequest: uniqueReviewerRefs(patch.reRequest),
  };
  const seen = new Set<string>();
  for (const ref of [...lists.add, ...lists.remove, ...lists.reRequest]) {
    if (seen.has(reviewerKey(ref))) {
      return { ok: false, error: "conflict", reviewer: ref };
    }
    seen.add(reviewerKey(ref));
  }

  const list = [...current];
  const change: ReviewersChange = { added: [], removed: [], reRequested: [] };
  const live = (ref: ReviewerRef) =>
    list.findIndex(
      (r) => sameReviewer(r, ref) && (r.dateRemoved ?? null) === null,
    );
  const ask = (ref: ReviewerRef) => {
    const next = newAsk(ref, opts);
    const removed = list.findIndex((r) => sameReviewer(r, ref));
    if (removed < 0) list.push(next);
    else list[removed] = next;
  };
  const askAgain = (i: number) => {
    list[i] = {
      ...list[i],
      requestedByUserId: opts.requestedByUserId,
      dateRequested: opts.now,
    };
  };
  const wentStale = (ref: ReviewerRef, i: number) => {
    if (ref.type !== "user") return false;
    const since = staleSince(ref.userId, verdicts);
    return since !== null && (i < 0 || time(list[i].dateRequested) <= since);
  };

  for (const ref of lists.remove) {
    const i = live(ref);
    if (i < 0) continue;
    if (requiredByPolicy(list[i])) {
      return { ok: false, error: "policy", reviewer: ref };
    }
    list[i] = { ...list[i], dateRemoved: opts.now };
    change.removed.push(ref);
  }

  for (const ref of lists.add) {
    const i = live(ref);
    if (i >= 0) {
      // Picking someone whose verdict went stale asks them again.
      if (wentStale(ref, i)) {
        askAgain(i);
        change.reRequested.push(ref);
      }
      continue;
    }
    ask(ref);
    change.added.push(ref);
  }

  for (const ref of lists.reRequest) {
    const i = live(ref);
    if (i >= 0 && askFulfilled(list[i], verdicts, membersOf)) {
      askAgain(i);
      change.reRequested.push(ref);
      continue;
    }
    const reviewed = verdictsFor(ref, verdicts, membersOf).some(
      (v) => !v.stale,
    );
    // Already asked again since their verdict: nothing changes.
    if (i >= 0 && reviewed) continue;
    // Reviewed without being asked by name (e.g. via a team): ask them now.
    if (i < 0 && reviewed && ref.type === "user") {
      ask(ref);
      change.reRequested.push(ref);
      continue;
    }
    // Reviewed an earlier version of the draft: ask for a new review.
    if (wentStale(ref, i)) {
      if (i >= 0) askAgain(i);
      else ask(ref);
      change.reRequested.push(ref);
      continue;
    }
    // Already asked again since their verdict went stale.
    if (ref.type === "user" && staleSince(ref.userId, verdicts) !== null) {
      continue;
    }
    return { ok: false, error: "not-reviewed", reviewer: ref };
  }

  return { ok: true, list, change };
}
