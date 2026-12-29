import type { PopulationExplorationConfig } from "shared/validators";
import useExploration from "@/enterprise/components/ProductAnalytics/useExploration";
import {
  type PopulationSizeEstimate,
  readFactTablePopulationSize,
} from "@/components/Populations/populationSizeEstimate";

// Reads the cache; only calculate() can start a warehouse query.
export default function usePopulationSizeEstimate(
  sizeConfig: PopulationExplorationConfig | null,
): {
  estimate: PopulationSizeEstimate;
  /** A run is in flight, whether or not an earlier total is still shown. */
  calculating: boolean;
  calculate: ReturnType<typeof useExploration>["refresh"];
} {
  const { data, loading, error, refresh } = useExploration(sizeConfig);
  const cached = readFactTablePopulationSize(data);
  const estimate: PopulationSizeEstimate =
    error !== null
      ? { type: "failed", message: error }
      : cached.type === "notCalculated" && loading
        ? { type: "calculating" }
        : cached;
  return { estimate, calculating: loading, calculate: refresh };
}
