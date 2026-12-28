import { useMemo, useState } from "react";
import {
  PowerCalculationInterface,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import {
  getDaysToPower,
  getPowerResults,
  mergeStoredDraft,
  parseDraft,
  RailDraft,
  toDraft,
} from "./powerFlowUtils";

// The settings rail's draft: what is typed, what of it is valid, and the
// result those values give. Each change saves on commit.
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
    setDraft(mergeStoredDraft(draft, seenCalc, calc));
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
    invalidEffectSizes: parsed.invalidEffectSizes,
    coverageError: parsed.coverageError,
    weightsError: parsed.weightsError,
    invalidWeights: parsed.invalidWeights,
    pendingChanges: Object.keys(parsed.body).length > 0,
    // Typed values the stored calculation does not reflect, so what is
    // shown is not what an attach would write.
    invalidEdits:
      parsed.invalidEffectSizes.length > 0 ||
      !!parsed.coverageError ||
      !!parsed.weightsError,
    results,
    days: getDaysToPower(results),
    effectSizeEdited,
  };
}
