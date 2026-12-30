import { useMemo, useState } from "react";
import isEqual from "lodash/isEqual";
import { PowerCalculationWithRun } from "shared/types/power-calculation";
import {
  getDaysToPower,
  getPowerResults,
  parseDraft,
  RailDraft,
  toDraft,
  toPercentInput,
  WhatIfBody,
} from "./powerFlowUtils";

export default function useRailDraft(
  calc: PowerCalculationWithRun,
  update: (body: WhatIfBody) => Promise<unknown>,
  onError: (message: string | null) => void,
) {
  const [draft, setDraft] = useState<RailDraft>(() => toDraft(calc));
  const [effectSizeEdited, setEffectSizeEdited] = useState(false);

  const parsed = useMemo(() => parseDraft(calc, draft), [calc, draft]);
  const results = useMemo(
    () => getPowerResults(calc, parsed.edits),
    [calc, parsed.edits],
  );

  const storedBody = useMemo(
    () => parseDraft(calc, toDraft(calc)).body,
    [calc],
  );
  const [sent, setSent] = useState<WhatIfBody | null>(null);
  const [saved, setSaved] = useState<WhatIfBody | null>(null);
  const lastSent = sent ?? storedBody;
  const needsSaving = (body: WhatIfBody | null): body is WhatIfBody =>
    !!body && !isEqual(body, lastSent);

  const save = (body: WhatIfBody) => {
    const effectSizesChanged = !isEqual(body.metrics, lastSent?.metrics);
    setSent(body);
    onError(null);
    update(body)
      .then(() => {
        setSaved(body);
        if (effectSizesChanged) setEffectSizeEdited(true);
      })
      .catch((e) => {
        setSent((current) => (current === body ? null : current));
        onError(e.message);
      });
  };

  const commit = (next?: RailDraft) => {
    const { body } = next ? parseDraft(calc, next) : parsed;
    if (needsSaving(body)) save(body);
  };

  // Saves the exact numbers, which the fields can only show rounded.
  const resetTo = (coverage: number, variationWeights: number[]) => {
    if (!lastSent) return;
    setDraft({
      ...draft,
      coverage: toPercentInput(coverage),
      weights: variationWeights.map(toPercentInput),
    });
    save({ ...lastSent, coverage, variationWeights });
  };

  return {
    draft,
    setDraft,
    commit,
    resetTo,
    invalidEffectSizes: parsed.invalidEffectSizes,
    coverageError: parsed.coverageError,
    weightsError: parsed.weightsError,
    invalidWeights: parsed.invalidWeights,
    pendingChanges: !!parsed.body && !isEqual(parsed.body, saved ?? storedBody),
    invalidEdits: !parsed.body,
    metrics: parsed.edits.metrics,
    results,
    days: getDaysToPower(results),
    effectSizeEdited,
  };
}
