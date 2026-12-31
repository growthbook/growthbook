import {
  ExplorationConfig,
  PopulationQueryInput,
  PopulationSource,
  PopulationStep,
  ProductAnalyticsExploration,
  SinceQualifiedPopulationQueryInput,
  isSavedExplorationPopulation,
} from "shared/validators";
import {
  POPULATION_EXPOSURES_CTE,
  POPULATION_MEMBER_COLUMNS,
  buildFactTableStepQueryInput,
  type PopulationMembersQuery,
  checkSavedPopulation,
} from "shared/enterprise";
import {
  getExposureQueryExperimentIdColumn,
  getExposureQueryIdentifierColumn,
  getExposureQueryTimestampColumn,
  getExposureQueryVariationIdColumn,
} from "shared/util";
import { getDataSourceSqlDialect } from "shared/dialects";
import { getPhaseKeyForQuery, getPhaseTrackingKey } from "shared/experiments";
import {
  getPopulationExperimentIds,
  getSinglePopulationStep,
  resolvePopulationStep,
  type PopulationStepWithSource,
  type ResolvedPopulationStep,
} from "shared/populations";
import { DataSourceInterface } from "shared/types/datasource";
import { ExperimentInterface } from "shared/types/experiment";
import { FactTableInterface } from "shared/types/fact-table";
import { getExperimentsByIds } from "back-end/src/models/ExperimentModel";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { compileSqlTemplateEscapingValues } from "back-end/src/util/sql";
import { ApiReqContext } from "back-end/types/api";
import { ReqContext } from "back-end/types/request";

// An exploration's results are its experiment's members, so reading the Data
// Source alone isn't enough. A saved Population's own Projects aren't checked,
// as stored results don't check their metrics' or Fact Tables'.
export async function canReadExplorationPopulation(
  context: ReqContext | ApiReqContext,
  exploration: Pick<
    ProductAnalyticsExploration,
    "config" | "populationExperimentIds"
  >,
): Promise<boolean> {
  const experimentIds = [
    ...new Set([
      ...getConfigExperimentIds(exploration.config),
      ...(exploration.populationExperimentIds ?? []),
    ]),
  ];
  // Leaves out experiments that don't exist or can't be read.
  const readable = await getExperimentsByIds(context, experimentIds);
  return readable.length === experimentIds.length;
}

function getConfigExperimentIds(config: ExplorationConfig): string[] {
  const { dataset } = config;
  if (dataset.type === "population") {
    return getPopulationExperimentIds(dataset.steps);
  }
  const population = dataset.type === "metric" ? dataset.population : null;
  return population && !isSavedExplorationPopulation(population)
    ? getPopulationExperimentIds(population.steps)
    : [];
}

export type ResolvedExplorationPopulation = {
  /** How members are counted. */
  queryInput: PopulationQueryInput;
  /** Where members come from. Stored results are only for readers of its experiments. */
  sources: PopulationSource[];
};

// Checked before any cache lookup, so a deleted, unreadable, mismatched or
// broken population can't serve cached results. Null when the config has none.
export async function resolveExplorationPopulation(
  context: ReqContext | ApiReqContext,
  config: ExplorationConfig,
  datasource: DataSourceInterface,
): Promise<ResolvedExplorationPopulation | null> {
  const populationStep = await getPopulationStep(context, config);
  if (!populationStep) return null;
  const { step, unit } = populationStep;
  const [stepWithSource] = await context.models.populations.loadStepSources([
    step,
  ]);
  assertExplorationStepSourceFound(stepWithSource);
  const resolved = resolvePopulationStep(stepWithSource, {
    userIdTypes: [unit],
    datasource,
  });
  if (!resolved.ok) {
    throw new BadRequestError(resolved.violations.join(" "));
  }
  return {
    queryInput: buildPopulationStepQueryInput(
      resolved.resolved,
      unit,
      datasource,
    ),
    sources: [step.source],
  };
}

function assertExplorationStepSourceFound(
  stepWithSource: PopulationStepWithSource,
): void {
  switch (stepWithSource.type) {
    // A missing Fact Table is reported with the step's other rule violations.
    case "factTable":
      return;
    case "experimentExposure":
      if (!stepWithSource.experiment) {
        throw new NotFoundError(
          `Experiment ${stepWithSource.step.source.experimentId} not found.`,
        );
      }
  }
}

/** A resolved step as the server loads it, with all its query needs. */
export type ResolvedPopulationQueryStep = ResolvedPopulationStep<
  FactTableInterface,
  ExperimentInterface
>;

export function buildPopulationStepQueryInput(
  resolved: ResolvedPopulationQueryStep,
  unit: string,
  datasource: DataSourceInterface,
): PopulationQueryInput {
  return buildPopulationMembersQuery(resolved, unit, datasource).population;
}

export function buildPopulationMembersQuery(
  resolved: ResolvedPopulationQueryStep,
  unit: string,
  datasource: DataSourceInterface,
): PopulationMembersQuery {
  switch (resolved.type) {
    case "factTable":
      return {
        membership: "perBucket",
        population: buildFactTableStepQueryInput(resolved.step, unit),
        factTable: resolved.factTable,
      };
    case "experimentExposure":
      return {
        membership: "sinceQualified",
        population: buildExperimentExposureStepQueryInput(
          resolved,
          unit,
          datasource,
        ),
      };
  }
}

type PopulationStepForUnit = { step: PopulationStep; unit: string };

