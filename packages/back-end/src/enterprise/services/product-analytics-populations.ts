import {
  AdHocExplorationPopulation,
  ProductAnalyticsExploration,
  ResolvedExperimentExposurePopulation,
  isSavedExplorationPopulation,
} from "shared/validators";
import {
  getSinglePopulationStep,
  parseExperimentExposureSource,
} from "shared/populations";
import {
  POPULATION_EXPOSURES_CTE,
  POPULATION_MEMBER_COLUMNS,
} from "shared/enterprise";
import {
  getExposureQueryExperimentIdColumn,
  getExposureQueryIdentifierColumn,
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

// An exploration's results are its experiment's members, so reading the Data
// Source alone isn't enough.
export async function canReadExplorationPopulation(
  context: ReqContext | ApiReqContext,
  {
    config,
    populationExperimentId,
  }: Pick<ProductAnalyticsExploration, "config" | "populationExperimentId">,
): Promise<boolean> {
  const population =
    config.dataset.type === "metric" ? config.dataset.population : undefined;
  const experimentIds = new Set(
    population && !isSavedExplorationPopulation(population)
      ? population.steps.map((step) => step.source.experimentId)
      : [],
  );
  // A saved Population's experiment isn't on the config.
  if (populationExperimentId) experimentIds.add(populationExperimentId);
  for (const experimentId of experimentIds) {
    // Returns null when the experiment doesn't exist or can't be read.
    if (!(await getExperimentById(context, experimentId))) return false;
  }
  return true;
}

// Membership follows experiment results: units seen in more than one variation
// are left out, and only events after a member's first exposure count.
export async function resolveExperimentExposurePopulation(
  context: ReqContext | ApiReqContext,
  population: AdHocExplorationPopulation,
  datasource: DataSourceInterface,
): Promise<ResolvedExperimentExposurePopulation> {
  const step = getSinglePopulationStep(population);
  if (!step) {
    throw new BadRequestError(
      "Ad-hoc populations currently support a single experiment exposure step.",
    );
  }
  const { source } = step;
  const { unit } = population;

  // Returns null when the experiment doesn't exist or can't be read.
  const found = await getExperimentById(context, source.experimentId);
  const parsed = parseExperimentExposureSource({
    source,
    experiment: found,
    datasource,
    userIdTypes: [unit],
    sharesDataSourceWith: "metrics",
  });
  if (!parsed.ok) {
    const message = parsed.violations.join(" ");
    throw found ? new BadRequestError(message) : new NotFoundError(message);
  }
  const { experiment, phaseIndex, phase, exposureQuery } = parsed;
  const variationKeys = parsed.variations.map((variation) => variation.key);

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
    variations: (parsed.variations.length
      ? parsed.variations
      : experiment.variations
    ).map(({ id, key, name }) => ({ id, key, name })),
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
