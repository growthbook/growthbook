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

// A holdout's analysis phase keeps its main phase's key, which SDKs still send.
export function getPhaseTrackingKey(
  experiment: { type?: ExperimentType; phases: { key?: string }[] },
  phaseIndex: number,
): string | undefined {
  return experiment.phases[experiment.type === "holdout" ? 0 : phaseIndex]?.key;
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

// A kept phase is found by its key, or else by its start date, in order.
// An unmatched phase is taken as a start-date edit only when nothing else
// moved; otherwise it may have been dropped, so its pins are marked.
export function getPhaseMovesOnReplace(
  previous: { dateStarted?: Date; key?: string }[],
  next: { dateStarted?: Date; key?: string }[],
): PhaseMove[] {
  const previousKeys = new Set(previous.map((p) => p.key).filter(Boolean));
  const nextIndicesByKey = new Map<string, number>();
  const nextIndicesByStart = new Map<number, number[]>();
  next.forEach((phase, i) => {
    if (phase.key && previousKeys.has(phase.key)) {
      nextIndicesByKey.set(phase.key, i);
      return;
    }
    const start = phase.dateStarted?.getTime();
    if (start === undefined) return;
    nextIndicesByStart.set(start, [
      ...(nextIndicesByStart.get(start) ?? []),
      i,
    ]);
  });
  const kept = previous.map((phase) => {
    const byKey = phase.key ? nextIndicesByKey.get(phase.key) : undefined;
    if (byKey !== undefined) return byKey;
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