async function getPopulationStep(
  context: ReqContext | ApiReqContext,
  config: ExplorationConfig,
): Promise<PopulationStepForUnit | null> {
  const { dataset } = config;
  if (dataset.type === "population") return getInlinePopulationStep(dataset);
  if (dataset.type !== "metric" || !dataset.population) return null;

  const { population } = dataset;
  if (!isSavedExplorationPopulation(population)) {
    return getInlinePopulationStep(population);
  }

  // Returns null when the Population doesn't exist or can't be read.
  const savedPopulation = await context.models.populations.getById(
    population.populationId,
  );
  if (!savedPopulation) {
    throw new NotFoundError(`Population ${population.populationId} not found.`);
  }
  const checked = checkSavedPopulation({
    savedPopulation,
    unit: population.unit,
    datasource: config.datasource,
  });
  if (!checked.ok) {
    throw new BadRequestError(checked.violations.join(" "));
  }
  return { step: checked.step, unit: population.unit };
}

function getInlinePopulationStep(population: {
  steps: PopulationStep[];
  unit: string;
}): PopulationStepForUnit {
  const step = getSinglePopulationStep(population);
  if (!step) {
    throw new BadRequestError("Populations currently support a single step.");
  }
  return { step, unit: population.unit };
}

// Membership follows experiment results: units seen in more than one variation
// are left out, and only events after a member's first exposure count.
export function buildExperimentExposureStepQueryInput(
  {
    step,
    experiment,
    phaseIndex,
    phase,
    exposureQuery,
    variationKeys,
  }: Extract<ResolvedPopulationQueryStep, { type: "experimentExposure" }>,
  unit: string,
  datasource: DataSourceInterface,
): SinceQualifiedPopulationQueryInput {
  const dialect = getDataSourceSqlDialect(datasource.type);
  if (!dialect) {
    throw new BadRequestError("The Data Source is not a SQL Data Source.");
  }

  // As experiment results do, for experiments saved without a tracking key.
  const trackingKey = experiment.trackingKey || experiment.id;
  const customFields = experiment.customFields;
  const startDate = phase.dateStarted;
  const phaseKey = getPhaseTrackingKey(experiment, phaseIndex);
  const endDate = phase.dateEnded ?? null;
  // The experiment's Custom SQL filter, which its results apply to exposures.
  const queryFilter = experiment.queryFilter || null;

  // Its values are another user's text, and this query runs for whoever reads
  // the Population.
  const exposuresSql = compileSqlTemplateEscapingValues(
    exposureQuery.query,
    {
      startDate,
      endDate: endDate ?? undefined,
      experimentId: trackingKey,
      phase: {
        index: String(phaseIndex),
        ...(phaseKey && { key: phaseKey }),
      },
      customFields,
    },
    dialect,
  );

  const unitColumn = `e.${getExposureQueryIdentifierColumn(exposureQuery, unit)}`;
  const variationColumn = dialect.castToString(
    `e.${getExposureQueryVariationIdColumn(exposureQuery)}`,
  );
  const rawTimestampColumn = `e.${getExposureQueryTimestampColumn(exposureQuery)}`;
  const quote = (value: string) => `'${dialect.escapeStringLiteral(value)}'`;

  const having = [`COUNT(DISTINCT ${variationColumn}) = 1`];
  if (variationKeys.length) {
    having.push(
      `MAX(${variationColumn}) IN (${variationKeys.map(quote).join(", ")})`,
    );
  }

  const membersSql = `
    SELECT
      ${unitColumn} AS ${POPULATION_MEMBER_COLUMNS.unit},
      MAX(${variationColumn}) AS ${POPULATION_MEMBER_COLUMNS.variation},
      MIN(${dialect.castUserDateCol(rawTimestampColumn)}) AS ${POPULATION_MEMBER_COLUMNS.enteredAt}
    FROM ${POPULATION_EXPOSURES_CTE} e
    WHERE
      e.${getExposureQueryExperimentIdColumn(exposureQuery)} = ${quote(trackingKey)}
      AND ${rawTimestampColumn} >= ${dialect.toTimestamp(startDate)}
      ${endDate ? `AND ${rawTimestampColumn} <= ${dialect.toTimestamp(endDate)}` : ""}
      AND ${unitColumn} IS NOT NULL
      ${queryFilter ? `AND (\n${queryFilter}\n)` : ""}
    GROUP BY ${unitColumn}
    HAVING ${having.join(" AND ")}
  `;

  return {
    membership: "sinceQualified",
    source: step.source,
    unit,
    exposuresSql,
    membersSql,
    phase: {
      index: phaseIndex,
      name: phase.name,
      startDate: startDate.toISOString(),
      endDate: endDate?.toISOString() ?? null,
    },
    // The experiment can change without the exploration's config changing, so
    // the cache is keyed on what the experiment resolved to.
    cacheKey: {
      // Bump when the query's result changes shape, so older cached results
      // aren't served.
      version: 5,
      step,
      trackingKey,
      customFields: customFields ?? null,
      exposureQuery: {
        id: exposureQuery.id,
        query: exposureQuery.query,
        columnMapping: exposureQuery.columnMapping ?? null,
      },
      phaseIndex,
      ...(getPhaseKeyForQuery(phaseKey, exposureQuery.query) && { phaseKey }),
      phaseName: phase.name,
      startDate: startDate.toISOString(),
      endDate: endDate?.toISOString() ?? null,
      variationKeys,
      queryFilter,
    },
  };
}
