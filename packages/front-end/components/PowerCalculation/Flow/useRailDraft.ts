import { useMemo, useState } from "react";
import isEqual from "lodash/isEqual";
import { PowerCalculationWithRun } from "shared/types/power-calculation";
import {
  getDaysToPower,
  getPowerResults,
  parseDraft,
  RailDraft,
  toDraft,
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
  const lastSent = sent ?? storedBody;
  const needsSaving = (body: WhatIfBody | null): body is WhatIfBody =>
    !!body && !isEqual(body, lastSent);

  const commit = (next?: RailDraft) => {
    const { body } = next ? parseDraft(calc, next) : parsed;
    if (!needsSaving(body)) return;
    const effectSizesChanged = !isEqual(body.metrics, lastSent?.metrics);
    setSent(body);
    onError(null);
    update(body)
      .then(() => {
        if (effectSizesChanged) setEffectSizeEdited(true);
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
    pendingChanges: needsSaving(parsed.body),
    invalidEdits: !parsed.body,
    results,
    days: getDaysToPower(results),
    effectSizeEdited,
  };
}
