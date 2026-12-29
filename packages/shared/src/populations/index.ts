import { isEqual, omit, upperFirst } from "lodash";
import type {
  ApiPopulationStepInput,
  FactTablePopulationStep,
  PopulationSource,
  PopulationStep,
  PopulationStepSnapshot,
  SavedExperimentExposurePopulationStep,
} from "shared/validators";
import type { ExperimentInterface } from "shared/types/experiment";
import { isResourceAvailableTo } from "../util/projects";
import { DELETED_PHASE } from "../experiments/phases";
import type {
  PopulationRuleDatasource,
  PopulationStepRules,
  ResolvedStepResult,
} from "./step-rules";
import {
  attachFactTable,
  getFactTableIds,
  getFactTableStepsViolations,
  resolveFactTableStep,
  type FactTableStepInPopulation,
  type FactTableStepWithSource,
  type PopulationRuleFactTable,
  type ResolvedFactTableStep,
} from "./fact-table-steps";
import {
  attachExperiment,
  getExperimentIds,
  resolveExperimentExposureStep,
  type ExperimentExposureStepWithSource,
  type PopulationRuleExperiment,
  type ResolvedExperimentExposureStep,
} from "./experiment-exposure-steps";

export type { PopulationRuleDatasource } from "./step-rules";
export {
  getFactTableIds,
  getFactTablePopulationRuleViolations,
  getRowFilterViolation,
  MAX_POPULATION_FACT_TABLES,
  type PopulationRuleFactTable,
} from "./fact-table-steps";
export {
  getExperimentIds,
  type PopulationRuleExperiment,
} from "./experiment-exposure-steps";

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

/** The one place steps are sorted by what they read. */
export function splitPopulationStepsByType(steps: PopulationStep[]): {
  factTable: FactTablePopulationStep[];
  experimentExposure: SavedExperimentExposurePopulationStep[];
} {
  const factTable: FactTablePopulationStep[] = [];
  const experimentExposure: SavedExperimentExposurePopulationStep[] = [];
  for (const step of steps) {
    if (hasPopulationSourceType(step, "factTable")) factTable.push(step);
    else experimentExposure.push(step);
  }
  return { factTable, experimentExposure };
}

export function getPopulationFactTableIds(steps: PopulationStep[]): string[] {
  return getFactTableIds(splitPopulationStepsByType(steps).factTable);
}

