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

type MaybeIdentified = { id?: string };

/**
 * `next` with an id on every phase, so whatever pins a phase keeps pointing at
 * it. A phase sent with one of `previous`'s ids is that phase. One sent
 * without is the phase in its position, unless the list got shorter: nothing
 * then says which phases were dropped, so each is new.
 */
export function assignPhaseIds<Phase extends MaybeIdentified>(
  next: Phase[],
  previous: MaybeIdentified[],
  newId: () => string,
): (Phase & { id: string })[] {
  const previousIds = new Set(previous.flatMap((p) => (p.id ? [p.id] : [])));
  const used = new Set<string>();
  const claim = (id: string | undefined): string | null => {
    if (!id || !previousIds.has(id) || used.has(id)) return null;
    used.add(id);
    return id;
  };
  // Sent ids are claimed first, so a position can't take one of them.
  const sent = next.map((phase) => claim(phase.id));
  const positionsKept = next.length >= previous.length;
  return next.map((phase, i) => ({
    ...phase,
    id:
      sent[i] ??
      (positionsKept && !phase.id ? claim(previous[i]?.id) : null) ??
      newId(),
  }));
}
