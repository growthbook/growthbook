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
export default function useRailDraft(
  calc: PowerCalculationInterface,
  update: (body: UpdatePowerCalculationBody) => Promise<unknown>,
  onError: (message: string | null) => void,
) {
  const [draft, setDraft] = useState<RailDraft>(() => toDraft(calc));
  const [effectSizeEdited, setEffectSizeEdited] = useState(false);

  // Follow the stored calculation whenever a save comes back.
  const version = String(calc.dateUpdated);
  const [seenVersion, setSeenVersion] = useState(version);
  if (seenVersion !== version) {
    setSeenVersion(version);
    const next = toDraft(calc);
    // Keep a traffic split that is still being typed and not yet valid.
    setDraft(
      parseDraft(calc, draft).weightsError
        ? { ...next, weights: draft.weights }
        : next,
    );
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
