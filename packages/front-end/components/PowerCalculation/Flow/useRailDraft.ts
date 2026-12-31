import { useMemo, useRef, useState } from "react";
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

// Only what the user typed; every other field follows the latest saved analysis.
type Typed = {
  effectSizes: Record<string, string>;
  coverage?: string;
  weights?: string[];
};

const NOTHING_TYPED: Typed = { effectSizes: {} };

function overlay(saved: RailDraft, typed: Typed): RailDraft {
  return {
    effectSizes: Object.fromEntries(
      Object.entries(saved.effectSizes).map(([id, value]) => [
        id,
        typed.effectSizes[id] ?? value,
      ]),
    ),
    coverage: typed.coverage ?? saved.coverage,
    weights: typed.weights ?? saved.weights,
  };
}

function typedFields(saved: RailDraft, draft: RailDraft): Typed {
  return {
    effectSizes: Object.fromEntries(
      Object.entries(draft.effectSizes).filter(
        ([id, value]) => value !== saved.effectSizes[id],
      ),
    ),
    ...(draft.coverage !== saved.coverage ? { coverage: draft.coverage } : {}),
    ...(isEqual(draft.weights, saved.weights)
      ? {}
      : { weights: draft.weights }),
  };
}

export default function useRailDraft(
  calc: PowerCalculationWithRun,
  update: (body: WhatIfBody) => Promise<unknown>,
  onError: (message: string | null) => void,
) {
  const saved = useMemo(() => toDraft(calc), [calc]);
  const savedBody = useMemo(() => parseDraft(calc, saved).body, [calc, saved]);
  const [typed, setTyped] = useState<Typed>(NOTHING_TYPED);
  const [effectSizeEdited, setEffectSizeEdited] = useState(false);
  const sending = useRef<WhatIfBody | null>(null);

  const draft = useMemo(() => overlay(saved, typed), [saved, typed]);
  const parsed = useMemo(() => parseDraft(calc, draft), [calc, draft]);
  const results = useMemo(
    () => getPowerResults(calc, parsed.edits),
    [calc, parsed.edits],
  );

  const setDraft = (next: RailDraft) => setTyped(typedFields(saved, next));

  const save = (body: WhatIfBody, sentTyped: Typed) => {
    const effectSizesChanged = !isEqual(body.metrics, savedBody?.metrics);
    sending.current = body;
    onError(null);
    update(body)
      .then(() => {
        // Edits typed while it saved stay; the saved ones now come from the analysis.
        setTyped((current) =>
          current === sentTyped ? NOTHING_TYPED : current,
        );
        if (effectSizesChanged) setEffectSizeEdited(true);
      })
      .catch((e) => onError(e.message))
      .finally(() => {
        if (sending.current === body) sending.current = null;
      });
  };

  const commit = (next?: RailDraft) => {
    const nextTyped = next ? typedFields(saved, next) : typed;
    if (next) setTyped(nextTyped);
    const { body } = next ? parseDraft(calc, next) : parsed;
    if (body && !isEqual(body, sending.current ?? savedBody)) {
      save(body, nextTyped);
    }
  };

  // Saves the exact numbers, which the fields can only show rounded.
  const resetTo = (coverage: number, variationWeights: number[]) => {
    if (!savedBody) return;
    const nextTyped: Typed = {
      ...typed,
      coverage: toPercentInput(coverage),
      weights: variationWeights.map(toPercentInput),
    };
    setTyped(nextTyped);
    save({ ...savedBody, coverage, variationWeights }, nextTyped);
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
    pendingChanges: !!parsed.body && !isEqual(parsed.body, savedBody),
    invalidEdits: !parsed.body,
    metrics: parsed.edits.metrics,
    results,
    days: getDaysToPower(results),
    effectSizeEdited,
  };
}
