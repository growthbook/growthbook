import { useEffect } from "react";
import { useGrowthBook } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  getPowerCalculateBlockedReason,
  getPowerGoalMetricIds,
} from "shared/power";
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
  const { metricGroups, getExperimentMetricById } = useDefinitions();

  if (!applies) return null;
  const unsavedCount = edits?.staged.length ?? 0;
  const serverAccess = access ?? NOT_BLOCKED;
  const { editBlockedReason } = serverAccess;
  // The server judges the saved experiment; unsaved plan edits are judged here by the same rule.
  const calculateBlockedReason =
    unsavedCount && hasFeature
      ? getPowerCalculateBlockedReason(
          experiment,
          getPowerGoalMetricIds(
            experiment,
            metricGroups,
            getExperimentMetricById,
          ),
        )
      : serverAccess.calculateBlockedReason;
  if (!calc && !error && !loading && editBlockedReason) return null;

  const outOfSync = calc ? getOutOfSyncRows(syncStatus, calc, experiment) : [];
  const phase = experiment.phases[experiment.phases.length - 1];
  const resetToExperiment =
    !editBlockedReason &&
    !calculateBlockedReason &&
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
    ...serverAccess,
    calculateBlockedReason,
    unsavedCount,
    refresh: () => saveEditsThen(refresh),
    remove,
    detach,
    resetToExperiment,
  };
}
