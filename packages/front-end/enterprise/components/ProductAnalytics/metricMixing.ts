import { partition } from "lodash";
import type {
  FactMetricInterface,
  FactTableDefinition,
} from "shared/types/fact-table";
import type {
  ExplorationPopulation,
  MetricDataset,
  MetricValue,
  PopulationInterface,
  ProductAnalyticsDimension,
} from "shared/validators";
import {
  getChosenUnits,
  getExplorationPopulationViolations,
  getMetricIdentifierTypes,
  getPopulationIncompatibility,
  getPopulationIneligibility,
  getPopulationMetricFactTableId,
  isPopulationEligible,
  metricSupportsUnitSelection,
  parseMetricExplorationPopulation,
  resolveSavedPopulation,
} from "shared/enterprise";
import {
  isFactTablePopulationStep,
  type PopulationRuleFactTable,
} from "shared/populations";
import {
  type ExperimentAssignment,
  findExperimentExposureQuery,
  getExposureQueryIdentifierTypes,
  isProjectListValidForProject,
} from "shared/util";
import type { DataSourceInterfaceWithParams } from "shared/types/datasource";
import type { GroupedValue, SingleValue } from "@/components/Forms/SelectField";
import { metricTypeLabel } from "@/components/Metrics/FactMetricTypeDisplayName";

/**
 * Why a metric can't join a chart whose Population reads from
 * `populationFactTable`, or null if it can. Populations only support
 * proportion and mean metrics on their own Fact Table. The reason names the
 * metric's type as the type picker does, or the Fact Table to pick from.
 * `populationFactTable` is null for an experiment population, saved or
 * ad-hoc, which isn't tied to a Fact Table.
 */
export function getPopulationConflict(
  metric: FactMetricInterface,
  populationFactTable: { id: string; name: string | null } | null,
  getFactTableById: (id: string) => FactTableDefinition | null,
): string | null {
  const name = populationFactTable?.name ?? null;
  const incompatibility = populationFactTable
    ? getPopulationIncompatibility(metric, populationFactTable.id)
    : getPopulationIneligibility(metric);
  switch (incompatibility) {
    case null:
      return null;
    case "metricType":
      return `${metricTypeLabel(metric, getFactTableById)} metrics can't be combined with a Population.`;
    case "percentileCap":
      return "Metrics with percentile capping can't be combined with a Population. Use an absolute cap or no cap instead.";
    case "factTable":
      return name
        ? `Charts with this Population only support metrics on the ${name} Fact Table.`
        : "This metric doesn't use the Population's Fact Table.";
    default: {
      const unhandled: never = incompatibility;
      throw new Error(`Unhandled Population incompatibility: ${unhandled}`);
    }
  }
}

/** Why a metric can't join a chart locked to `lockedUnit`, or null if it can. */
export function getUnitConflict(
  metric: FactMetricInterface,
  lockedUnit: string | null,
  getFactTableById: (id: string) => FactTableDefinition | null,
): string | null {
  if (!lockedUnit || !metricSupportsUnitSelection(metric)) return null;
  if (getMetricIdentifierTypes(metric, getFactTableById).includes(lockedUnit))
    return null;
  return `This metric's Fact Table has no ${lockedUnit} identifier type. Change Counted by to use it.`;
}

/** The chart-level unit of a metric dataset, read across its values. */
export type MetricValuesUnitState = {
  /** The unit every unit-selectable value uses; null when mixed or unset. */
  unit: string | null;
  /** Values use more than one unit, e.g. a config saved before the single picker. */
  isMixed: boolean;
  /** Units offered by every metric that supports unit selection, in the first metric's order. */
  options: string[];
};

/**
 * Reads the chart-level unit from the metric values whose unit can be chosen
 * (see `getChosenUnits`), and the units the picker can offer.
 */
