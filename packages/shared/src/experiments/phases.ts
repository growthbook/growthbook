import { ExperimentType } from "shared/types/experiment";

/**
 * Index of the phase governing targeting/traffic (and the live SDK payload).
 * Latest phase for most types; phase 0 for holdouts, whose later phase is an
 * analysis-only lookback that never governs targeting.
 */
export function getActivePhaseIndex(experiment: {
  type?: ExperimentType;
  phases: unknown[];
}): number {
  return experiment.type === "holdout" ? 0 : experiment.phases.length - 1;
}

/** The active phase (see getActivePhaseIndex), or undefined if none exist. */
export function getActivePhase<T>(experiment: {
  type?: ExperimentType;
  phases: T[];
}): T | undefined {
  return experiment.phases[getActivePhaseIndex(experiment)];
}

// Reports saved before the index was recorded fall back to their snapshot.
// Shared so the app and the API resolve a report's phase the same way.
export function getReportPhaseIndex(
  report: { experimentMetadata?: { phaseIndex?: number } },
  snapshot?: { phase?: number } | null,
): number | undefined {
  return report.experimentMetadata?.phaseIndex ?? snapshot?.phase;
}

// Set on a stored phase index whose phase was deleted, so it fails until
// re-pinned instead of silently using another phase.
export const DELETED_PHASE = "deleted";

// Where a stored phase index moves to. Phases are stored by position.
export type PhaseMove = { from: number; to: number | typeof DELETED_PHASE };

export function getPhaseMovesOnDelete(
  deleted: number,
  phaseCount: number,
): PhaseMove[] {
  return Array.from({ length: phaseCount - deleted }, (_, i) => ({
    from: deleted + i,
    to: i === 0 ? DELETED_PHASE : deleted + i - 1,
  }));
}

// Phases have no ids, so a kept phase is found by its start date, in order.
// An unmatched phase is taken as a start-date edit only when nothing else
// moved; otherwise it may have been dropped, so its pins are marked.
export function getPhaseMovesOnReplace(
  previous: { dateStarted?: Date }[],
  next: { dateStarted?: Date }[],
): PhaseMove[] {
  const nextIndicesByStart = new Map<number, number[]>();
  next.forEach((phase, i) => {
    const start = phase.dateStarted?.getTime();
    if (start === undefined) return;
    nextIndicesByStart.set(start, [
      ...(nextIndicesByStart.get(start) ?? []),
      i,
    ]);
  });
  const kept = previous.map((phase) => {
    const start = phase.dateStarted?.getTime();
    return start === undefined
      ? undefined
      : nextIndicesByStart.get(start)?.shift();
  });
  const nothingMoved =
    next.length >= previous.length &&
    kept.every((to, from) => to === undefined || to === from);
  return previous.flatMap((_, from) => {
    const to = kept[from] ?? (nothingMoved ? from : DELETED_PHASE);
    return to === from ? [] : [{ from, to }];
  });
}
