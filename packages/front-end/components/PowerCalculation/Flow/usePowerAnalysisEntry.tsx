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
  days: number | null;
  running: boolean;
  outOfSync: OutOfSyncRow[];
  // The experiment holds target MDEs this calculation set.
  attachedMDEs: boolean;
  // Why "Add Power Analysis" is disabled; null when it can be used.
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
    update,
    refresh,
    remove,
    detach,
  } = usePowerCalculation(experiment.id, { enabled: applies && hasFeature });

  if (!applies) return null;
  if (!calc && (!editable || loading)) return null;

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
  const attachedMDEs =
    !!calc &&
    (
      experiment.decisionFrameworkSettings?.decisionFrameworkMetricOverrides ??
      []
    ).some((o) => o.id in calc.metrics && o.targetMDE !== undefined);

  return {
    experiment,
    editable,
    hasFeature,
    mutateExperiment: mutate,
    calc,
    days: getDaysToPower(results),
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
