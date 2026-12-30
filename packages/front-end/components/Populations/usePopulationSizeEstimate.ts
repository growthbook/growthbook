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

// A total outlives the draft it was calculated for, and the next draft's total.
function useCalculatedSizes(
  sizeConfig: PopulationExplorationConfig | null,
  sizeExploration: ProductAnalyticsExploration | null,
): CalculatedPopulationSize[] {
  const [results, setResults] = useState<
    {
      sizeConfig: PopulationExplorationConfig;
      sizeExploration: ProductAnalyticsExploration;
    }[]
  >([]);
  if (
    sizeConfig &&
    sizeExploration &&
    !results.some((result) => result.sizeExploration === sizeExploration)
  ) {
    setResults([
      ...results.filter((result) => !isEqual(result.sizeConfig, sizeConfig)),
      { sizeConfig, sizeExploration },
    ]);
  }
  return results.flatMap((result) => {
    const estimate = readFactTablePopulationSize(result.sizeExploration);
    return estimate.type === "estimated"
      ? [{ sizeConfig: result.sizeConfig, estimate }]
      : [];
  });
}

// Reads the cache; only calculate() can start a warehouse query.
export default function usePopulationSizeEstimate(
  requestedSizeConfig: PopulationExplorationConfig | null,
): {
  /** The total for the size query passed in. */
  estimate: PopulationSizeEstimate;
  /** Every total calculated since the preview opened, one per size query. */
  calculated: CalculatedPopulationSize[];
  calculate: (cache: CacheOption) => void;
} {
  const sizeConfig = useSameConfigWhileEqual(requestedSizeConfig);
  const { data, loading, error, refresh } = useExploration(sizeConfig);
  const calculated = useCalculatedSizes(sizeConfig, data);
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
  return { estimate, calculated, calculate };
}
