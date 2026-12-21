import { isEqual, omit, upperFirst } from "lodash";
import type {
  ApiPopulationStepInput,
  FactTablePopulationStep,
  PopulationSource,
  PopulationStep,
  PopulationStepSnapshot,
  SavedExperimentExposurePopulationStep,
} from "shared/validators";
import type { FactTableInterface } from "shared/types/fact-table";
import type { ExperimentInterface } from "shared/types/experiment";
import type {
  DataSourceInterface,
  ExposureQuery,
} from "shared/types/datasource";
import {
  findExperimentExposureQuery,
  getExposureQueryIdentifierTypes,
} from "./util/exposure-queries";
import { columnOnlyRowFilterOperators } from "./validators/fact-table";
import { getSelectedColumnDatatype } from "./experiments/experiments";
import { parseAggregateFilter } from "./aggregate-filters";
import { isResourceAvailableTo } from "./util/projects";
import { DELETED_PHASE } from "./experiments/phases";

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

/**
 * The steps as a new Population's input, or null when a step's experiment
 * phase was deleted, as a copy would need it re-pinned first.
 */
export function getPopulationStepInputs(
  steps: PopulationStep[],
): ApiPopulationStepInput[] | null {
  const inputs: ApiPopulationStepInput[] = [];
  for (const step of steps) {
    if (!hasPopulationSourceType(step, "experimentExposure")) {
      inputs.push(step);
      continue;
    }
    const { phase } = step;
    if (phase === DELETED_PHASE) return null;
    inputs.push({ ...step, phase });
  }
  return inputs;
}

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

type SourcedByType<Sourced, T extends PopulationSourceType> = Extract<
  Sourced,
  { source: { type: T } }
>;

// One handler per source type, so a new type fails to compile until each
// question asked of a step has an answer for it.
export function matchPopulationSource<
  Sourced extends { source: { type: PopulationSourceType } },
  Result,
>(
  sourced: Sourced,
  handlers: {
    [T in PopulationSourceType]: (sourced: SourcedByType<Sourced, T>) => Result;
  },
): Result {
  const handler = handlers[sourced.source.type] as (sourced: Sourced) => Result;
  return handler(sourced);
}

/**
 * The Fact Table every metric combined with this step must use, or null when
 * metrics on any Fact Table can join its members by identifier type.
 */
