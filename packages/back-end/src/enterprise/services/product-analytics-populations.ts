import {
  ExplorationConfig,
  PopulationQueryInput,
  PopulationSource,
  PopulationStep,
  ProductAnalyticsExploration,
  ExperimentExposurePopulationStep,
  SinceQualifiedPopulationQueryInput,
  isSavedExplorationPopulation,
} from "shared/validators";
import {
  POPULATION_EXPOSURES_CTE,
  POPULATION_MEMBER_COLUMNS,
  buildFactTableStepQueryInput,
  checkSavedPopulation,
} from "shared/enterprise";
import {
  getExposureQueryExperimentIdColumn,
  getExposureQueryIdentifierColumn,
  getExposureQueryTimestampColumn,
  getExposureQueryVariationIdColumn,
} from "shared/util";
import { getDataSourceSqlDialect } from "shared/dialects";
import {
  getPopulationExperimentIds,
  getPopulationRuleViolations,
  getSinglePopulationStep,
  hasPopulationSourceType,
  resolveExperimentExposureStep,
} from "shared/populations";
import { DataSourceInterface } from "shared/types/datasource";
import { ExperimentInterface } from "shared/types/experiment";
import { getExperimentsByIds } from "back-end/src/models/ExperimentModel";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { compileSqlTemplate } from "back-end/src/util/sql";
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
  const { factTables, experiments } =
    await context.models.populations.loadDependencies([step]);
  const missingExperimentId = getPopulationExperimentIds([step]).find(
    (id) => !experiments.some((e) => e.id === id),
  );
  if (missingExperimentId) {
    throw new NotFoundError(`Experiment ${missingExperimentId} not found.`);
  }
  const violations = getPopulationRuleViolations(
    { userIdTypes: [unit], steps: [step] },
    { datasource, factTables, experiments },
  );
  if (violations.length) {
    throw new BadRequestError(violations.join(" "));
  }
  return {
    queryInput: buildPopulationStepQueryInput(
      step,
      unit,
      datasource,
      experiments,
    ),
    sources: [step.source],
  };
}

/** A step as one query counts it by `unit`. Throws when it breaks its rules. */
export function buildPopulationStepQueryInput(
  step: PopulationStep,
  unit: string,
  datasource: DataSourceInterface,
  // Those the caller can read, as `loadDependencies` returns them.
  experiments: ExperimentInterface[],
): PopulationQueryInput {
  return hasPopulationSourceType(step, "factTable")
    ? buildFactTableStepQueryInput(step, unit)
    : buildExperimentExposureStepQueryInput(
        step,
        unit,
        datasource,
        experiments.find((e) => e.id === step.source.experimentId) ?? null,
      );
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
  step: ExperimentExposurePopulationStep,
  unit: string,
  datasource: DataSourceInterface,
  // Null when it doesn't exist or the caller can't read it.
  loadedExperiment: ExperimentInterface | null,
): SinceQualifiedPopulationQueryInput {
  const resolved = resolveExperimentExposureStep({
    step,
    experiment: loadedExperiment,
    datasource,
    userIdTypes: [unit],
  });
  if (!resolved.ok) {
    throw new BadRequestError(resolved.violations.join(" "));
  }
  const { experiment, phaseIndex, phase, exposureQuery, variationKeys } =
    resolved;

  const dialect = getDataSourceSqlDialect(datasource.type);
  if (!dialect) {
    throw new BadRequestError("The Data Source is not a SQL Data Source.");
  }

  // As experiment results do, for experiments saved without a tracking key.
  const trackingKey = experiment.trackingKey || experiment.id;
  const customFields = experiment.customFields;
  const startDate = phase.dateStarted;
  const endDate = phase.dateEnded ?? null;
  // The experiment's Custom SQL filter, which its results apply to exposures.
  const queryFilter = experiment.queryFilter || null;

  const exposuresSql = compileSqlTemplate(
    exposureQuery.query,
    {
      startDate,
      endDate: endDate ?? undefined,
      experimentId: trackingKey,
      phase: { index: String(phaseIndex) },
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
      phaseName: phase.name,
      startDate: startDate.toISOString(),
      endDate: endDate?.toISOString() ?? null,
      variationKeys,
      queryFilter,
    },
  };
}
