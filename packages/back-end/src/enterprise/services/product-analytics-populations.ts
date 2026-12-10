import {
  AdHocExplorationPopulation,
  ExplorationConfig,
  ResolvedExperimentExposurePopulation,
  isSavedExplorationPopulation,
} from "shared/validators";
import {
  getSinglePopulationStep,
  isExperimentExposurePopulationStep,
} from "shared/populations";
import {
  POPULATION_EXPOSURES_CTE,
  POPULATION_MEMBER_COLUMNS,
} from "shared/enterprise";
import {
  getExperimentExposureQueryId,
  getExposureQueryExperimentIdColumn,
  getExposureQueryIdentifierColumn,
  getExposureQueryIdentifierTypes,
  getExposureQueryTimestampColumn,
  getExposureQueryVariationIdColumn,
} from "shared/util";
import { getDataSourceSqlDialect } from "shared/dialects";
import { DataSourceInterface } from "shared/types/datasource";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { compileSqlTemplate } from "back-end/src/util/sql";
import { ApiReqContext } from "back-end/types/api";
import { ReqContext } from "back-end/types/request";

/**
 * Whether the caller can read every experiment an exploration's population is
 * built from. Its results are that experiment's members, so reading the Data
 * Source alone isn't enough. True when there is no experiment population.
 */
export async function canReadExplorationPopulation(
  context: ReqContext | ApiReqContext,
  config: ExplorationConfig,
): Promise<boolean> {
  const population =
    config.dataset.type === "metric" ? config.dataset.population : undefined;
  if (!population || isSavedExplorationPopulation(population)) return true;
  const experimentIds = population.steps
    .filter(isExperimentExposurePopulationStep)
    .map((step) => step.source.experimentId);
  for (const experimentId of new Set(experimentIds)) {
    // Returns null when the experiment doesn't exist or can't be read.
    if (!(await getExperimentById(context, experimentId))) return false;
  }
  return true;
}

/**
 * Turns an exploration's ad-hoc experiment exposure population into the SQL
 * listing its members. Follows experiment results: a member is a unit exposed
 * during the phase, units seen in more than one variation are left out, and
 * each member's first exposure is kept so only later events count.
 */
export async function resolveExperimentExposurePopulation(
  context: ReqContext | ApiReqContext,
  population: AdHocExplorationPopulation,
  datasource: DataSourceInterface,
): Promise<ResolvedExperimentExposurePopulation> {
  const step = getSinglePopulationStep(population);
  if (!step || !isExperimentExposurePopulationStep(step)) {
    throw new BadRequestError(
      "Ad-hoc populations currently support a single experiment exposure source.",
    );
  }
  if (
    step.rowFilters.length ||
    step.aggregateFilter ||
    step.aggregateFilterColumn
  ) {
    throw new BadRequestError(
      "Experiment exposure populations can't have row filters or an aggregate filter.",
    );
  }
  const { source } = step;
  const { unit } = population;

  // Returns null when the experiment doesn't exist or can't be read.
  const experiment = await getExperimentById(context, source.experimentId);
  if (!experiment) {
    throw new NotFoundError(`Experiment ${source.experimentId} not found.`);
  }
  if ((experiment.type ?? "standard") !== "standard") {
    throw new BadRequestError(
      "Only standard experiments can be used as a population.",
    );
  }
  if (experiment.datasource !== datasource.id) {
    throw new BadRequestError(
      "The experiment must use the same Data Source as the metrics.",
    );
  }

  const phaseIndex = source.phase ?? experiment.phases.length - 1;
  const phase = experiment.phases[phaseIndex];
  if (!phase) {
    throw new BadRequestError(
      source.phase === undefined
        ? "The experiment has no phases yet."
        : `The experiment has no phase ${source.phase}.`,
    );
  }

  const exposureQueryId = getExperimentExposureQueryId(experiment);
  const exposureQuery = datasource.settings?.queries?.exposure?.find(
    (q) => q.id === exposureQueryId,
  );
  if (!exposureQuery) {
    throw new BadRequestError(
      "The experiment's assignment query was not found on the Data Source.",
    );
  }
  if (!getExposureQueryIdentifierTypes(exposureQuery).includes(unit)) {
    throw new BadRequestError(
      `The experiment's assignment query doesn't support the identifier type "${unit}".`,
    );
  }

  const variationKeys = (source.variationIds ?? []).map((id) => {
    const variation = experiment.variations.find((v) => v.id === id);
    if (!variation) {
      throw new BadRequestError(`The experiment has no variation ${id}.`);
    }
    return variation.key;
  });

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
      MIN(${dialect.castUserDateCol(rawTimestampColumn)}) AS ${POPULATION_MEMBER_COLUMNS.firstExposure}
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
    ...step,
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
      source,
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
