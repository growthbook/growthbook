import { getValidDate } from "shared/dates";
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

// The phase id of a pin whose phase was deleted before phases had ids. No
// phase has it, so the pin fails until re-pinned.
export const DELETED_PHASE = "deleted";

/** The id of a phase stored before phases had ids: its position then. */
export function getLegacyPhaseId(index: number): string {
  return `phase_${index}`;
}

type PhaseIdentity = { id?: string; dateStarted?: Date | string | null };

function startedAtSameTime(a: PhaseIdentity, b: PhaseIdentity): boolean {
  if (!a.dateStarted || !b.dateStarted) return false;
  return (
    getValidDate(a.dateStarted).getTime() ===
    getValidDate(b.dateStarted).getTime()
  );
}

// Indexes into `previous`, null for a new phase. Without an id, a phase is
// matched by start time, then by position only if none was dropped or moved.
export function matchPreviousPhases(
  next: PhaseIdentity[],
  previous: PhaseIdentity[],
): (number | null)[] {
  const taken = new Set<number>();
  const take = (index: number): number | null => {
    if (index < 0 || index >= previous.length || taken.has(index)) return null;
    taken.add(index);
    return index;
  };
  const sentWithoutId = (phase: PhaseIdentity) => !phase.id;

  const byId = next.map((phase) =>
    sentWithoutId(phase)
      ? null
      : take(previous.findIndex((p) => p.id === phase.id)),
  );
  const byIdOrStart = next.map((phase, i) =>
    sentWithoutId(phase)
      ? take(
          previous.findIndex(
            (p, index) => !taken.has(index) && startedAtSameTime(p, phase),
          ),
        )
      : byId[i],
  );
  const positionsKept =
    next.length >= previous.length &&
    byIdOrStart.every((match, i) => match === null || match === i);
  return next.map((phase, i) =>
    positionsKept && sentWithoutId(phase)
      ? (byIdOrStart[i] ?? take(i))
      : byIdOrStart[i],
  );
}

export function assignPhaseIds<Phase extends PhaseIdentity>(
  next: Phase[],
  previous: PhaseIdentity[],
  newId: () => string,
): (Phase & { id: string })[] {
  return matchPreviousPhases(next, previous).map((match, i) => ({
    ...next[i],
    id: (match === null ? undefined : previous[match].id) ?? newId(),
  }));
}
