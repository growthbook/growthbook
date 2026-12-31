import { useEffect } from "react";
import { useGrowthBook } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { getPowerGoalMetricIds } from "shared/experiments";
import { getPowerCalculateBlockedReason } from "shared/power";
import {
  PowerCalculationAccess,
  PowerCalculationWithRun,
} from "shared/types/power-calculation";
import { useExperimentEdits } from "@/components/Experiment/TabbedPage/ExperimentEdits";
import usePowerCalculation from "@/hooks/usePowerCalculation";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import {
  getDaysToPower,
  getOutOfSyncRows,
  OutOfSyncRow,
} from "./powerFlowUtils";
import useSaveEditsThen from "./useSaveEditsThen";

const NOT_BLOCKED: PowerCalculationAccess = {
  editBlockedReason: null,
  calculateBlockedReason: null,
  queriesBlockedReason: null,
  removeBlockedReason: null,
};

export type PowerEntry = PowerCalculationAccess & {
  experiment: ExperimentInterfaceStringDates;
  hasFeature: boolean;
  mutateExperiment: () => void;
  loading: boolean;
  calc: PowerCalculationWithRun | null;
  loadError: string | null;
  retryLoad: () => void;
  days: number | null;
  resultError: string | null;
  running: boolean;
  outOfSync: OutOfSyncRow[];
  attachedMDEs: boolean;
  unsavedCount: number;
  refresh: () => Promise<unknown>;
  remove: (options: { clearTargetMDEs: boolean }) => Promise<unknown>;
  detach: () => Promise<unknown>;
  resetToExperiment: (() => Promise<unknown>) | null;
};

export function usePowerAnalysisGate(
  experiment: Pick<ExperimentInterfaceStringDates, "type">,
) {
  const { hasCommercialFeature } = useUser();
  const flagOn = !!useGrowthBook<AppFeatures>()?.isOn(
    "power-analysis-in-experiment",
  );
  const applies =
    flagOn &&
    experiment.type !== "multi-armed-bandit" &&
    experiment.type !== "holdout";
  return { applies, hasFeature: hasCommercialFeature("historical-power") };
}

// What blocks each kind of action, so every control asks the same question.
export function getPowerActionBlocks({
  editBlockedReason,
  calculateBlockedReason,
  queriesBlockedReason,
}: PowerCalculationAccess) {
  const changeBlockedReason = editBlockedReason ?? calculateBlockedReason;
  return {
    canRemove: !editBlockedReason,
    changeBlockedReason,
    runBlockedReason: changeBlockedReason ?? queriesBlockedReason,
  };
}

// The server judges the saved experiment; unsaved plan edits are judged here by the same rule.
export function usePowerAccess(
  experiment: ExperimentInterfaceStringDates,
  access: PowerCalculationAccess | null,
): PowerCalculationAccess {
  const { hasCommercialFeature } = useUser();
  const edits = useExperimentEdits();
  const { metricGroups, getExperimentMetricById } = useDefinitions();
  const server = access ?? NOT_BLOCKED;
  if (!edits?.staged.length || !hasCommercialFeature("historical-power")) {
    return server;
  }
  return {
    ...server,
    calculateBlockedReason: getPowerCalculateBlockedReason(
      experiment,
      getPowerGoalMetricIds(experiment, metricGroups, getExperimentMetricById),
    ),
  };
}

export default function usePowerAnalysisEntry({
  experiment,
  mutate,
}: {
  experiment: ExperimentInterfaceStringDates;
  mutate: () => void;
}): PowerEntry | null {
  const { applies, hasFeature } = usePowerAnalysisGate(experiment);

  const {
    powerCalculation: calc,
    results,
    syncStatus,
    access,
    loading,
    error,
    mutate: retryLoad,
    update,
    refresh,
    remove,
    detach,
  } = usePowerCalculation(experiment.id, { enabled: applies });
  const savedAt = experiment.dateUpdated;
  useEffect(() => {
    if (applies) retryLoad();
  }, [applies, savedAt, retryLoad]);

  const edits = useExperimentEdits();
  const saveEditsThen = useSaveEditsThen();
  const effectiveAccess = usePowerAccess(experiment, access);

  if (!applies) return null;
  const unsavedCount = edits?.staged.length ?? 0;
  const { editBlockedReason } = effectiveAccess;
  const { changeBlockedReason } = getPowerActionBlocks(effectiveAccess);
  if (!calc && !error && !loading && editBlockedReason) return null;

  const outOfSync = calc ? getOutOfSyncRows(syncStatus, calc, experiment) : [];
  const phase = experiment.phases[experiment.phases.length - 1];
  const resetToExperiment =
    !changeBlockedReason &&
    phase &&
    outOfSync.some((r) => r.resolve === "experiment")
      ? () =>
          update({
            variationWeights: phase.variationWeights,
            coverage: phase.coverage,
          })
      : null;
  const attached = calc?.attachedTargetMDEs ?? {};
  const attachedMDEs = (
    experiment.decisionFrameworkSettings?.decisionFrameworkMetricOverrides ?? []
  ).some((o) => o.targetMDE !== undefined && o.id in attached);

  return {
    experiment,
    hasFeature,
    mutateExperiment: mutate,
    loading,
    calc,
    loadError: error ? error.message || "Unknown error" : null,
    retryLoad,
    days: getDaysToPower(results),
    resultError:
      calc?.status === "success" && results?.type === "error"
        ? results.description
        : null,
    running: calc?.status === "running",
    outOfSync,
    attachedMDEs,
    ...effectiveAccess,
    unsavedCount,
    refresh: () => saveEditsThen(refresh),
    remove,
    detach,
    resetToExperiment,
  };
}
