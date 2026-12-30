import type { SavedExperimentExposurePopulationStep } from "shared/validators";
import type { ExperimentInterface } from "shared/types/experiment";
import type { ExposureQuery } from "shared/types/datasource";
import {
  findExperimentExposureQuery,
  getExposureQueryIdentifierTypes,
} from "../util/exposure-queries";
import { DELETED_PHASE } from "../experiments/phases";
import type { PopulationStepRules, ResolvedStepResult } from "./step-rules";

// Dates are strings once an experiment has been sent to the browser.
type PopulationRulePhase = {
  dateStarted?: Date | string;
  dateEnded?: Date | string;
};

export type PopulationRuleExperiment = Pick<
  ExperimentInterface,
  "id" | "type" | "datasource" | "variations" | "exposureQueryId" | "userIdType"
> & { phases: PopulationRulePhase[] };

/** An experiment step with its experiment. Null when that doesn't exist or the caller can't read it. */
export type ExperimentExposureStepWithSource<
  E extends PopulationRuleExperiment = PopulationRuleExperiment,
> = {
  type: "experimentExposure";
  step: SavedExperimentExposurePopulationStep;
  experiment: E | null;
  /** Leaves the assignment query to the server, for a caller that can't read it. */
  assignmentQueryUnavailable?: boolean;
};

export function attachExperiment<E extends PopulationRuleExperiment>(
  step: SavedExperimentExposurePopulationStep,
  getExperiment: (experimentId: string) => E | null,
): ExperimentExposureStepWithSource<E> {
  return {
    type: "experimentExposure",
    step,
    experiment: getExperiment(step.source.experimentId),
  };
}

export function getExperimentIds(
  steps: SavedExperimentExposurePopulationStep[],
): string[] {
  return [...new Set(steps.map((step) => step.source.experimentId))];
}

export type ResolvedExperimentExposureStep<E extends PopulationRuleExperiment> =
  {
    type: "experimentExposure";
    step: SavedExperimentExposurePopulationStep;
    experiment: E;
    phaseIndex: number;
    phase: E["phases"][number];
    /** When its members entered. A null `endDate` is still open. */
    period: { startDate: Date; endDate: Date | null };
    exposureQuery: ExposureQuery;
    variationKeys: string[];
  };

export function resolveExperimentExposureStep<
  E extends PopulationRuleExperiment,
>(
  {
    step,
    experiment,
    assignmentQueryUnavailable = false,
  }: ExperimentExposureStepWithSource<E>,
  { datasource, userIdTypes }: PopulationStepRules,
): ResolvedStepResult<ResolvedExperimentExposureStep<E>> {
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
    if (!assignmentQueryUnavailable) {
      violations.push(
        `The assignment query of experiment ${experimentId} was not found on the Data Source.`,
      );
    }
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
    resolved: {
      type: "experimentExposure",
      step,
      experiment,
      phaseIndex,
      phase,
      period: {
        startDate: new Date(phase.dateStarted),
        endDate: phase.dateEnded ? new Date(phase.dateEnded) : null,
      },
      exposureQuery,
      variationKeys,
    },
  };
}
