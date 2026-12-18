import type {
  ExperimentExposurePopulationSource,
  ExplorationConfig,
  ExplorationPopulation,
  MetricDataset,
  PopulationInterface,
  ProductAnalyticsDimension,
  ResolvedExplorationPopulation,
  ResolvedFactTablePopulation,
  SavedPopulationStep,
} from "shared/validators";
import {
  getPopulationRuleViolations,
  getSinglePopulationStep,
  isFactTablePopulationStep,
  type PopulationRuleFactTable,
} from "shared/populations";
import type {
  FactMetricInterface,
  FactMetricType,
} from "shared/types/fact-table";
import {
  getCappingTailState,
  isCappableFactMetric,
} from "../../validators/fact-table";
import { isExperimentExposurePopulation } from "../../validators/product-analytics";

export function configHasPopulation(config: ExplorationConfig | null): boolean {
  if (config?.dataset.type !== "metric") return false;
  return config.dataset.population !== undefined;
}

// Metric types that can be combined with a population. Types not listed here
// are rejected.
const POPULATION_METRIC_TYPES = new Set<FactMetricType>(["proportion", "mean"]);

/** Why a metric can't be combined with any Population. */
export type PopulationIneligibilityReason = "metricType" | "percentileCap";

/**
 * Why a metric can't be combined with a given Population, including reasons
 * why it can't be combined with any Population, or because of an incompatible Fact Table.
 */
export type PopulationIncompatibilityReason =
  | PopulationIneligibilityReason
  | "factTable";

/** The parts of a metric's definition that decide whether any Population can use it. */
type PopulationEligibilityFields = Pick<
  FactMetricInterface,
  "metricType" | "cappingSettings" | "lowerCappingSettings"
>;

/**
 * Why a metric can't be combined with any Population, or null if it can. It
 * reads only the metric's definition, so it can run before a Population is
 * chosen. Percentile caps are computed over every unit's rows, not just the
 * Population's members, so they would clip members' values at the wrong cap.
 */
export function getPopulationIneligibility(
  metric: PopulationEligibilityFields,
): PopulationIneligibilityReason | null {
  if (!POPULATION_METRIC_TYPES.has(metric.metricType)) return "metricType";
  const appliesPercentileCap =
    // Proportions never apply caps, but ones saved before capping was
    // validated (#5601) can still carry percentile settings, which mustn't
    // block them.
    isCappableFactMetric(metric.metricType) &&
    getCappingTailState(metric.cappingSettings, metric.lowerCappingSettings)
      .usesPercentile;
  if (appliesPercentileCap) return "percentileCap";
  return null;
}

export function isPopulationEligible(
  metric: PopulationEligibilityFields,
): boolean {
  return getPopulationIneligibility(metric) === null;
}

/**
 * Why a metric can't be combined with the Population that reads from
 * `populationFactTableId`, or null if it can: it must be eligible for any
 * Population and share this one's Fact Table.
 */
export function getPopulationIncompatibility(
  metric: FactMetricInterface,
  populationFactTableId: string,
): PopulationIncompatibilityReason | null {
  const ineligibility = getPopulationIneligibility(metric);
  if (ineligibility !== null) return ineligibility;
  const sharesFactTable =
    getPopulationMetricFactTableId(metric) === populationFactTableId;
  return sharesFactTable ? null : "factTable";
}

/**
 * The Fact Table a metric's events come from, which a Population on the
 * metric must share. Null for funnel and compound metrics, which have no
 * numerator.
 */
export function getPopulationMetricFactTableId(
  metric: FactMetricInterface,
): string | null {
  return metric.numerator?.factTableId ?? null;
}

/**
 * A metric exploration's population as it appears in the results cache key.
 * A Fact Table population is keyed on its whole step, so a field added to it
 * changes the key. Every step field changes the query; a render-only one would
 * be omitted here, like metric values' are. That key reads the same as the
 * inline definition explorations sent before they referenced saved
 * Populations, so results cached then still match.
 */
export function getPopulationCacheKey(
  population: ResolvedExplorationPopulation,
): object {
  if (isExperimentExposurePopulation(population)) {
    return { ...population.cacheKey, unit: population.unit };
  }
  return population;
}

