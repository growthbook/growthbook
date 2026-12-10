import { useMemo, useState } from "react";
import {
  PowerCalculationInterface,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import {
  getDaysToPower,
  getPowerResults,
  parseDraft,
  RailDraft,
  toDraft,
} from "./powerFlowUtils";

// The settings rail's draft: what is typed, what of it is valid, and the
// result those values give. Each change saves on commit.
// Takes each stored value unless the draft has moved away from the value it
// was last synced to.
export function mergeStoredDraft(
  draft: RailDraft,
  previous: RailDraft,
  next: RailDraft,
): RailDraft {
  const untouched = <T>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);
  const effectSizes = { ...draft.effectSizes };
  Object.keys(next.effectSizes).forEach((id) => {
    if (
      !(id in effectSizes) ||
      untouched(draft.effectSizes[id], previous.effectSizes[id])
    ) {
      effectSizes[id] = next.effectSizes[id];
    }
  });
  Object.keys(effectSizes).forEach((id) => {
    if (!(id in next.effectSizes)) delete effectSizes[id];
  });
  return {
    effectSizes,
    coverage: untouched(draft.coverage, previous.coverage)
      ? next.coverage
      : draft.coverage,
    weights: untouched(draft.weights, previous.weights)
      ? next.weights
      : draft.weights,
  };
}

export default function useRailDraft(
  calc: PowerCalculationInterface,
  update: (body: UpdatePowerCalculationBody) => Promise<unknown>,
  onError: (message: string | null) => void,
) {
  const [draft, setDraft] = useState<RailDraft>(() => toDraft(calc));
  const [effectSizeEdited, setEffectSizeEdited] = useState(false);

  // Follow the stored calculation whenever a save comes back, but only for
  // the fields the user has not touched since the last one: a save of one
  // field must not undo what is being typed into another.
  const [seenCalc, setSeenCalc] = useState(calc);
  if (seenCalc !== calc) {
    setSeenCalc(calc);
    setDraft(mergeStoredDraft(draft, toDraft(seenCalc), toDraft(calc)));
  }

  const parsed = useMemo(() => parseDraft(calc, draft), [calc, draft]);
  const results = useMemo(
    () => getPowerResults(calc, parsed.edits),
    [calc, parsed.edits],
  );

  const commit = (next?: RailDraft) => {
    const { body } = next ? parseDraft(calc, next) : parsed;
    if (!Object.keys(body).length) return;
    onError(null);
    update(body)
      .then(() => {
        if (body.metrics) setEffectSizeEdited(true);
      })
      .catch((e) => onError(e.message));
  };

  return {
    draft,
    setDraft,
    commit,
    weightsError: parsed.weightsError,
    pendingChanges: Object.keys(parsed.body).length > 0,
    results,
    days: getDaysToPower(results),
    effectSizeEdited,
  };
}