export function getMetricValuesUnitState(
  values: MetricValue[],
  getFactMetricById: (id: string) => FactMetricInterface | null,
  getFactTableById: (id: string) => FactTableDefinition | null,
): MetricValuesUnitState {
  const unitsOfferedByEachMetric = values.flatMap((value) => {
    const metric = getFactMetricById(value.metricId);
    if (!metric || !metricSupportsUnitSelection(metric)) return [];
    return [getMetricIdentifierTypes(metric, getFactTableById)];
  });
  const [firstMetricUnits = [], ...otherMetricsUnits] =
    unitsOfferedByEachMetric;
  const unitsEveryMetricOffers = firstMetricUnits.filter((unit) =>
    otherMetricsUnits.every((units) => units.includes(unit)),
  );

  const chosenUnits = getChosenUnits(values, getFactMetricById);
  return {
    unit: chosenUnits.length === 1 ? chosenUnits[0] : null,
    isMixed: chosenUnits.length > 1,
    options: unitsEveryMetricOffers,
  };
}

/** Sets `unit` on every metric value whose unit can be chosen. */
export function setMetricValuesUnit(
  values: MetricValue[],
  unit: string,
  getFactMetricById: (id: string) => FactMetricInterface | null,
): MetricValue[] {
  return values.map((value) =>
    metricSupportsUnitSelection(getFactMetricById(value.metricId))
      ? { ...value, unit }
      : value,
  );
}

/** What the chart's Identifier type picker shows. */
export type UnitPicker = {
  value: string | null;
  placeholder: string;
  options: string[];
  /** Why the picker is disabled, shown beneath it; null when it's enabled. */
  disabledReason: string | null;
};

/** The Identifier type picker for a metric chart, or null when no metric's unit can be chosen. */
export function getUnitPicker(
  values: MetricValue[],
  { unit, isMixed, options }: MetricValuesUnitState,
  getFactMetricById: (id: string) => FactMetricInterface | null,
): UnitPicker | null {
  const someMetricSupportsUnitSelection = values.some((value) =>
    metricSupportsUnitSelection(getFactMetricById(value.metricId)),
  );
  if (!someMetricSupportsUnitSelection) return null;

  return {
    value: unit,
    placeholder: isMixed
      ? "Mixed identifier types"
      : "Select identifier type...",
    options,
    disabledReason: options.length
      ? null
      : "These metrics' Fact Tables share no identifier type. Remove or change a metric to pick one.",
  };
}

/**
 * The unit a metric card shows as read-only text. Only charts saved with mixed
 * units show one, since the picker can't display a single value for them.
 */
export function getReadOnlyUnit(
  value: MetricValue,
  unitsAreMixed: boolean,
  getFactMetricById: (id: string) => FactMetricInterface | null,
): string | null {
  if (!unitsAreMixed) return null;
  return metricSupportsUnitSelection(getFactMetricById(value.metricId))
    ? value.unit
    : null;
}

/**
 * The Fact Table a Population must read from to be combined with these
 * metrics, or null when they can't take one. Populations only support
 * proportion and uncapped-by-percentile mean metrics, and every metric must
 * share the Population's Fact Table. Empty slots and metrics that haven't
 * loaded yet are skipped, so they don't hide the picker; null when no loaded
 * metric is left.
 */
export function getPopulationFactTableId(
  values: MetricValue[],
  getFactMetricById: (id: string) => FactMetricInterface | null,
): string | null {
  let sharedFactTableId: string | null = null;
  for (const value of values) {
    if (!value.metricId) continue;
    const metric = getFactMetricById(value.metricId);
    // Unknown until it loads, which isn't the same as incompatible.
    if (!metric) continue;
    if (!isPopulationEligible(metric)) return null;
    const factTableId = getPopulationMetricFactTableId(metric);
    if (sharedFactTableId === null) {
      sharedFactTableId = factTableId;
    } else if (factTableId !== sharedFactTableId) {
      return null;
    }
  }
  return sharedFactTableId;
}

