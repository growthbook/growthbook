import {
  ExperimentExposurePopulationStep,
  ExplorationConfig,
  SinceQualifiedPopulationQueryInput,
  isSavedExplorationPopulation,
} from "shared/validators";
import {
  POPULATION_EXPOSURES_CTE,
  POPULATION_MEMBER_COLUMNS,
} from "shared/enterprise";
import {
  findExperimentExposureQuery,
  getExposureQueryExperimentIdColumn,
  getExposureQueryIdentifierColumn,
  getExposureQueryTimestampColumn,
  getExposureQueryVariationIdColumn,
} from "shared/util";
import { getDataSourceSqlDialect } from "shared/dialects";
import {
  getExperimentExposureStepViolations,
  getPopulationExperimentIds,
} from "shared/populations";
import { DataSourceInterface } from "shared/types/datasource";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { compileSqlTemplate } from "back-end/src/util/sql";
import { ApiReqContext } from "back-end/types/api";
import { ReqContext } from "back-end/types/request";

// An exploration's results are its experiment's members, so reading the Data
// Source alone isn't enough. A saved Population's own Projects aren't checked,
// as stored results don't check their metrics' or Fact Tables'.
export async function canReadExplorationPopulation(
  context: ReqContext | ApiReqContext,
  config: ExplorationConfig,
): Promise<boolean> {
  const experimentIds = await getExplorationExperimentIds(context, config);
  for (const experimentId of experimentIds) {
    // Returns null when the experiment doesn't exist or can't be read.
    if (!(await getExperimentById(context, experimentId))) return false;
  }
  return true;
}

async function getExplorationExperimentIds(
  context: ReqContext | ApiReqContext,
  config: ExplorationConfig,
): Promise<string[]> {
  const { dataset } = config;
  if (dataset.type === "population") {
    return getPopulationExperimentIds(dataset.values);
  }
  const population = dataset.type === "metric" ? dataset.population : null;
  if (!population) return [];
  if (!isSavedExplorationPopulation(population)) {
    return getPopulationExperimentIds(population.steps);
  }
  const savedPopulation =
    await context.models.populations.dangerousGetByIdForResultsReadCheck(
      population.populationId,
    );
  return savedPopulation
    ? getPopulationExperimentIds(savedPopulation.steps)
    : [];
}

// Membership follows experiment results: units seen in more than one variation
// are left out, and only events after a member's first exposure count.
export async function buildExperimentExposureStepQueryInput(
  context: ReqContext | ApiReqContext,
  step: ExperimentExposurePopulationStep,
  unit: string,
  datasource: DataSourceInterface,
): Promise<SinceQualifiedPopulationQueryInput> {
  const { source } = step;

  // Returns null when the experiment doesn't exist or can't be read.
  const experiment = await getExperimentById(context, source.experimentId);
  if (!experiment) {
    throw new NotFoundError(`Experiment ${source.experimentId} not found.`);
  }
  const violations = getExperimentExposureStepViolations({
    step,
    experiment,
    datasource,
    userIdTypes: [unit],
  });
  const exposureQuery = findExperimentExposureQuery(datasource, experiment);
  const phaseIndex = step.phase ?? experiment.phases.length - 1;
  const phase = experiment.phases[phaseIndex];
  if (violations.length || !exposureQuery || !phase) {
    throw new BadRequestError(violations.join(" "));
  }
  const variationKeys = (step.variationIds ?? []).flatMap(
    (id) => experiment.variations.find((v) => v.id === id)?.key ?? [],
  );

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
