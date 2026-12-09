export const REVIEW_CYCLE_STATUSES = [
  "pending-review",
  "changes-requested",
  "approved",
] as const;

// Whether a revision's status still accepts reviewer verdicts.
export function isInReviewCycle(status: string | undefined): boolean {
  return (REVIEW_CYCLE_STATUSES as readonly string[]).includes(status ?? "");
}

// Revisions predating the field read as cycle 0, so legacy rows still match.
export function reviewCycleOf(revision: { reviewCycle?: number }): number {
  return revision.reviewCycle ?? 0;
}

export function isSameReviewCycle(
  a: { reviewCycle?: number },
  b: { reviewCycle?: number },
): boolean {
  return reviewCycleOf(a) === reviewCycleOf(b);
}

export function reviewCycleSupersededMessage(
  what: "review" | "retraction" | "resolution",
): string {
  return `This review request was superseded — the draft was recalled and resubmitted while your ${what} was in flight. Reload and review the current request.`;
}

// A reviewer's verdict after their next one, in order. A change request they
// resolved stops counting: their verdict falls back to a change request they
// left open since, or to none. A later approval still supersedes.
export function foldVerdict<T extends { decision: string; resolved?: boolean }>(
  standing: T | undefined,
  next: T,
): T | undefined {
  if (next.decision === "request-changes" && next.resolved) {
    return standing?.decision === "request-changes" ? standing : undefined;
  }
  return next;
}

// Each reviewer's verdict once foldVerdict has run over theirs, in order.
export function latestVerdicts<
  T extends { userId: string; decision: string; resolved?: boolean },
>(verdicts: Iterable<T>): T[] {
  const latest = new Map<string, T>();
  for (const r of verdicts) {
    const standing = foldVerdict(latest.get(r.userId), r);
    if (standing) latest.set(r.userId, standing);
    else latest.delete(r.userId);
  }
  return [...latest.values()];
}

// Each reviewer's latest verdict still in force. Comments carry none, and
// stale verdicts were given on older content or an earlier review cycle.
export function standingReviews<
  T extends {
    userId: string;
    decision: string;
    stale?: boolean;
    resolved?: boolean;
  },
>(reviews: readonly T[]): T[] {
  return latestVerdicts(
    reviews.filter((r) => r.decision !== "comment" && !r.stale),
  );
}

// Changes requested outrank approvals; callers choose the no-verdict fallback.
export function statusFromStandingVerdicts<TFallback extends string>(
  verdicts: readonly ("approved" | "changes-requested")[],
  fallback: TFallback,
): "changes-requested" | "approved" | TFallback {
  if (verdicts.includes("changes-requested")) return "changes-requested";
  if (verdicts.includes("approved")) return "approved";
  return fallback;
}
