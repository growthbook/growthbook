import { isEqual, upperFirst } from "lodash";
import type {
  ExperimentExposurePopulationStep,
  FactTablePopulationStep,
  PopulationStep,
} from "shared/validators";
import type { FactTableInterface } from "shared/types/fact-table";
import type { ExperimentInterface } from "shared/types/experiment";
import type { DataSourceInterface } from "shared/types/datasource";
import {
  findExperimentExposureQuery,
  getExposureQueryIdentifierTypes,
} from "./util/exposure-queries";
import { columnOnlyRowFilterOperators } from "./validators/fact-table";
import { getSelectedColumnDatatype } from "./experiments/experiments";
import { parseAggregateFilter } from "./aggregate-filters";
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

// TypeScript doesn't narrow a step by its nested `source.type` on its own.
export function isPopulationStepOfType<
  S extends { source: { type: PopulationSourceType } },
  T extends PopulationSourceType,
>(step: S, type: T): step is Extract<S, { source: { type: T } }> {
  return step.source.type === type;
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
type NamedExperiment = Pick<ExperimentInterface, "name" | "project">;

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
  experiments: NamedExperiment[];
}): string[] {
  if (!hasPopulationScopeChanged(previous, population)) return [];
  const dependencies = [
    ...(datasource
      ? [{ label: POPULATION_DEPENDENCY_LABELS.datasource, ...datasource }]
      : []),
    ...factTables.map((factTable) => ({
      label: POPULATION_DEPENDENCY_LABELS.factTable,
      ...factTable,
    })),
    ...experiments.map(({ name, project }) => ({
      label: "experiment",
      name,
      projects: project ? [project] : [],
    })),
  ];
  return dependencies
    .filter((dependency) => !isResourceAvailableTo(dependency, population))
    .map(
      ({ label, name }) =>
        `${upperFirst(label)} "${name}" must be in every Project this Population is in.`,
    );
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

type SourceOption = ProjectScoped & { id: string };

// The Data Sources and fact tables a Population in these Projects can use. A
// Data Source is only offered when it has a fact table to use.
export function getPopulationSourceOptions<
  D extends SourceOption,
  F extends SourceOption & { datasource: string },
>({
  datasources,
  factTables,
  projects,
}: {
  datasources: D[];
  factTables: F[];
  projects: string[];
}): { datasources: D[]; factTables: F[] } {
  const usable = (source: SourceOption) =>
    isResourceAvailableTo(source, { projects });
  const usableFactTables = factTables.filter(usable);
  return {
    datasources: datasources.filter(
      (d) => usable(d) && usableFactTables.some((ft) => ft.datasource === d.id),
    ),
    factTables: usableFactTables,
  };
}

export function getPopulationFactTableIds(steps: PopulationStep[]): string[] {
  return [
    ...new Set(
      steps.flatMap((step) =>
        isPopulationStepOfType(step, "factTable")
          ? [step.source.factTableId]
          : [],
      ),
    ),
  ];
}

export function getPopulationExperimentIds(steps: PopulationStep[]): string[] {
  return [
    ...new Set(
      steps.flatMap((step) =>
        isPopulationStepOfType(step, "experimentExposure")
          ? [step.source.experimentId]
          : [],
      ),
    ),
  ];
}

export type PopulationRuleExperiment = Pick<
  ExperimentInterface,
  | "id"
  | "type"
  | "datasource"
  | "phases"
  | "variations"
  | "exposureQueryId"
  | "userIdType"
>;

/**
 * Why an experiment exposure step can't run, or an empty list when it can.
 * `experiment` is null when it doesn't exist or the caller can't read it.
 */
export function getExperimentExposureStepViolations({
  step,
  experiment,
  datasource,
  userIdTypes,
}: {
  step: ExperimentExposurePopulationStep;
  experiment: PopulationRuleExperiment | null;
  datasource: Pick<DataSourceInterface, "id" | "settings">;
  userIdTypes: string[];
}): string[] {
  const { experimentId } = step.source;
  if (!experiment) return [`Experiment ${experimentId} not found.`];
  if ((experiment.type ?? "standard") !== "standard") {
    return [
      `Experiment ${experimentId} is not a standard experiment. Only standard experiments can be used in a population.`,
    ];
  }
  if (experiment.datasource !== datasource.id) {
    return [
      `Experiment ${experimentId} is not in Data Source ${datasource.id}.`,
    ];
  }

  const violations: string[] = [];
  if (!experiment.phases[step.phase ?? experiment.phases.length - 1]) {
    violations.push(
      step.phase === undefined
        ? `Experiment ${experimentId} has no phases yet.`
        : `Experiment ${experimentId} has no phase ${step.phase}.`,
    );
  }
  for (const id of step.variationIds ?? []) {
    if (!experiment.variations.some((v) => v.id === id)) {
      violations.push(`Experiment ${experimentId} has no variation ${id}.`);
    }
  }
  const exposureQuery = findExperimentExposureQuery(datasource, experiment);
  if (!exposureQuery) {
    violations.push(
      `The assignment query of experiment ${experimentId} was not found on the Data Source.`,
    );
  } else {
    const supported = getExposureQueryIdentifierTypes(exposureQuery);
    const missing = userIdTypes.filter((t) => !supported.includes(t));
    if (missing.length) {
      violations.push(
        `The assignment query of experiment ${experimentId} does not support identifier types: ${missing.join(", ")}.`,
      );
    }
  }
  return violations;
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
    if (!isPopulationStepOfType(step, "factTable")) return;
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
      isPopulationStepOfType(step, "factTable") &&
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
    if (!isPopulationStepOfType(step, "factTable")) return;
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
