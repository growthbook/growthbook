import type { PopulationExplorationConfig } from "shared/validators";
import useExploration from "@/enterprise/components/ProductAnalytics/useExploration";
import { estimateFactTablePopulationSize } from "@/components/Populations/populationSizeEstimate";

// A Fact Table Population's size, read from the exploration cache. Only
// calculate() can start a warehouse query.
export default function usePopulationSizeEstimate(
  sizeConfig: PopulationExplorationConfig | null,
) {
  const { data, loading, error, refresh } = useExploration(sizeConfig);
  return {
    estimate: estimateFactTablePopulationSize(data),
    calculating: loading,
    error,
    calculate: refresh,
  };
}
