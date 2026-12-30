import { useState } from "react";
import { isEqual } from "lodash";
import type {
  PopulationExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import useExploration from "@/enterprise/components/ProductAnalytics/useExploration";
import type { CacheOption } from "@/enterprise/components/ProductAnalytics/useExploreData";
import {
  type CalculatedPopulationSize,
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

// A total outlives the draft it was calculated for.
function useLastCalculatedSize(
  sizeConfig: PopulationExplorationConfig | null,
  sizeExploration: ProductAnalyticsExploration | null,
): CalculatedPopulationSize | null {
  const [last, setLast] = useState<{
    sizeConfig: PopulationExplorationConfig;
    sizeExploration: ProductAnalyticsExploration;
  } | null>(null);
  if (
    sizeConfig &&
    sizeExploration &&
    last?.sizeExploration !== sizeExploration
  ) {
    setLast({ sizeConfig, sizeExploration });
  }
  if (!last) return null;
  const estimate = readFactTablePopulationSize(last.sizeExploration);
  return estimate.type === "estimated"
    ? { sizeConfig: last.sizeConfig, estimate }
    : null;
}

// Reads the cache; only calculate() can start a warehouse query.
export default function usePopulationSizeEstimate(
  requestedSizeConfig: PopulationExplorationConfig | null,
): {
  /** The total for the size query passed in. */
  estimate: PopulationSizeEstimate;
  lastCalculated: CalculatedPopulationSize | null;
  calculate: (cache: CacheOption) => void;
} {
  const sizeConfig = useSameConfigWhileEqual(requestedSizeConfig);
  const { data, loading, error, refresh } = useExploration(sizeConfig);
  const lastCalculated = useLastCalculatedSize(sizeConfig, data);
  const [calculationAskedFor, setCalculationAskedFor] =
    useState<PopulationExplorationConfig | null>(null);
  const calculate = (cache: CacheOption) => {
    setCalculationAskedFor(sizeConfig);
    refresh(cache);
  };

  // A failed cache read on load is not a failed calculation.
  const calculationFailed =
    error !== null && sizeConfig !== null && calculationAskedFor === sizeConfig;
  const cached = readFactTablePopulationSize(data);
  const estimate: PopulationSizeEstimate = calculationFailed
    ? { type: "failed", message: error }
    : cached.type === "estimated"
      ? { ...cached, recalculating: loading }
      : loading
        ? { type: "calculating" }
        : cached;
  return { estimate, lastCalculated, calculate };
}
