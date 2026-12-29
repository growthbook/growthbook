import { useMemo } from "react";
import type { ExplorationRenderOpts } from "shared/enterprise";
import type { ExplorationConfig } from "shared/validators";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useCurrency } from "@/hooks/useCurrency";
import {
  getExplorerValueFormats,
  type ExplorerValueFormats,
} from "@/enterprise/components/ProductAnalytics/valueFormat";

/**
 * The format of each dataset value's numbers and the currency to show amounts
 * in, so the chart and the table format a value the same way.
 */
export function useExplorerValueFormats(
  config: ExplorationConfig | null,
  renderOpts: ExplorationRenderOpts,
): { valueFormats: ExplorerValueFormats[]; displayCurrency: string } {
  const { getFactMetricById, getFactTableById } = useDefinitions();
  const displayCurrency = useCurrency();
  const valueFormats = useMemo(
    () =>
      getExplorerValueFormats(
        config,
        renderOpts,
        getFactMetricById,
        getFactTableById,
      ),
    [config, renderOpts, getFactMetricById, getFactTableById],
  );
  return { valueFormats, displayCurrency };
}
