import { isEqual, partition, upperFirst } from "lodash";
import type {
  ExperimentExposurePopulationStep,
  FactTablePopulationStep,
  PopulationStep,
} from "shared/validators";
import type { FactTableInterface } from "shared/types/fact-table";
import type {
  DataSourceInterface,
  ExposureQuery,
} from "shared/types/datasource";
import { columnOnlyRowFilterOperators } from "./validators/fact-table";
import { getSelectedColumnDatatype } from "./experiments/experiments";
import { parseAggregateFilter } from "./aggregate-filters";
import {
  type ExperimentAssignment,
  findExperimentExposureQuery,
  getExposureQueryIdentifierTypes,
} from "./util/exposure-queries";
import { isResourceAvailableTo } from "./util/projects";

// Multi-step populations aren't supported yet.
export const MAX_POPULATION_STEPS = 1;

/**
 * A Population's only step. Null for any other number of steps, so callers
 * reject or skip a multi-step Population instead of reading just its first
 * step. Every single-step assumption goes through here; revisit each caller
 * when multi-step Populations are supported.
 */
export function getSinglePopulationStep<Step>(population: {
  steps: Step[];
}): Step | null {
  if (population.steps.length !== 1) return null;
  return population.steps[0];
}
type PopulationSourceType = PopulationStep["source"]["type"];

// TypeScript doesn't narrow an object by its nested `source.type` on its own.
export function hasPopulationSourceType<
  Sourced extends { source: { type: PopulationSourceType } },
  T extends PopulationSourceType,
>(
  sourced: Sourced,
  type: T,
): sourced is Extract<Sourced, { source: { type: T } }> {
  return sourced.source.type === type;
}

export function isFactTablePopulationStep(
  step: PopulationStep,
): step is FactTablePopulationStep {
  return hasPopulationSourceType(step, "factTable");
}

export function isExperimentExposurePopulationStep(
  step: PopulationStep,
): step is ExperimentExposurePopulationStep {
  return hasPopulationSourceType(step, "experimentExposure");
}

/** Distinct fact tables a population's steps may read from. */
export const MAX_POPULATION_FACT_TABLES = 5;

export type PopulationRuleFactTable = Pick<
  FactTableInterface,
  "id" | "datasource" | "userIdTypes" | "columns" | "filters"
>;

// Unlike fact metrics, a filter with no comparisons (such as ",") is invalid:
// it would silently drop the step's threshold.
function isValidAggregateFilter(aggregateFilter: string): boolean {
  const { conditions, invalid } = parseAggregateFilter(aggregateFilter);
  return conditions.length > 0 && !invalid.length;
}

// Names the steps a violation is about. With a single step the label adds
// nothing, and the editor never mentions steps.
function stepLabel(stepNumbers: number[], stepCount: number): string {
  return stepCount > 1 ? ` (step ${stepNumbers.join(", ")})` : "";
}

export type PopulationRuleInput = {
  datasource: string;
  userIdTypes: string[];
  steps: PopulationStep[];
  factTables: PopulationRuleFactTable[];
};

type ProjectScoped = { projects?: string[] };
type PopulationScope = ProjectScoped & { steps: PopulationStep[] };

export type PopulationDependencyType = "datasource" | "factTable";
export const POPULATION_DEPENDENCY_LABELS: Record<
  PopulationDependencyType,
  string
> = {
  datasource: "Data Source",
  factTable: "fact table",
};

// Like a Feature Flag's Saved Group references, a Population whose Projects,
// fact tables and experiments are unchanged keeps them, even if a dependency's
// Projects changed since. Only a new Population or a new scope is checked.
function hasPopulationScopeChanged(
  previous: PopulationScope | null,
  next: PopulationScope,
): boolean {
  return (
    !previous ||
    !isEqual(
      [...(previous.projects ?? [])].sort(),
      [...(next.projects ?? [])].sort(),
    ) ||
    !isEqual(
      getPopulationFactTableIds(previous.steps),
      getPopulationFactTableIds(next.steps),
    ) ||
    !isEqual(
      getPopulationExperimentIds(previous.steps),
      getPopulationExperimentIds(next.steps),
    )
  );
}

type NamedDependency = ProjectScoped & { name: string };

