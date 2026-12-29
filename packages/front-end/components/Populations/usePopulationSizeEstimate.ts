import { useState } from "react";
import { isEqual } from "lodash";
import type { PopulationExplorationConfig } from "shared/validators";
import useExploration from "@/enterprise/components/ProductAnalytics/useExploration";
import {
  type PopulationSizeEstimate,
  readFactTablePopulationSize,
} from "@/components/Populations/populationSizeEstimate";

// A refetched Population rebuilds an equal config, which is the same query.
function useSameConfigWhileEqual(
  requestedConfig: PopulationExplorationConfig | null,
): PopulationExplorationConfig | null {
  const [config, setConfig] = useState(requestedConfig);
  if (!isEqual(config, requestedConfig)) setConfig(requestedConfig);
  return config;
}

// Reads the cache; only calculate() can start a warehouse query.
export default function usePopulationSizeEstimate(
  sizeConfig: PopulationExplorationConfig | null,
): {
  estimate: PopulationSizeEstimate;
  /** A run is in flight, whether or not an earlier total is still shown. */
  calculating: boolean;
  calculate: ReturnType<typeof useExploration>["refresh"];
} {
  const { data, loading, error, refresh } = useExploration(
    useSameConfigWhileEqual(sizeConfig),
  );
  const cached = readFactTablePopulationSize(data);
  const estimate: PopulationSizeEstimate =
    error !== null
      ? { type: "failed", message: error }
      : cached.type === "notCalculated" && loading
        ? { type: "calculating" }
        : cached;
  return { estimate, calculating: loading, calculate: refresh };
}