/**
 * Whether any metric is chosen and loaded. Until one is, a population can be
 * picked first and nothing limits which.
 */
export function hasLoadedMetric(
  values: MetricValue[],
  getFactMetricById: (id: string) => FactMetricInterface | null,
): boolean {
  return values.some(
    (value) => !!value.metricId && getFactMetricById(value.metricId) !== null,
  );
}

/**
 * The identifier types an experiment population can count by on a Data
 * Source: those of its experiment assignment queries, in their order.
 */
export function getExperimentPopulationIdentifierTypes(
  datasource: Pick<DataSourceInterfaceWithParams, "settings"> | null,
): string[] {
  return [
    ...new Set(
      (datasource?.settings?.queries?.exposure ?? []).flatMap((query) =>
        getExposureQueryIdentifierTypes(query),
      ),
    ),
  ];
}

/**
 * The identifier types one experiment's population can be counted by: those
 * of its assignment query. Empty when the query is no longer on the Data
 * Source.
 */
export function getExperimentIdentifierTypes(
  experiment: ExperimentAssignment,
  datasource: Pick<DataSourceInterfaceWithParams, "settings"> | null,
): string[] {
  const query = findExperimentExposureQuery(datasource, experiment);
  return query ? getExposureQueryIdentifierTypes(query) : [];
}

/**
 * Whether an experiment's users can be a metric chart's population: it reads
 * from the chart's Data Source, has run, and its assignment query has one of
 * the identifier types the chart can count by. `units` is null before any
 * metric is chosen, when the experiment picked supplies the identifier type.
 */
export function experimentFitsPopulationChart(
  experiment: ExperimentAssignment & {
    datasource: string;
    phases: unknown[];
  },
  chart: {
    datasourceId: string;
    datasource: Pick<DataSourceInterfaceWithParams, "settings"> | null;
    units: string[] | null;
  },
): boolean {
  if (experiment.datasource !== chart.datasourceId) return false;
  if (!experiment.phases.length) return false;
  const types = getExperimentIdentifierTypes(experiment, chart.datasource);
  const units = chart.units;
  return units === null
    ? types.length > 0
    : types.some((type) => units.includes(type));
}

/**
 * Whether these metrics can take an experiment population, saved or ad-hoc: at
 * least one has loaded and every loaded one is a type Populations support.
 * Unlike a Population that reads a Fact Table, they don't have to share one.
 */
export function metricsCanTakeExperimentPopulation(
  values: MetricValue[],
  getFactMetricById: (id: string) => FactMetricInterface | null,
): boolean {
  const metrics = values
    .map((value) => (value.metricId ? getFactMetricById(value.metricId) : null))
    .filter((metric): metric is FactMetricInterface => metric !== null);
  return metrics.length > 0 && metrics.every(isPopulationEligible);
}

/**
 * Why a metric chart's ad-hoc experiment population can't be used, for the
 * editor. Values without a metric chosen yet are skipped.
 */
export function getMetricChartExperimentPopulationViolations({
  unit,
  values,
  dimensions,
  datasource,
  getFactMetricById,
  factTables,
}: {
  unit: string;
  values: MetricDataset["values"];
  dimensions: ProductAnalyticsDimension[];
  datasource: string;
  getFactMetricById: (id: string) => FactMetricInterface | null;
  factTables: PopulationRuleFactTable[];
}): string[] {
  const chosenValues = values.filter((value) => value.metricId);
  if (!chosenValues.length) return [];
  const metricMap = new Map<string, FactMetricInterface>();
  for (const value of chosenValues) {
    const metric = getFactMetricById(value.metricId);
    if (metric) metricMap.set(metric.id, metric);
  }
  return getExplorationPopulationViolations({
    population: { unit, source: { type: "experimentExposure" } },
    isSaved: false,
    // Metrics that haven't loaded yet aren't known to be missing.
    values: chosenValues.filter((value) => metricMap.has(value.metricId)),
    dimensions,
    datasource,
    metricMap,
    factTableMap: new Map(factTables.map((table) => [table.id, table])),
  });
}

