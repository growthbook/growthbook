import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import usePowerCalculation from "@/hooks/usePowerCalculation";
import { getDaysToPower, getUsersToPower } from "./powerFlowUtils";
import { usePowerAnalysisGate } from "./usePowerAnalysisEntry";

export type SchedulePowerEstimate = {
  // Days to power every goal metric; null past the analysis's horizon.
  days: number | null;
  users: number | null;
  usersPerDay: number | null;
  // Smallest and largest target MDE across the goal metrics.
  targetMDEs: [number, number] | null;
};

/**
 * What the experiment's power analysis estimates, for the schedule to show
 * beside its own fields. `offered` is false where power analysis isn't
 * available at all; `estimate` is null until an analysis has a result.
 */
export default function useSchedulePowerEstimate(
  experiment: Pick<ExperimentInterfaceStringDates, "id" | "type">,
): { offered: boolean; estimate: SchedulePowerEstimate | null } {
  const { applies, hasFeature } = usePowerAnalysisGate(experiment);
  const offered = applies && hasFeature;
  const { powerCalculation: calc, results } = usePowerCalculation(
    experiment.id,
    { enabled: offered },
  );
  if (!calc || results?.type !== "success") return { offered, estimate: null };

  const days = getDaysToPower(results);
  const users = getUsersToPower(results);
  const mdes = Object.values(calc.metrics).map((m) => m.effectSize);
  return {
    offered,
    estimate: {
      days,
      users,
      usersPerDay: days && users !== null ? users / days : null,
      targetMDEs: mdes.length ? [Math.min(...mdes), Math.max(...mdes)] : null,
    },
  };
}
