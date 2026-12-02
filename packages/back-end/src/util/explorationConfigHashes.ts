import md5 from "md5";
import type { ExplorationConfig, PopulationInterface } from "shared/validators";
import { omitRenderOnlyFields } from "shared/validators";
import {
  calculateProductAnalyticsDateRange,
  getDateGranularity,
  getPopulationCacheKey,
} from "shared/enterprise";
import { journeyFamilyIdentity } from "shared/journeys";

/** What a metric dataset's `population` is keyed on in the results cache. */
export type ExplorationPopulationCacheSource =
  | Pick<PopulationInterface, "steps">
  | { cacheKey: object };

/**
 * `populationSource` is the saved Population behind a metric dataset's
 * `population`, or the resolved cache key of an ad-hoc one. Required when the
 * config has a population: the cache is keyed on its definition, so edits to it
 * invalidate cached results and Populations with the same definition share
 * them. `metricDefinitions` maps each saved metric id to its
 * `EXPLORATION_METRIC_QUERY_FIELDS`, so only query edits invalidate.
 */
export function getExplorationConfigHashes(
  config: ExplorationConfig,
  populationSource: ExplorationPopulationCacheSource | null = null,
  metricDefinitions: Map<string, object> | null = null,
) {
  const dataset = config.dataset;
  if (!dataset) return null;

  let populationKey: object | null = null;
  if (dataset.type === "metric" && dataset.population) {
    if (!populationSource) {
      throw new Error("The exploration's population is required");
    }
    populationKey =
      "cacheKey" in populationSource
        ? { ...populationSource.cacheKey, unit: dataset.population.unit }
        : getPopulationCacheKey(populationSource, dataset.population.unit);
  }

  const dateRange = calculateProductAnalyticsDateRange(config.dateRange);

  const dimensions = config.dimensions.map((dimension) => {
    if (dimension.dimensionType === "date") {
      // Evaluate "auto" granularity for higher cache hit rates
      return {
        ...dimension,
        dateGranularity: getDateGranularity(
          dimension.dateGranularity,
          dateRange,
        ),
      };
    }
    return dimension;
  });

  // General settings hash
  const generalSettingsHash = md5(
    JSON.stringify({
      type: config.type,
      datasource: config.datasource,
      dimensions: dimensions,
      factTableId: dataset.type === "fact_table" ? dataset.factTableId : null,
      table: dataset.type === "data_source" ? dataset.table : null,
      path: dataset.type === "data_source" ? dataset.path : null,
      sql: dataset.type === "sql" ? dataset.sql : null,
      rawTable: config.chartType === "rawTable",
      ...(populationKey ? { population: populationKey } : {}),
      timestampColumn:
        dataset.type === "data_source" || dataset.type === "sql"
          ? dataset.timestampColumn
          : null,
      // Funnel-specific keys: unit and concurrency window affect query
      // results but live at the dataset level rather than per-step.
      funnelUnit: dataset.type === "funnel" ? dataset.unit : null,
      funnelConcurrencyWindowSeconds:
        dataset.type === "funnel"
          ? (dataset.concurrencyWindowSeconds ?? 0)
          : null,
      // Omitted (not null) for other types so pre-existing cache hashes
      // stay valid.
      ...(dataset.type === "journey"
        ? { journeyFamily: journeyFamilyIdentity(dataset) }
        : {}),
    }),
  );

  // Value hashes. Funnels treat the whole steps array as one logical
  // "value" (decision in the funnels plan): a single hash invalidates
  // the cache on any step change. Per-step incremental refresh is a
  // future optimization.
  const valueHashes =
    dataset.type === "funnel"
      ? [md5(JSON.stringify(dataset.steps))]
      : dataset.type === "journey"
        ? [md5("journey")]
        : config.chartType === "rawTable"
          ? []
          : dataset.values.map((value) => {
              const metric =
                "metricId" in value
                  ? metricDefinitions?.get(value.metricId)
                  : undefined;
              return md5(
                JSON.stringify({
                  ...omitRenderOnlyFields(value),
                  ...(metric ? { metric } : {}),
                }),
              );
            });

  return {
    generalSettingsHash,
    valueHashes,
  };
}