// The dependencies a Population can't use, as messages. Empty when its scope is
// unchanged since `previous`, the saved version (null for a new Population).
export function getPopulationProjectViolations({
  population,
  previous,
  datasource,
  factTables,
  experiments,
}: {
  population: PopulationScope;
  previous: PopulationScope | null;
  datasource: NamedDependency | null;
  factTables: NamedDependency[];
  experiments: NamedDependency[];
}): string[] {
  if (!hasPopulationScopeChanged(previous, population)) return [];
  const dependencies = [
    ...(datasource
      ? [
          {
            label: POPULATION_DEPENDENCY_LABELS.datasource,
            dependency: datasource,
          },
        ]
      : []),
    ...factTables.map((dependency) => ({
      label: POPULATION_DEPENDENCY_LABELS.factTable,
      dependency,
    })),
    ...experiments.map((dependency) => ({ label: "experiment", dependency })),
  ];
  return dependencies
    .filter(({ dependency }) => !isResourceAvailableTo(dependency, population))
    .map(
      ({ label, dependency }) =>
        `${upperFirst(label)} "${dependency.name}" must be in every Project this Population is in.`,
    );
}

/** An experiment's one Project as the list the Project rule compares. */
export function getExperimentProjects(experiment: {
  project?: string;
}): string[] {
  return experiment.project ? [experiment.project] : [];
}

// Whether moving a dependency from one Projects list to another leaves this
// Population unable to use it. As when narrowing a Saved Group, a Population
// that already couldn't use it doesn't count.
export function wouldPopulationLoseDependency(
  population: ProjectScoped,
  previousProjects: string[],
  projects: string[],
): boolean {
  return (
    isResourceAvailableTo({ projects: previousProjects }, population) &&
    !isResourceAvailableTo({ projects }, population)
  );
}

type DependencyOption = ProjectScoped & { id: string };

// The Data Sources and fact tables a Population in these Projects can use. A
// Data Source is only offered when it has a fact table to use.
export function getPopulationDependencyOptions<
  D extends DependencyOption,
  F extends DependencyOption & { datasource: string },
>({
  datasources,
  factTables,
  projects,
}: {
  datasources: D[];
  factTables: F[];
  projects: string[];
}): { datasources: D[]; factTables: F[] } {
  const usable = (dependency: DependencyOption) =>
    isResourceAvailableTo(dependency, { projects });
  const usableFactTables = factTables.filter(usable);
  return {
    datasources: datasources.filter(
      (d) => usable(d) && usableFactTables.some((ft) => ft.datasource === d.id),
    ),
    factTables: usableFactTables,
  };
}

type ExperimentOptionDatasource = DependencyOption &
  Pick<DataSourceInterface, "settings">;

// The experiments a Population in these Projects can be defined by: their
// exposures can be read, and they and their Data Source are in the Projects.
// `unavailableExperiments` could define one in other Projects.
export function getPopulationExperimentOptions<
  D extends ExperimentOptionDatasource,
  E extends PopulationRuleExperiment & { id: string; project?: string },
>({
  datasources,
  experiments,
  projects,
}: {
  datasources: D[];
  experiments: E[];
  projects: string[];
}): { experiments: E[]; unavailableExperiments: E[] } {
  const datasourceMap = new Map(datasources.map((d) => [d.id, d]));
  const usable = (dependency: Pick<DependencyOption, "projects">) =>
    isResourceAvailableTo(dependency, { projects });
  const candidates = experiments.flatMap((experiment) => {
    const datasource = datasourceMap.get(experiment.datasource);
    const definesPopulation =
      !!datasource &&
      parseExperimentExposureStep({
        step: {
          source: { type: "experimentExposure", experimentId: experiment.id },
        },
        experiment,
        datasource,
        userIdTypes: [],
        sharesDataSourceWith: "Population",
      }).ok;
    return definesPopulation ? [{ experiment, datasource }] : [];
  });
  const [available, unavailable] = partition(
    candidates,
    ({ experiment, datasource }) =>
      usable({ projects: getExperimentProjects(experiment) }) &&
      usable(datasource),
  );
  return {
    experiments: available.map(({ experiment }) => experiment),
    unavailableExperiments: unavailable.map(({ experiment }) => experiment),
  };
}

export function getPopulationFactTableIds(steps: PopulationStep[]): string[] {
  return [
    ...new Set(
      steps
        .filter(isFactTablePopulationStep)
        .map((step) => step.source.factTableId),
    ),
  ];
}

export function getPopulationExperimentIds(steps: PopulationStep[]): string[] {
  return [
    ...new Set(
      steps
        .filter(isExperimentExposurePopulationStep)
        .map((step) => step.source.experimentId),
    ),
  ];
}