/**
 * A saved Population's single step, counted by the chosen unit. A fact table
 * step is ready to query; an experiment exposure step is resolved on the
 * server, against its experiment.
 */
export type SavedExplorationPopulationStep = SavedPopulationStep & {
  unit: string;
};

export type ParsedMetricExplorationPopulation =
  | { ok: true; population: SavedExplorationPopulationStep }
  | {
      ok: false;
      /** Every problem at once, so an editor can show them together. */
      violations: string[];
    };

type SavedPopulationForExploration = Pick<
  PopulationInterface,
  "datasource" | "userIdTypes" | "steps"
>;

/**
 * Checks a metric exploration's saved Population against the request without
 * looking at its metrics, and returns the step the query is built from. Run it
 * before serving cached results: the cache is keyed on the Population's steps,
 * so a Population that stopped fitting the request (another Data Source, or no
 * longer supporting the identifier type) would otherwise still be served.
 */
export function resolveSavedPopulation({
  population,
  savedPopulation,
  datasource,
}: {
  population: Pick<ExplorationPopulation, "unit">;
  /** Callers handle a missing Population, each with its own message. */
  savedPopulation: SavedPopulationForExploration;
  datasource: string;
}): ParsedMetricExplorationPopulation {
  if (savedPopulation.datasource !== datasource) {
    return {
      ok: false,
      violations: [
        "The Population must use the same Data Source as the metrics.",
      ],
    };
  }
  const step = getSinglePopulationStep(savedPopulation);
  if (!step) {
    return {
      ok: false,
      violations: [
        "Only Populations with a single step can be combined with metrics.",
      ],
    };
  }
  if (!savedPopulation.userIdTypes.includes(population.unit)) {
    return {
      ok: false,
      violations: [
        `The Population doesn't support the identifier type "${population.unit}".`,
      ],
    };
  }
  return { ok: true, population: { ...step, unit: population.unit } };
}

/**
 * Validates a metric exploration's Population against its saved definition
 * and the request, and returns the definition the query runs.
 */
export function parseMetricExplorationPopulation({
  population,
  savedPopulation,
  values,
  dimensions,
  datasource,
  metricMap,
  factTableMap,
}: {
  population: Pick<ExplorationPopulation, "unit">;
  /** Callers handle a missing Population, each with its own message. */
  savedPopulation: SavedPopulationForExploration;
  values: MetricDataset["values"];
  dimensions: ProductAnalyticsDimension[];
  datasource: string;
  metricMap: Map<string, FactMetricInterface>;
  factTableMap: Map<string, PopulationRuleFactTable>;
}): ParsedMetricExplorationPopulation {
  const resolvedPopulation = resolveSavedPopulation({
    population,
    savedPopulation,
    datasource,
  });
  if (!resolvedPopulation.ok) return resolvedPopulation;

  const violations = getExplorationPopulationViolations({
    population: resolvedPopulation.population,
    isSaved: true,
    values,
    dimensions,
    datasource,
    metricMap,
    factTableMap,
  });
  return violations.length ? { ok: false, violations } : resolvedPopulation;
}

/** As much of a population as checking a request's metrics against it needs. */
type PopulationForMetrics =
  | ResolvedFactTablePopulation
  | { unit: string; source: Pick<ExperimentExposurePopulationSource, "type"> };

