import {
  AreaChart,
  BarChart,
  DataVizConfig,
  LineChart,
  ScatterChart,
  dimensionAxisConfiguration,
  xAxisConfiguration,
} from "shared/validators";
import { requiresXAxis, supportsDimension } from "./dataVizTypeGuards";

export function getXAxisConfig(
  config: Partial<DataVizConfig>,
): xAxisConfiguration[] {
  if (config.chartType === "pivot-table") {
    return config.xAxes || [];
  }

  if (!requiresXAxis(config)) {
    return [];
  }
  const nonPivot = config as Partial<
    BarChart | LineChart | AreaChart | ScatterChart
  >;
  if (!nonPivot.xAxis) return [];
  return [nonPivot.xAxis];
}

export function setXAxisConfig(
  config: Partial<DataVizConfig>,
  value: xAxisConfiguration | xAxisConfiguration[],
): Partial<DataVizConfig> {
  const valueArray = Array.isArray(value) ? value : [value];

  // For pivot tables, store as array
  if (config.chartType === "pivot-table") {
    return {
      ...config,
      xAxes: valueArray,
    } as Partial<DataVizConfig>;
  }

  // For other chart types, store as single object (first element)
  // If empty array, set to undefined
  return {
    ...config,
    xAxis: valueArray.length > 0 ? valueArray[0] : undefined,
  };
}

export function updateXAxisConfig(
  config: Partial<DataVizConfig>,
  updates: Partial<xAxisConfiguration>,
): Partial<DataVizConfig> {
  const configs = getXAxisConfig(config);
  const current = configs[0];
  if (!current) {
    // If no current config, create a new one with updates
    // This requires a fieldName to be valid, so we'll need to check
    if (!updates.fieldName) {
      return config;
    }
    return setXAxisConfig(config, {
      fieldName: updates.fieldName,
      type: updates.type || "string",
      sort: updates.sort || "none",
      dateAggregationUnit: updates.dateAggregationUnit,
    });
  }

  // Merge updates into current config
  const updated: xAxisConfiguration = {
    ...current,
    ...updates,
  };

  return setXAxisConfig(config, updated);
}

// Not all chart types support stacked dimensions, so this function ensures only bar and area can have a "stacked" display
export function normalizeDimensionsForChartType(
  config: Partial<DataVizConfig>,
): Partial<DataVizConfig> {
  if (supportsDimension(config)) {
    // No need to normalize if there are no dimensions
    if (!config.dimension) {
      return config;
    }

    // If display is stacked, and chart type isn't bar or area, we need to reset the display to grouped
    const needsNormalization =
      (config.dimension as dimensionAxisConfiguration[]).some(
        (dim) => dim.display === "stacked",
      ) &&
      config.chartType !== "bar" &&
      config.chartType !== "area";

    if (!needsNormalization) {
      return config;
    }

    // Set display to grouped for all dimensions
    const normalizedDimensions = config.dimension.map((dim) => ({
      ...dim,
      display: "grouped" as const,
    }));

    return {
      ...config,
      dimension: normalizedDimensions,
    } as Partial<DataVizConfig>;
  } else {
    return {
      ...config,
      dimension: undefined,
    } as Partial<DataVizConfig>;
  }
}

function compareLabels(a: string, b: string): number {
  return (
    a.localeCompare(b, undefined, { numeric: true }) ||
    (a < b ? -1 : a > b ? 1 : 0)
  );
}

export function pickDimensionValues(
  sizes: { dimensionValue: string; value: number }[],
  maxValues: number,
): { values: string[]; allValues: string[]; hasOther: boolean } {
  const bySize = [...sizes]
    .sort((a, b) => b.value - a.value)
    .map(({ dimensionValue }) => dimensionValue);
  const hasOther = bySize.length > maxValues + 1;
  const kept = hasOther ? bySize.slice(0, maxValues) : bySize;
  return {
    values: [...kept].sort(compareLabels),
    allValues: [...bySize].sort(compareLabels),
    hasOther,
  };
}

// Counted among every label, not just the kept ones, so a label keeps its
// color when another measure keeps a different set; "(other)" goes last.
export function getDimensionColorIndex(
  combination: string[],
  allValuesByDimension: string[][],
): number {
  return combination.reduce((index, value, i) => {
    const allValues = allValuesByDimension[i] ?? [];
    const position = allValues.indexOf(value);
    return (
      index * (allValues.length + 1) +
      (position === -1 ? allValues.length : position)
    );
  }, 0);
}