/** The parts of an experiment that decide whether its exposures can define a population. */
export type PopulationRuleExperiment = ExperimentAssignment & {
  type?: string;
  datasource: string;
  phases: unknown[];
  variations: { id: string }[];
};

export type ParsedExperimentExposureStep<
  Experiment extends PopulationRuleExperiment,
> =
  | {
      ok: true;
      experiment: Experiment;
      phaseIndex: number;
      phase: Experiment["phases"][number];
      exposureQuery: ExposureQuery;
      /** The variations members are limited to. Empty for all of them. */
      variations: Experiment["variations"][number][];
    }
  | {
      ok: false;
      /** Every problem at once, so an editor can show them together. */
      violations: string[];
    };

/**
 * Checks an experiment exposure step against its experiment, and returns
 * what its query reads. The editor uses it to block what the server rejects.
 */
export function parseExperimentExposureStep<
  Experiment extends PopulationRuleExperiment,
>({
  step,
  experiment,
  datasource,
  userIdTypes,
  sharesDataSourceWith,
}: {
  step: ExperimentExposurePopulationStep;
  /** Null when the experiment doesn't exist or can't be read. */
  experiment: Experiment | null;
  datasource: Pick<DataSourceInterface, "id" | "settings">;
  /** Each must be one the experiment's assignment query has. */
  userIdTypes: string[];
  sharesDataSourceWith: "metrics" | "Population";
}): ParsedExperimentExposureStep<Experiment> {
  const reject = (
    violation: string,
  ): ParsedExperimentExposureStep<Experiment> => ({
    ok: false,
    violations: [violation],
  });
  if (!experiment) {
    return reject(`Experiment ${step.source.experimentId} not found.`);
  }
  if ((experiment.type ?? "standard") !== "standard") {
    return reject("Only standard experiments can be used as a population.");
  }
  if (experiment.datasource !== datasource.id) {
    return reject(
      `The experiment must use the same Data Source as the ${sharesDataSourceWith}.`,
    );
  }

  const violations: string[] = [];
  const phaseIndex = step.phase ?? experiment.phases.length - 1;
  if (phaseIndex >= experiment.phases.length || phaseIndex < 0) {
    violations.push(
      step.phase === undefined
        ? "The experiment has no phases yet."
        : `The experiment has no phase ${step.phase}.`,
    );
  }

  const exposureQuery = findExperimentExposureQuery(datasource, experiment);
  if (!exposureQuery) {
    violations.push(
      "The experiment's assignment query was not found on the Data Source.",
    );
  } else {
    const supportedTypes = getExposureQueryIdentifierTypes(exposureQuery);
    for (const type of userIdTypes) {
      if (!supportedTypes.includes(type)) {
        violations.push(
          `The experiment's assignment query doesn't support the identifier type "${type}".`,
        );
      }
    }
  }

  const variations = (step.variationIds ?? []).flatMap((id) => {
    const variation = experiment.variations.find((v) => v.id === id);
    if (!variation) violations.push(`The experiment has no variation ${id}.`);
    return variation ? [variation] : [];
  });

  if (violations.length || !exposureQuery) return { ok: false, violations };
  return {
    ok: true,
    experiment,
    phaseIndex,
    phase: experiment.phases[phaseIndex],
    exposureQuery,
    variations,
  };
}

// Returns every violation so an editor can show them all at once.
export function getPopulationRuleViolations({
  datasource,
  userIdTypes,
  steps,
  factTables,
}: PopulationRuleInput): string[] {
  const factTableMap: FactTableMap = new Map(factTables.map((f) => [f.id, f]));
  return [
    ...getFactTableViolations(steps, factTableMap, datasource, userIdTypes),
    ...getRowFilterViolations(steps, factTableMap),
    ...getAggregateFilterViolations(steps, factTableMap),
  ];
}

type FactTableMap = Map<string, PopulationRuleFactTable>;

function getFactTableViolations(
  steps: PopulationStep[],
  factTableMap: FactTableMap,
  datasource: string,
  userIdTypes: string[],
): string[] {
  const violations: string[] = [];

  const factTableIds = getPopulationFactTableIds(steps);
  if (factTableIds.length > MAX_POPULATION_FACT_TABLES) {
    violations.push(
      `Populations can read from at most ${MAX_POPULATION_FACT_TABLES} distinct fact tables (this one reads from ${factTableIds.length}).`,
    );
  }

  for (const factTableId of factTableIds) {
    const factTable = factTableMap.get(factTableId);
    if (!factTable) {
      violations.push(`Fact table ${factTableId} not found.`);
      continue;
    }
    if (factTable.datasource !== datasource) {
      violations.push(
        `Fact table ${factTableId} is not in Data Source ${datasource}.`,
      );
      continue;
    }
    const missing = userIdTypes.filter(
      (t) => !factTable.userIdTypes.includes(t),
    );
    if (missing.length) {
      violations.push(
        `Fact table ${factTableId} does not support identifier types: ${missing.join(", ")}.`,
      );
    }
  }

  return violations;
}