// The population applies to every metric in the request, so one incompatible
// metric rejects the request.
export function getExplorationPopulationViolations({
  population,
  isSaved,
  values,
  dimensions,
  datasource,
  metricMap,
  factTableMap,
}: {
  population: PopulationForMetrics;
  /** A saved Population rather than one defined on the exploration. */
  isSaved: boolean;
  values: MetricDataset["values"];
  dimensions: ProductAnalyticsDimension[];
  datasource: string;
  metricMap: Map<string, FactMetricInterface>;
  factTableMap: Map<string, PopulationRuleFactTable>;
}): string[] {
  const { unit } = population;
  const factTablePopulation = isFactTablePopulationStep(population)
    ? population
    : null;
  // A saved Population is a named entity; an ad-hoc one isn't.
  const noun = isSaved ? "Population" : "population";

  const violations: string[] = [];
  if (values.some((value) => value.draftMetric)) {
    violations.push("Metrics with populations require a saved metric.");
  }
  // A variation is a member's own attribute, so each one has its own member
  // count. A fact table column has none: summed shares of a population are
  // meaningless.
  const variationDimensions = dimensions.filter(
    (d) => d.dimensionType === "experimentVariation",
  );
  const otherDimensions = dimensions.filter(
    (d) => d.dimensionType !== "experimentVariation",
  );
  if (
    otherDimensions.length > 1 ||
    otherDimensions.some((d) => d.dimensionType !== "date") ||
    variationDimensions.length > 1
  ) {
    violations.push(
      factTablePopulation
        ? "Metrics with populations can only be grouped by one date dimension."
        : "Metrics with an experiment population can only be grouped by one date dimension and by variation.",
    );
  } else if (variationDimensions.length && factTablePopulation) {
    violations.push(
      `Only a ${noun} defined by an experiment can be grouped by variation.`,
    );
  }
  for (const value of values) {
    const metric = metricMap.get(value.metricId);
    if (!metric) {
      violations.push(`Metric ${value.metricId} not found.`);
      continue;
    }
    // A metric no population can use has to be replaced, so nothing else
    // about it is worth checking.
    const ineligibility = getPopulationIneligibility(metric);
    if (ineligibility === "metricType") {
      violations.push(
        `Metric "${metric.name}" can't be combined with a ${noun}. Populations currently support only proportion and mean metrics, and the ${noun} applies to every metric in the request.`,
      );
      continue;
    }
    if (ineligibility === "percentileCap") {
      violations.push(
        `Metric "${metric.name}" can't be combined with a ${noun} because it uses percentile capping, which is computed across all units rather than the ${noun}'s members.`,
      );
      continue;
    }
    const metricFactTableId = getPopulationMetricFactTableId(metric);
    if (factTablePopulation) {
      if (metricFactTableId !== factTablePopulation.source.factTableId) {
        violations.push(
          `Metric "${metric.name}" must use the same Fact Table as the Population.`,
        );
      }
    } else {
      // The metric's Fact Table is joined to the members on the identifier
      // type, so it only has to support that type.
      const factTable = metricFactTableId
        ? factTableMap.get(metricFactTableId)
        : undefined;
      if (factTable && !factTable.userIdTypes.includes(unit)) {
        violations.push(
          `Metric "${metric.name}" is on a Fact Table that doesn't support the identifier type "${unit}".`,
        );
      }
    }
    if (value.unit !== unit) {
      violations.push(
        `Metric "${metric.name}" must use the population's identifier type "${unit}".`,
      );
    }
  }
  if (!values.length) {
    violations.push("Populations require at least one metric.");
  }
  // Check the Population's own rules only once the metrics fit it.
  if (violations.length || !factTablePopulation) return violations;

  return getPopulationRuleViolations({
    datasource,
    userIdTypes: [unit],
    steps: [factTablePopulation],
    factTables: [...factTableMap.values()],
  });
}

/**
 * Result rows with each variation key replaced by the variation's name. Names
 * two variations share get their key appended, so they stay separate series.
 */
export function nameVariationDimensionValues<
  Row extends { dimensions: (string | null)[] },
>(
  dimensions: ProductAnalyticsDimension[],
  rows: Row[],
  variations: { key: string; name: string }[],
): Row[] {
  const index = dimensions.findIndex(
    (d) => d.dimensionType === "experimentVariation",
  );
  if (index === -1) return rows;
  const nameCounts = new Map<string, number>();
  variations.forEach(({ name }) =>
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1),
  );
  const labels = new Map(
    variations.map(({ key, name }) => [
      key,
      nameCounts.get(name) === 1 ? name : `${name} (${key})`,
    ]),
  );
  return rows.map((row) => {
    const key = row.dimensions[index];
    const label = key === null ? undefined : labels.get(key);
    if (label === undefined) return row;
    const named = [...row.dimensions];
    named[index] = label;
    return { ...row, dimensions: named };
  });
}