export function getPopulationRequiredFactTableId(
  step: PopulationStep,
): string | null {
  return hasPopulationSourceType(step, "factTable")
    ? step.source.factTableId
    : null;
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

export type PopulationRuleDatasource = Pick<
  DataSourceInterface,
  "id" | "settings"
>;

/** A step with what it reads. Null when that doesn't exist or the caller can't read it. */
export type PopulationStepWithSource<
  FT extends PopulationRuleFactTable = PopulationRuleFactTable,
  E extends PopulationRuleExperiment = PopulationRuleExperiment,
> =
  | { type: "factTable"; step: FactTablePopulationStep; factTable: FT | null }
  | {
      type: "experimentExposure";
      step: SavedExperimentExposurePopulationStep;
      experiment: E | null;
    };

export function attachPopulationStepSources<
  FT extends PopulationRuleFactTable,
  E extends PopulationRuleExperiment,
>(
  steps: PopulationStep[],
  sources: { factTables: FT[]; experiments: E[] },
): PopulationStepWithSource<FT, E>[] {
  return steps.map((step) =>
    matchPopulationSource<PopulationStep, PopulationStepWithSource<FT, E>>(
      step,
      {
        factTable: (factTableStep) => ({
          type: "factTable",
          step: factTableStep,
          factTable:
            sources.factTables.find(
              (f) => f.id === factTableStep.source.factTableId,
            ) ?? null,
        }),
        experimentExposure: (experimentStep) => ({
          type: "experimentExposure",
          step: experimentStep,
          experiment:
            sources.experiments.find(
              (e) => e.id === experimentStep.source.experimentId,
            ) ?? null,
        }),
      },
    ),
  );
}

type ProjectScoped = { projects?: string[] };
type PopulationScope = ProjectScoped & { steps: PopulationStep[] };

export type PopulationDependencyType = "datasource" | "factTable";
export const POPULATION_DEPENDENCY_LABELS: Record<
  PopulationDependencyType | "experiment",
  string
> = {
  datasource: "Data Source",
  factTable: "fact table",
  experiment: "experiment",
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
      label: POPULATION_DEPENDENCY_LABELS.experiment,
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

export function getPopulationFactTableIds(steps: PopulationStep[]): string[] {
  return [
    ...new Set(
      steps.flatMap((step) =>
        hasPopulationSourceType(step, "factTable")
          ? [step.source.factTableId]
          : [],
      ),
    ),
  ];
}

export function getPopulationExperimentIds(steps: PopulationStep[]): string[] {
  return getPopulationSourceExperimentIds(steps.map((step) => step.source));
}

export function getPopulationSourceExperimentIds(
  sources: PopulationSource[],
): string[] {
  return [
    ...new Set(
      sources.flatMap((source) =>
        source.type === "experimentExposure" ? [source.experimentId] : [],
      ),
    ),
  ];
}

// Dates are strings once an experiment has been sent to the browser.
type PopulationRulePhase = {
  dateStarted?: Date | string;
  dateEnded?: Date | string;
};

export type PopulationRuleExperiment = Pick<
  ExperimentInterface,
  "id" | "type" | "datasource" | "variations" | "exposureQueryId" | "userIdType"
> & { phases: PopulationRulePhase[] };

export type ResolvedExperimentExposureStep<
  E extends PopulationRuleExperiment = PopulationRuleExperiment,
> =
  | {
      ok: true;
      experiment: E;
      phaseIndex: number;
      phase: E["phases"][number];
      period: PopulationEntryPeriod;
      exposureQuery: ExposureQuery;
      variationKeys: string[];
    }
  | { ok: false; violations: string[] };

// `experiment` is null when it doesn't exist or the caller can't read it.
export function resolveExperimentExposureStep<
  E extends PopulationRuleExperiment,
>({
  step,
  experiment,
  datasource,
  userIdTypes,
}: {
  step: SavedExperimentExposurePopulationStep;
  experiment: E | null;
  datasource: PopulationRuleDatasource;
  userIdTypes: string[];
}): ResolvedExperimentExposureStep<E> {
  const { experimentId } = step.source;
  const fail = (violation: string) => ({
    ok: false as const,
    violations: [violation],
  });
  if (!experiment) return fail(`Experiment ${experimentId} not found.`);
  if ((experiment.type ?? "standard") !== "standard") {
    return fail(
      `Experiment ${experimentId} is not a standard experiment. Only standard experiments can be used in a population.`,
    );
  }
  if (experiment.datasource !== datasource.id) {
    return fail(
      `Experiment ${experimentId} is not in Data Source ${datasource.id}.`,
    );
  }

  if (step.phase === DELETED_PHASE) {
    return fail(
      `The phase this Population used in experiment ${experimentId} was deleted. Choose another phase.`,
    );
  }

  const violations: string[] = [];
  const phaseIndex = step.phase ?? experiment.phases.length - 1;
  const phase = experiment.phases[phaseIndex];
  if (!phase) {
    violations.push(
      step.phase === undefined
        ? `Experiment ${experimentId} has no phases yet.`
        : `Experiment ${experimentId} has no phase ${step.phase}.`,
    );
  }
  if (phase && !phase.dateStarted) {
    violations.push(
      `The phase this Population uses in experiment ${experimentId} has no start date.`,
    );
  }
  const variationKeys: string[] = [];
  for (const id of step.variationIds ?? []) {
    const variation = experiment.variations.find((v) => v.id === id);
    if (variation) variationKeys.push(variation.key);
    else violations.push(`Experiment ${experimentId} has no variation ${id}.`);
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
  if (violations.length || !phase || !phase.dateStarted || !exposureQuery) {
    return { ok: false, violations };
  }
  return {
    ok: true,
    experiment,
    phaseIndex,
    phase,
    period: {
      startDate: new Date(phase.dateStarted),
      endDate: phase.dateEnded ? new Date(phase.dateEnded) : null,
    },
    exposureQuery,
    variationKeys,
  };
}

// Returns every violation so an editor can show them all at once.
export function getPopulationRuleViolations(
  {
    userIdTypes,
    steps: stepsWithSources,
  }: { userIdTypes: string[]; steps: PopulationStepWithSource[] },
  datasource: PopulationRuleDatasource,
): string[] {
  const steps = stepsWithSources.map(({ step }) => step);
  const factTableMap: FactTableMap = new Map(
    stepsWithSources.flatMap((s) =>
      s.type === "factTable" && s.factTable
        ? [[s.factTable.id, s.factTable]]
        : [],
    ),
  );
  return [
    ...getFactTableViolations(steps, factTableMap, datasource.id, userIdTypes),
    ...getRowFilterViolations(steps, factTableMap),
    ...getAggregateFilterViolations(steps, factTableMap),
    ...stepsWithSources.flatMap((s) => {
      if (s.type !== "experimentExposure") return [];
      const resolved = resolveExperimentExposureStep({
        ...s,
        datasource,
        userIdTypes,
      });
      return resolved.ok ? [] : resolved.violations;
    }),
  ];
}

export type PopulationEntryPeriod = { startDate: Date; endDate: Date | null };

// `anyDate` when members depend on the dates queried; a null `endDate` is open.
export type PopulationEntry =
  | { type: "anyDate" }
  | { type: "period"; period: PopulationEntryPeriod };

/** A step that passed its rules, with what its query reads. */
export type ResolvedPopulationStep<
  FT extends PopulationRuleFactTable = PopulationRuleFactTable,
  E extends PopulationRuleExperiment = PopulationRuleExperiment,
> =
  | { type: "factTable"; step: FactTablePopulationStep; factTable: FT }
  | ({
      type: "experimentExposure";
      step: SavedExperimentExposurePopulationStep;
    } & Omit<Extract<ResolvedExperimentExposureStep<E>, { ok: true }>, "ok">);

export function resolvePopulationStep<
  FT extends PopulationRuleFactTable,
  E extends PopulationRuleExperiment,
>(
  stepWithSource: PopulationStepWithSource<FT, E>,
  {
    userIdTypes,
    datasource,
  }: { userIdTypes: string[]; datasource: PopulationRuleDatasource },
):
  | { ok: true; resolved: ResolvedPopulationStep<FT, E> }
  | { ok: false; violations: string[] } {
  switch (stepWithSource.type) {
    case "factTable": {
      const { step, factTable } = stepWithSource;
      const violations = getPopulationRuleViolations(
        { userIdTypes, steps: [stepWithSource] },
        datasource,
      );
      if (violations.length || !factTable) return { ok: false, violations };
      return { ok: true, resolved: { type: "factTable", step, factTable } };
    }
    case "experimentExposure": {
      const { step } = stepWithSource;
      const result = resolveExperimentExposureStep({
        ...stepWithSource,
        datasource,
        userIdTypes,
      });
      if (!result.ok) return result;
      return {
        ok: true,
        resolved: { type: "experimentExposure", step, ...omit(result, "ok") },
      };
    }
  }
}

export function getPopulationEntry(
  resolved: ResolvedPopulationStep,
): PopulationEntry {
  switch (resolved.type) {
    case "factTable":
      return { type: "anyDate" };
    case "experimentExposure":
      return { type: "period", period: resolved.period };
  }
}

export function snapshotPopulationStep(
  resolved: ResolvedPopulationStep,
): PopulationStepSnapshot {
  switch (resolved.type) {
    case "factTable":
      return resolved.step;
    case "experimentExposure":
      return {
        ...resolved.step,
        phaseStartDate: resolved.period.startDate.toISOString(),
      };
  }
}

export function getPopulationStepInSnapshot(
  snapshot: PopulationStepSnapshot,
): PopulationStep {
  return matchPopulationSource<PopulationStepSnapshot, PopulationStep>(
    snapshot,
    {
      factTable: (step) => step,
      experimentExposure: (step) => omit(step, "phaseStartDate"),
    },
  );
}

// Why a snapshot's step, resolved again, would name other members than it
// did. Null when it wouldn't.
export function getPopulationSnapshotChange(
  snapshot: PopulationStepSnapshot,
  resolved: ResolvedPopulationStep,
): string | null {
  return matchPopulationSource<PopulationStepSnapshot, string | null>(
    snapshot,
    {
      factTable: () => null,
      experimentExposure: ({ phaseStartDate, source }) =>
        resolved.type === "experimentExposure" &&
        resolved.period.startDate.toISOString() === phaseStartDate
          ? null
          : `The phases of experiment ${source.experimentId} changed since this Population was copied, so it would now use another phase's members.`,
    },
  );
}

export function getFactTablePopulationRuleViolations(
  {
    userIdTypes,
    steps,
  }: { userIdTypes: string[]; steps: FactTablePopulationStep[] },
  {
    datasource,
    factTables,
  }: {
    datasource: PopulationRuleDatasource;
    factTables: PopulationRuleFactTable[];
  },
): string[] {
  return getPopulationRuleViolations(
    {
      userIdTypes,
      steps: attachPopulationStepSources(steps, {
        factTables,
        experiments: [],
      }),
    },
    datasource,
  );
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
    if (!hasPopulationSourceType(step, "factTable")) return;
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
      hasPopulationSourceType(step, "factTable") &&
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
    if (!hasPopulationSourceType(step, "factTable")) return;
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