function getRowFilterViolations(
  steps: PopulationStep[],
  factTableMap: FactTableMap,
): string[] {
  const violations: string[] = [];

  steps.forEach((step, i) => {
    if (!isFactTablePopulationStep(step)) return;
    const label = stepLabel([i + 1], steps.length);
    const factTable = factTableMap.get(step.source.factTableId);

    step.rowFilters.forEach((filter, j) => {
      const violation = getRowFilterViolation(filter, factTable);
      if (violation) {
        violations.push(`Row filter ${j + 1} ${violation}${label}.`);
      }
    });
  });

  return violations;
}

/**
 * Why a row filter can't be saved, or null when it can. Each of these would be
 * dropped from the SQL, silently widening the population, or is an input the
 * editor treats as untouched. The editor uses it to block the same filters the
 * server rejects.
 */
export function getRowFilterViolation(
  filter: FactTablePopulationStep["rowFilters"][number],
  factTable: PopulationRuleFactTable | undefined,
): string | null {
  const values = filter.values ?? [];

  // getRowFilterSQL reads only the first value of these two.
  if (filter.operator === "sql_expr") {
    return values[0]?.trim() ? null : "has no SQL expression";
  }
  if (filter.operator === "saved_filter") {
    const id = values[0];
    if (!id?.trim()) return "has no saved filter";
    // A missing fact table is already its own violation.
    if (factTable && !factTable.filters.some((f) => f.id === id)) {
      return `uses saved filter ${id}, which isn't on Fact Table ${factTable.id}`;
    }
    return null;
  }

  if (!filter.column) return "needs a column";
  if (
    (columnOnlyRowFilterOperators as readonly string[]).includes(
      filter.operator,
    )
  ) {
    return null;
  }

  // An empty value is what an untouched input holds. getRowFilterSQL also
  // ignores blank bounds on a range, which reads only its first two values,
  // and blank values on a date column.
  if (filter.operator === "between" || filter.operator === "not_between") {
    return values.slice(0, 2).some((v) => v.trim() !== "")
      ? null
      : "needs a value";
  }
  const isDate =
    !!factTable &&
    getSelectedColumnDatatype({ factTable, column: filter.column }) === "date";
  return values.some((v) => (isDate ? v.trim() : v) !== "")
    ? null
    : "needs a value";
}

function getAggregateFilterViolations(
  steps: PopulationStep[],
  factTableMap: FactTableMap,
): string[] {
  const violations: string[] = [];

  const halfAggregateSteps = steps
    .map((step, i) =>
      isFactTablePopulationStep(step) &&
      !!step.aggregateFilter !== !!step.aggregateFilterColumn
        ? i + 1
        : null,
    )
    .filter((n): n is number => n !== null);
  if (halfAggregateSteps.length) {
    violations.push(
      `Must specify both "aggregateFilter" and "aggregateFilterColumn" or neither${stepLabel(halfAggregateSteps, steps.length)}.`,
    );
  }

  steps.forEach((step, i) => {
    if (!isFactTablePopulationStep(step)) return;
    const { aggregateFilter, aggregateFilterColumn } = step;
    if (!aggregateFilter || !aggregateFilterColumn) return;
    const label = stepLabel([i + 1], steps.length);

    if (!isValidAggregateFilter(aggregateFilter)) {
      violations.push(
        `Invalid aggregate filter "${aggregateFilter}"${label}. Use comparisons such as ">=3" or ">=3,<10".`,
      );
    }

    const factTable = factTableMap.get(step.source.factTableId);
    if (!factTable || aggregateFilterColumn === "$$count") return;
    const columnType = getSelectedColumnDatatype({
      factTable,
      column: aggregateFilterColumn,
      excludeDeleted: true,
    });
    if (columnType !== "number") {
      violations.push(
        `Aggregate filter column '${aggregateFilterColumn}' must be a numeric column or "$$count"${label}.`,
      );
    }
  });

  return violations;
}
