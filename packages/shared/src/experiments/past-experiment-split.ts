// How far an arm's observed share may drift from its suggested share, relative
// to that share, before the import list flags the suggestion. Relative on
// purpose: the import scan sums daily unit counts, so a significance test
// would flag healthy splits on long experiments. An advisory heuristic, not
// an allocation health check.
export const PAST_EXPERIMENT_SPLIT_TOLERANCE = 0.05;

// Keeps a gap of exactly the tolerance unflagged on both sides.
const EPSILON = 1e-9;

/**
 * True when the observed split doesn't fit the suggested (snapped) split,
 * e.g. 1.2 / 98.8 suggested as 1 / 99.
 */
export function observedSplitDiffers(
  weights: number[],
  observedWeights: number[] | undefined,
  tolerance: number = PAST_EXPERIMENT_SPLIT_TOLERANCE,
): boolean {
  if (weights.length < 2 || observedWeights?.length !== weights.length) {
    return false;
  }
  // A suggestion that doesn't add up to 100% can't be compared arm by arm.
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (Math.abs(total - 1) > 1e-6) return false;
  return weights.some((w, i) =>
    w > 0
      ? Math.abs(observedWeights[i] - w) / w > tolerance + EPSILON
      : observedWeights[i] > 0,
  );
}

/**
 * Observed split as percentages with one decimal, e.g. "1.2 / 98.8". A share
 * that is neither 0 nor 100 never shows as 0 or 100.
 */
export function formatObservedSplit(observedWeights: number[]): string {
  return observedWeights
    .map((w) => {
      const p = Number((w * 100).toFixed(1));
      if (p === 0 && w > 0) return "<0.1";
      if (p === 100 && w < 1) return ">99.9";
      return `${p}`;
    })
    .join(" / ");
}