export function getPopulationExperimentIds(steps: PopulationStep[]): string[] {
  return getExperimentIds(splitPopulationStepsByType(steps).experimentExposure);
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

/** A step with what it reads. */
export type PopulationStepWithSource<
  FT extends PopulationRuleFactTable = PopulationRuleFactTable,
  E extends PopulationRuleExperiment = PopulationRuleExperiment,
> = FactTableStepWithSource<FT> | ExperimentExposureStepWithSource<E>;

/** Where each type of step finds what it reads. Null when it can't be read. */
export type PopulationStepSources<
  FT extends PopulationRuleFactTable = PopulationRuleFactTable,
  E extends PopulationRuleExperiment = PopulationRuleExperiment,
> = {
  getFactTable: (factTableId: string) => FT | null;
  getExperiment: (experimentId: string) => E | null;
};

export function attachPopulationStepSource<
  FT extends PopulationRuleFactTable,
  E extends PopulationRuleExperiment,
>(
  step: PopulationStep,
  sources: PopulationStepSources<FT, E>,
): PopulationStepWithSource<FT, E> {
  return hasPopulationSourceType(step, "factTable")
    ? attachFactTable(step, sources.getFactTable)
    : attachExperiment(step, sources.getExperiment);
}

/** Sources found among what was loaded. Anything else reads as missing. */
export function findPopulationStepSourcesIn<
  FT extends PopulationRuleFactTable,
  E extends PopulationRuleExperiment,
>(loaded: {
  factTables: FT[];
  experiments: E[];
}): PopulationStepSources<FT, E> {
  return {
    getFactTable: (id) => loaded.factTables.find((f) => f.id === id) ?? null,
    getExperiment: (id) => loaded.experiments.find((e) => e.id === id) ?? null,
  };
}

/** A step that passed its rules, with what its query reads. */
export type ResolvedPopulationStep<
  FT extends PopulationRuleFactTable = PopulationRuleFactTable,
  E extends PopulationRuleExperiment = PopulationRuleExperiment,
> = ResolvedFactTableStep<FT> | ResolvedExperimentExposureStep<E>;

export function resolvePopulationStep<
  FT extends PopulationRuleFactTable,
  E extends PopulationRuleExperiment,
>(
  stepWithSource: PopulationStepWithSource<FT, E>,
  rules: PopulationStepRules,
): ResolvedStepResult<ResolvedPopulationStep<FT, E>> {
  switch (stepWithSource.type) {
    case "factTable":
      return resolveFactTableStep(stepWithSource, rules);
    case "experimentExposure":
      return resolveExperimentExposureStep(stepWithSource, rules);
  }
}

// Returns every violation so an editor can show them all at once.
export function getPopulationRuleViolations(
  {
    userIdTypes,
    steps,
  }: { userIdTypes: string[]; steps: PopulationStepWithSource[] },
  datasource: PopulationRuleDatasource,
): string[] {
  const rules = { userIdTypes, datasource };
  const factTableSteps: FactTableStepInPopulation[] = [];
  const experimentViolations: string[] = [];
  steps.forEach((stepWithSource, i) => {
    switch (stepWithSource.type) {
      case "factTable":
        factTableSteps.push({ ...stepWithSource, stepNumber: i + 1 });
        return;
      case "experimentExposure": {
        const result = resolveExperimentExposureStep(stepWithSource, rules);
        if (!result.ok) experimentViolations.push(...result.violations);
      }
    }
  });
  return [
    ...getFactTableStepsViolations(factTableSteps, rules, steps.length),
    ...experimentViolations,
  ];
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

type ExperimentExposurePopulationStepSnapshot = Extract<
  PopulationStepSnapshot,
  { source: { type: "experimentExposure" } }
>;

function getPopulationStepInSnapshot(
  snapshot: PopulationStepSnapshot,
): PopulationStep {
  return hasPopulationSourceType(snapshot, "experimentExposure")
    ? omit(snapshot, "phaseStartDate")
    : snapshot;
}

// Why a snapshot's step, resolved again, would name other members than it
// did. Null when it wouldn't.
function getPopulationSnapshotChange(
  snapshot: PopulationStepSnapshot,
  resolved: ResolvedPopulationStep,
): string | null {
  // A Fact Table step's snapshot is its whole definition, so it can't change.
  return hasPopulationSourceType(snapshot, "experimentExposure")
    ? getPinnedPhaseChange(snapshot, resolved)
    : null;
}

function getPinnedPhaseChange(
  snapshot: ExperimentExposurePopulationStepSnapshot,
  resolved: ResolvedPopulationStep,
): string | null {
  return resolved.type === "experimentExposure" &&
    resolved.period.startDate.toISOString() === snapshot.phaseStartDate
    ? null
    : `The phases of experiment ${snapshot.source.experimentId} changed since this Population was copied, so it would now use another phase's members.`;
}

/**
 * Resolves a snapshot's step as it is now, and refuses one that would name
 * other members than when it was copied. `resolveStep` loads what the step
 * reads and applies the caller's rules.
 */
export async function resolvePopulationStepSnapshot<
  Resolved extends ResolvedPopulationStep,
>(
  snapshot: PopulationStepSnapshot,
  resolveStep: (step: PopulationStep) => Promise<Resolved>,
): Promise<
  { ok: true; resolved: Resolved } | { ok: false; violation: string }
> {
  const resolved = await resolveStep(getPopulationStepInSnapshot(snapshot));
  const violation = getPopulationSnapshotChange(snapshot, resolved);
  return violation ? { ok: false, violation } : { ok: true, resolved };
}
