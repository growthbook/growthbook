import { useGrowthBook } from "@growthbook/growthbook-react";
import { expandMetricGroups, quantileMetricType } from "shared/experiments";
import type { AppFeatures } from "shared/types/app-features";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import usePowerCalculation from "@/hooks/usePowerCalculation";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import {
  getDaysToPower,
  getOutOfSyncRows,
  OutOfSyncRow,
} from "./powerFlowUtils";

export type PowerEntry = {
  experiment: ExperimentInterfaceStringDates;
  editable: boolean;
  hasFeature: boolean;
  mutateExperiment: () => void;
  calc: PowerCalculationInterface | null;
  // The calculation could not be fetched; null when it loaded (or there is none).
  loadError: string | null;
  retryLoad: () => void;
  days: number | null;
  // Why a finished calculation has no result; null when it has one.
  resultError: string | null;
  running: boolean;
  outOfSync: OutOfSyncRow[];
  // The experiment holds target MDEs this calculation set.
  attachedMDEs: boolean;
  // Why "Add power analysis" is disabled; null when it can be used.
  blockedReason: string | null;
  refresh: () => Promise<unknown>;
  remove: () => Promise<unknown>;
  detach: () => Promise<unknown>;
  // Puts traffic and variations back to the experiment's; null when nothing differs.
  resetToExperiment: (() => Promise<unknown>) | null;
};

export default function usePowerAnalysisEntry({
  experiment,
  editable,
  mutate,
}: {
  experiment: ExperimentInterfaceStringDates;
  editable: boolean;
  mutate: () => void;
}): PowerEntry | null {
  const { hasCommercialFeature } = useUser();
  const { metricGroups, getExperimentMetricById } = useDefinitions();

  // Merged ahead of Population support; off until that lands.
  const flagOn = !!useGrowthBook<AppFeatures>()?.isOn(
    "power-analysis-in-experiment",
  );
  const applies =
    flagOn &&
    experiment.type !== "multi-armed-bandit" &&
    experiment.type !== "holdout";
  const hasFeature = hasCommercialFeature("historical-power");

  const {
    powerCalculation: calc,
    results,
    syncStatus,
    loading,
    error,
    mutate: retryLoad,
    update,
    refresh,
    remove,
    detach,
  } = usePowerCalculation(experiment.id, { enabled: applies && hasFeature });

  if (!applies) return null;
  // A failed fetch is shown, to editors and viewers alike, rather than
  // passing for an experiment without an analysis.
  if (!calc && !error && (!editable || loading)) return null;

  const hasGoalMetrics = expandMetricGroups(
    experiment.goalMetrics,
    metricGroups,
  ).some((id) => {
    const metric = getExperimentMetricById(id);
    return !!metric && quantileMetricType(metric) === "";
  });
  const blockedReason = !experiment.datasource
    ? "Select a Data Source to estimate how long this needs to run"
    : !hasGoalMetrics
      ? "Add goal metrics to estimate how long this needs to run"
      : null;

  const outOfSync = calc ? getOutOfSyncRows(syncStatus, calc, experiment) : [];
  const phase = experiment.phases[experiment.phases.length - 1];
  const resetToExperiment =
    editable && phase && outOfSync.some((r) => r.resolve === "experiment")
      ? () =>
          update({
            variationWeights: phase.variationWeights,
            coverage: phase.coverage,
          })
      : null;
  // What Attach recorded, falling back to the overrides for a calculation
  // attached before that was recorded.
  const attached = calc?.attachedTargetMDEs;
  const attachedMDEs =
    !!calc &&
    (
      experiment.decisionFrameworkSettings?.decisionFrameworkMetricOverrides ??
      []
    ).some(
      (o) =>
        o.targetMDE !== undefined &&
        (attached ? o.id in attached : o.id in calc.metrics),
    );

  return {
    experiment,
    editable,
    hasFeature,
    mutateExperiment: mutate,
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
    blockedReason,
    refresh,
    remove,
    detach,
    resetToExperiment,
  };
}
