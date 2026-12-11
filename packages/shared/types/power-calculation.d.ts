import { z } from "zod";
import {
  createPowerCalculationBodyValidator,
  powerCalculationMeasuredValidator,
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
export type PowerCalculationMetricValues = z.infer<
  typeof powerCalculationMetricValuesValidator
>;
export type PowerCalculationMeasured = z.infer<
  typeof powerCalculationMeasuredValidator
>;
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

// What the routes return: the stored document plus values computed on read.
export type PowerCalculationResponse = {
  powerCalculation: PowerCalculationInterface;
  results: PowerCalculationResults | null;
  syncStatus: PowerSyncStatus | null;
};
