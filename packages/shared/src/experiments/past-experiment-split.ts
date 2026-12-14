// How far an arm's observed share may drift from its suggested share, relative
// to that share, before the import list flags the suggestion. Relative on
// purpose: the import scan sums daily unit counts, so a significance test
// would flag healthy splits on long experiments.
export const PAST_EXPERIMENT_SPLIT_TOLERANCE = 0.1;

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
  return weights.some(
    (w, i) => w > 0 && Math.abs(observedWeights[i] - w) / w > tolerance,
  );
}

/** Observed split as percentages with one decimal, e.g. "1.2 / 98.8". */
export function formatObservedSplit(observedWeights: number[]): string {
  return observedWeights
    .map((w) => `${Number((w * 100).toFixed(1))}`)
    .join(" / ");
}