/**
 * Whether a saved Population can be offered for a metric chart: it's in the
 * current Project, the query would accept it (`resolveSavedPopulation`: the
 * chart's Data Source, a single step, the chart's identifier type, or any
 * when none is chosen yet), and its step reads from the metrics' shared Fact
 * Table or, for an experiment's exposures, the metrics can take an experiment
 * population. Before any metric is chosen (`noMetrics`), every step fits.
 */
export function populationFitsMetricChart(
  candidate: Pick<
    PopulationInterface,
    "id" | "projects" | "datasource" | "userIdTypes" | "steps"
  >,
  chart: {
    project: string;
    datasource: string;
    /** The metrics' shared Fact Table; null when they don't share one. */
    factTableId: string | null;
    /** `metricsCanTakeExperimentPopulation` for the chart's metrics. */
    canTakeExperimentPopulation: boolean;
    /** No metric is chosen yet, so nothing limits the Population's step. */
    noMetrics?: boolean;
    unit: string | null;
  },
): boolean {
  if (!isProjectListValidForProject(candidate.projects, chart.project)) {
    return false;
  }
  const units = chart.unit ? [chart.unit] : candidate.userIdTypes;
  return units.some((unit) => {
    const resolved = resolveSavedPopulation({
      population: { unit },
      savedPopulation: candidate,
      datasource: chart.datasource,
    });
    if (!resolved.ok) return false;
    if (chart.noMetrics) return true;
    return isFactTablePopulationStep(resolved.population)
      ? resolved.population.source.factTableId === chart.factTableId
      : chart.canTakeExperimentPopulation;
  });
}

/**
 * Why a metric chart's Population can't be used, for the editor. Values
 * without a metric chosen yet are skipped.
 */
export function getMetricChartPopulationViolations({
  population,
  savedPopulation,
  values,
  dimensions,
  datasource,
  getFactMetricById,
  factTables,
}: {
  population: ExplorationPopulation;
  /** Null when the saved Population was deleted or can't be read. */
  savedPopulation: Pick<
    PopulationInterface,
    "datasource" | "userIdTypes" | "steps"
  > | null;
  values: MetricDataset["values"];
  dimensions: ProductAnalyticsDimension[];
  datasource: string;
  getFactMetricById: (id: string) => FactMetricInterface | null;
  factTables: PopulationRuleFactTable[];
}): string[] {
  if (!savedPopulation) {
    return [
      "This Population was deleted or you don't have access to it. Choose another Population or None.",
    ];
  }
  const chosenValues = values.filter((value) => value.metricId);
  const metricMap = new Map<string, FactMetricInterface>();
  for (const value of chosenValues) {
    const metric = getFactMetricById(value.metricId);
    if (metric) metricMap.set(metric.id, metric);
  }
  const parsed = parseMetricExplorationPopulation({
    population,
    savedPopulation,
    values: chosenValues,
    dimensions,
    datasource,
    metricMap,
    factTableMap: new Map(factTables.map((table) => [table.id, table])),
  });
  return parsed.ok ? [] : parsed.violations;
}

/**
 * Moves the enabled options ahead of the disabled ones, within each group and
 * otherwise keeping their order.
 */
export function orderEnabledOptionsFirst(
  options: (SingleValue | GroupedValue)[],
  isDisabled: (value: string) => boolean,
): (SingleValue | GroupedValue)[] {
  const enabledFirst = (opts: SingleValue[]) =>
    partition(opts, (o) => !isDisabled(o.value)).flat();
  return options.some((o) => "options" in o)
    ? options.map((o) =>
        "options" in o ? { ...o, options: enabledFirst(o.options) } : o,
      )
    : enabledFirst(options as SingleValue[]);
}
