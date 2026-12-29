import { omit } from "lodash";
import type {
  ExplorationConfig,
  ExplorationPopulation,
  FactTablePopulationStep,
  MetricDataset,
  PerBucketPopulationQueryInput,
  PopulationInterface,
  PopulationQueryInput,
  ProductAnalyticsDimension,
  SinceQualifiedPopulationQueryInput,
} from "shared/validators";
import {
  getFactTablePopulationRuleViolations,
  getSinglePopulationStep,
  hasPopulationSourceType,
  type PopulationRuleDatasource,
  type PopulationRuleFactTable,
} from "shared/populations";
import type {
  FactMetricInterface,
  FactMetricType,
  FactTableInterface,
} from "shared/types/fact-table";
import {
  getCappingTailState,
  isCappableFactMetric,
} from "../../validators/fact-table";

export function configHasPopulation(config: ExplorationConfig | null): boolean {
  if (config?.dataset.type !== "metric") return false;
  return config.dataset.population !== undefined;
}

// Metric types that can be combined with a population. Types not listed here
// are rejected.
const POPULATION_METRIC_TYPES = new Set<FactMetricType>(["proportion", "mean"]);

// An experiment population is previewed as members counted on the day they're
// first exposed.
export function getExperimentPreviewPopulation(
  config: ExplorationConfig,
  population: PopulationQueryInput | null,
): SinceQualifiedPopulationQueryInput | null {
  return config.dataset.type === "population" &&
    population?.membership === "sinceQualified"
    ? population
    : null;
}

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
 * Populations, so results cached then still match. `membership` follows from
 * the step, so leaving it out keeps those keys too.
 */
export function getPopulationCacheKey(
  population: PopulationQueryInput,
): object {
  if (population.membership === "sinceQualified") {
    return { ...population.cacheKey, unit: population.unit };
  }
  return omit(population, "membership");
}

export type ParsedMetricExplorationPopulation =
  | { ok: true }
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
 * Checks a saved Population against a metric exploration's request without
 * looking at its metrics, and returns the step the query runs. Run it before
 * serving cached results: the cache is keyed on the Population's steps, so a
 * Population that stopped fitting the request (another Data Source, or no
 * longer supporting the identifier type) would otherwise still be served.
 */
export function checkSavedPopulation<Step>({
  savedPopulation,
  unit,
  datasource,
}: {
  /** Callers handle a missing Population, each with its own message. */
  savedPopulation: Pick<
    SavedPopulationForExploration,
    "datasource" | "userIdTypes"
  > & { steps: Step[] };
  unit: string;
  datasource: string;
}): { ok: true; step: Step } | { ok: false; violations: string[] } {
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
  if (!savedPopulation.userIdTypes.includes(unit)) {
    return {
      ok: false,
      violations: [
        `The Population doesn't support the identifier type "${unit}".`,
      ],
    };
  }
  return { ok: true, step };
}

// A Fact Table Population is counted over its own Fact Table; a members query
// that doesn't read one can't be handed one.
export type PopulationMembersQuery =
  | {
      membership: "perBucket";
      population: PerBucketPopulationQueryInput;
      factTable: FactTableInterface;
    }
  | {
      membership: "sinceQualified";
      population: SinceQualifiedPopulationQueryInput;
    };

export function buildFactTableStepQueryInput(
  step: FactTablePopulationStep,
  unit: string,
): PerBucketPopulationQueryInput {
  return { ...step, membership: "perBucket", unit };
}

/**
 * Validates a metric exploration's Population against its saved definition
 * and the request.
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
  datasource: PopulationRuleDatasource;
  metricMap: Map<string, FactMetricInterface>;
  factTableMap: Map<string, PopulationRuleFactTable>;
}): ParsedMetricExplorationPopulation {
  const checked = checkSavedPopulation({
    savedPopulation,
    unit: population.unit,
    datasource: datasource.id,
  });
  if (!checked.ok) return checked;

  const factTableStep = hasPopulationSourceType(checked.step, "factTable")
    ? checked.step
    : null;
  const metricViolations = getExplorationPopulationViolations({
    unit: population.unit,
    factTableStep,
    isSaved: true,
    values,
    dimensions,
    metricMap,
    factTableMap,
  });
  if (metricViolations.length) {
    return { ok: false, violations: metricViolations };
  }
  // It can break after it's saved, e.g. when a Saved Filter it uses is
  // deleted. Its experiments aren't loaded here; running the query checks them.
  const ruleViolations = factTableStep
    ? getFactTablePopulationRuleViolations(
        { userIdTypes: [population.unit], steps: [factTableStep] },
        { datasource, factTables: [...factTableMap.values()] },
      )
    : [];
  return ruleViolations.length
    ? { ok: false, violations: ruleViolations }
    : { ok: true };
}

// The population applies to every metric in the request, so one incompatible
// metric rejects the request.
export function getExplorationPopulationViolations({
  unit,
  factTableStep,
  isSaved,
  values,
  dimensions,
  metricMap,
  factTableMap,
}: {
  unit: string;
  /** Null when the population's source isn't a Fact Table. */
  factTableStep: FactTablePopulationStep | null;
  /** A saved Population is a named entity; an ad-hoc one isn't. */
  isSaved: boolean;
  values: MetricDataset["values"];
  dimensions: ProductAnalyticsDimension[];
  metricMap: Map<string, FactMetricInterface>;
  factTableMap: Map<string, PopulationRuleFactTable>;
}): string[] {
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
      factTableStep
        ? "Metrics with populations can only be grouped by one date dimension."
        : "Metrics with an experiment population can only be grouped by one date dimension and by variation.",
    );
  } else if (variationDimensions.length && factTableStep) {
    violations.push(
      "Only an experiment population can be grouped by variation.",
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
    if (factTableStep) {
      if (metricFactTableId !== factTableStep.source.factTableId) {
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
  return violations;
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
