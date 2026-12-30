import { z } from "zod";
import {
  createPowerCalculationBodyValidator,
  powerCalculationMetricInputValidator,
  powerCalculationMetricValidator,
  powerCalculationMetricValuesValidator,
  powerCalculationOverridesInputValidator,
  powerCalculationOverridesValidator,
  powerCalculationPopulationValidator,
  powerCalculationValidator,
  updatePowerCalculationBodyValidator,
} from "shared/validators";
import type { PowerCalculationResults, PowerSyncStatus } from "shared/power";

export type PowerCalculationInterface = z.infer<
  typeof powerCalculationValidator
>;
export type PowerCalculationPopulation = z.infer<
  typeof powerCalculationPopulationValidator
>;
export type PowerCalculationMetric = z.infer<
  typeof powerCalculationMetricValidator
>;
export type PowerCalculationMetricInput = z.infer<
  typeof powerCalculationMetricInputValidator
>;
export type PowerCalculationMetricValues = z.infer<
  typeof powerCalculationMetricValuesValidator
>;
export type PowerCalculationMeasured = {
  usersPerWeek: number;
  // A metric the queries returned nothing usable for has no entry
  metrics: Record<string, PowerCalculationMetricValues>;
};
export type PowerCalculationRunState = {
  status: "running" | "success" | "error";
  error?: string;
  measured?: PowerCalculationMeasured;
};
export type PowerCalculationWithRun = PowerCalculationInterface &
  PowerCalculationRunState;
export type PowerCalculationOverrides = z.infer<
  typeof powerCalculationOverridesValidator
>;
export type PowerCalculationOverridesInput = z.infer<
  typeof powerCalculationOverridesInputValidator
>;
export type CreatePowerCalculationBody = z.infer<
  typeof createPowerCalculationBodyValidator
>;
export type UpdatePowerCalculationBody = z.infer<
  typeof updatePowerCalculationBodyValidator
>;

// Each reason is null when the caller may take that kind of action
export type PowerCalculationAccess = {
  // Any change, including removing the analysis
  editBlockedReason: string | null;
  // Creating, changing or running the analysis
  calculateBlockedReason: string | null;
  queriesBlockedReason: string | null;
  removeBlockedReason: string | null;
};

export type PowerCalculationResponse = {
  powerCalculation: PowerCalculationWithRun;
  results: PowerCalculationResults | null;
  syncStatus: PowerSyncStatus | null;
  access: PowerCalculationAccess;
};

export type ExperimentPowerCalculationResponse =
  | PowerCalculationResponse
  | {
      powerCalculation: null;
      results: null;
      syncStatus: null;
      access: PowerCalculationAccess;
    };
