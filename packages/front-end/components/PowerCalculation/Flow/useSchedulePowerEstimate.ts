import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import usePowerCalculation from "@/hooks/usePowerCalculation";
import { getDaysToPower, getUsersToPower } from "./powerFlowUtils";
import { usePowerAnalysisGate } from "./usePowerAnalysisEntry";

export type SchedulePowerEstimate = {
  days: number | null;
  users: number | null;
  usersPerDay: number | null;
  targetMDEs: [number, number] | null;
};

// An estimate is only offered once every goal metric of the experiment has been measured.
export default function useSchedulePowerEstimate(
  experiment: Pick<ExperimentInterfaceStringDates, "id" | "type">,
): { offered: boolean; estimate: SchedulePowerEstimate | null } {
  const { applies, hasFeature } = usePowerAnalysisGate(experiment);
  const offered = applies && hasFeature;
  const {
    powerCalculation: calc,
    results,
    syncStatus,
  } = usePowerCalculation(experiment.id, { enabled: offered });
  if (
    !calc ||
    results?.type !== "success" ||
    syncStatus?.unmeasuredMetricIds.length
  ) {
    return { offered, estimate: null };
  }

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
