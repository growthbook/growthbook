import isEqual from "lodash/isEqual";
import { DEFAULT_PROPER_PRIOR_STDDEV } from "shared/constants";
import {
  ExperimentMetricInterface,
  getRowFilterViolations,
  isFactMetric,
  isFactMetricJoinable,
  isMetricJoinable,
} from "shared/experiments";
import {
  mergePowerCalculationOverrides,
  POWER_CALCULATION_LOOKBACK_WEEKS,
  resolvePowerPopulation,
} from "shared/power";
import {
  exposureQueryFiltersByExperiment,
  getExposureQueryIdentifierTypes,
} from "shared/util";
import { ExperimentSnapshotSettings } from "shared/types/experiment-snapshot";
import { PopulationDataInterface } from "shared/types/population-data";
import {
  CreatePowerCalculationBody,
  PowerCalculationInterface,
  PowerCalculationMetric,
  PowerCalculationOverrides,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import type { PopulationDataQuerySettings } from "shared/types/query";
import { UpdateProps } from "shared/types/base-model";
import { ReqContext } from "back-end/types/request";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getExperimentByTrackingKey } from "back-end/src/models/ExperimentModel";
import {
  FactTableMap,
  getFactTableMap,
} from "back-end/src/models/FactTableModel";
import { getMetricMap } from "back-end/src/models/MetricModel";
import { PopulationDataQueryRunner } from "back-end/src/queryRunners/PopulationDataQueryRunner";
import {
  getIntegrationFromDatasourceId,
  getSourceIntegrationObject,
} from "back-end/src/services/datasource";
import { PowerCalculationExperimentContext } from "back-end/src/services/powerCalculationExperiment";
import {
  buildPowerCalculationMetric,
  derivePopulationInputs,
  isPowerCalculationMetric,
  resolveInheritedSettings,
} from "back-end/src/services/power";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import { logger } from "back-end/src/util/logger";

const RUN_START_GRACE_MS = 2 * 60 * 1000;

// TODO customizable lookback window
const POPULATION_LOOKBACK_DAYS = 7 * POWER_CALCULATION_LOOKBACK_WEEKS;

export type PopulationDataRunProps = Pick<
  PopulationDataInterface,
  | "datasourceId"
  | "sourceType"
  | "sourceId"
  | "userIdType"
  | "rowFilters"
  | "trackingKey"
  | "populationId"
> & { metricIds: string[] };

/**
 * Creates a PopulationData document and starts its queries. Shared by the
 * legacy POST /population-data route and power calculations. Whether an
 * earlier result can be reused is the caller's decision.
 */
export async function startPopulationDataRun(
  context: ReqContext,
  integration: SourceIntegrationInterface,
  {
    metricIds,
    datasourceId,
    sourceType,
    sourceId,
    userIdType,
    rowFilters,
    trackingKey,
    populationId,
  }: PopulationDataRunProps,
  {
    metricMap,
    factTableMap,
  }: {
    metricMap?: Map<string, ExperimentMetricInterface>;
    factTableMap?: FactTableMap;
  } = {},
): Promise<PopulationDataQueryRunner> {
  const today = new Date();
  const lookbackStart = new Date(today);
  lookbackStart.setDate(lookbackStart.getDate() - POPULATION_LOOKBACK_DAYS);

  const snapshotSettings: ExperimentSnapshotSettings = {
    dimensions: [],
    metricSettings: [],
    goalMetrics: metricIds,
    secondaryMetrics: [],
    guardrailMetrics: [],
    activationMetric: null,
    defaultMetricPriorSettings: {
      proper: false,
      mean: 0,
      stddev: DEFAULT_PROPER_PRIOR_STDDEV,
      override: false,
    },
    regressionAdjustmentEnabled: false,
    attributionModel: "firstExposure",
    experimentId: "",
    queryFilter: "",
    segment: "",
    skipPartialData: false,
    datasourceId,
    exposureQueryId: "",
    startDate: lookbackStart,
    endDate: today,
    variations: [],
  };

  const populationSettings: PopulationDataQuerySettings = {
    startDate: lookbackStart,
    endDate: today,
    userIdType,
    sourceType,
    sourceId,
    ...(rowFilters?.length ? { rowFilters } : {}),
    ...(trackingKey ? { trackingKey } : {}),
    ...(populationId ? { populationId } : {}),
  };

  const model = await context.models.populationData.create({
    ...populationSettings,

    datasourceId,
    queries: [],
    runStarted: null,
    status: "running",

    units: [],
    metrics: [],
  });
  const queryRunner = new PopulationDataQueryRunner(
    context,
    model,
    integration,
    true,
  );

  await queryRunner
    .startAnalysis({
      populationSettings,
      snapshotSettings,
      metricMap: metricMap ?? (await getMetricMap(context)),
      factTableMap: factTableMap ?? (await getFactTableMap(context)),
    })
    .catch((e) => {
      context.models.populationData.updateById(model.id, {
        status: "error",
        error: e.message,
      });
    });

  return queryRunner;
}

/* -------------------------------------------------- settings from a request */

type SettingsFields = Pick<
  PowerCalculationInterface,
  | "project"
  | "datasourceId"
  | "population"
  | "metrics"
  | "variationWeights"
  | "coverage"
  | "overrides"
  | "statsEngineSettings"
  | "alpha"
>;

function pruneOverrides(
  overrides: PowerCalculationOverrides,
  metricIds: string[],
): PowerCalculationOverrides {
  const metrics = Object.fromEntries(
    Object.entries(overrides.metrics ?? {}).filter(([id]) =>
      metricIds.includes(id),
    ),
  );
  return {
    ...(overrides.usersPerWeek !== undefined
      ? { usersPerWeek: overrides.usersPerWeek }
      : {}),
    ...(Object.keys(metrics).length ? { metrics } : {}),
  };
}

/**
 * Resolves a create or update body into the fields that get stored: checks
 * the population against its data source, fills each metric from its
 * definition, and resolves stats settings on the server.
 */
export async function buildPowerCalculationSettings(
  context: ReqContext,
  {
    body,
    existing,
    experimentContext,
    metricMap: providedMetricMap,
  }: {
    body: CreatePowerCalculationBody | UpdatePowerCalculationBody;
    existing?: PowerCalculationInterface;
    experimentContext?: PowerCalculationExperimentContext;
    metricMap?: Map<string, ExperimentMetricInterface>;
  },
): Promise<{
  settings: SettingsFields;
  needsRun: boolean;
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
}> {
  const population = body.population ?? existing?.population;
  if (!population) {
    return context.throwBadRequestError("A population is required");
  }

  const metricMap = providedMetricMap ?? (await getMetricMap(context));
  const factTableMap = await getFactTableMap(context);

  const experiment = experimentContext?.experiment;

  // An experiment-linked calculation lives in the experiment's Project.
  const project = experiment
    ? experiment.project || undefined
    : (("project" in body ? body.project : undefined) ?? existing?.project);

  // The data source is the experiment's, or follows from the population.
  if (experiment) {
    if (!experiment.datasource) {
      return context.throwBadRequestError(
        "The experiment needs a Data Source before power can be calculated",
      );
    }
    if (body.datasourceId && body.datasourceId !== experiment.datasource) {
      return context.throwBadRequestError(
        "The Data Source must be the experiment's Data Source",
      );
    }
  }
  let datasourceId = experiment
    ? experiment.datasource
    : (body.datasourceId ?? existing?.datasourceId);
  switch (population.type) {
    case "manual":
      break;
    case "factTable": {
      const factTable = factTableMap.get(population.factTableId);
      if (!factTable) {
        return context.throwBadRequestError("Fact Table not found");
      }
      if (!factTable.userIdTypes.includes(population.userIdType)) {
        return context.throwBadRequestError(
          `Fact Table "${factTable.name}" does not have identifier type "${population.userIdType}"`,
        );
      }
      if (experiment && factTable.datasource !== experiment.datasource) {
        return context.throwBadRequestError(
          "The Fact Table is not in the experiment's Data Source",
        );
      }
      if (body.datasourceId && body.datasourceId !== factTable.datasource) {
        return context.throwBadRequestError(
          "The Fact Table is not in the selected Data Source",
        );
      }
      // Column names reach the warehouse unquoted, and this route only
      // requires runQueries.
      const violations = getRowFilterViolations(
        factTable,
        population.rowFilters,
      );
      if (violations.length) {
        return context.throwBadRequestError(violations.join(". "));
      }
      datasourceId = factTable.datasource;
      break;
    }
    case "exposureQuery": {
      if (!datasourceId) {
        return context.throwBadRequestError(
          "A Data Source is required for an experiment assignment query",
        );
      }
      const datasource = await getDataSourceById(context, datasourceId);
      const exposureQuery = datasource?.settings?.queries?.exposure?.find(
        (q) => q.id === population.exposureQueryId,
      );
      if (!exposureQuery) {
        return context.throwBadRequestError(
          "Experiment assignment query not found",
        );
      }
      if (
        !getExposureQueryIdentifierTypes(exposureQuery).includes(
          population.userIdType,
        )
      ) {
        return context.throwBadRequestError(
          `Experiment assignment query "${exposureQuery.name}" does not have identifier type "${population.userIdType}"`,
        );
      }
      // Without a key the query covers every experiment the assignment
      // query knows, which a query that filters on {{experimentId}} cannot
      // do: its template would be filled with a match-all and return no
      // rows.
      if (
        !population.trackingKey &&
        exposureQueryFiltersByExperiment(exposureQuery)
      ) {
        return context.throwBadRequestError(
          `Experiment assignment query "${exposureQuery.name}" filters by experiment. Choose a past experiment to use its units.`,
        );
      }
      // The key names a past experiment, and it reaches the assignment
      // query's template verbatim, so it must be one of the org's own that
      // the caller can read, not free text.
      if (population.trackingKey) {
        const pastExperiment = await getExperimentByTrackingKey(
          context,
          population.trackingKey,
        );
        if (!pastExperiment) {
          return context.throwBadRequestError(
            `No experiment with tracking key "${population.trackingKey}" was found`,
          );
        }
        if (pastExperiment.datasource !== datasourceId) {
          return context.throwBadRequestError(
            "The past experiment uses a different Data Source",
          );
        }
      }
      break;
    }
    case "population": {
      // Returns null when the user cannot read the Population.
      const savedPopulation = await context.models.populations.getById(
        population.populationId,
      );
      if (!savedPopulation) {
        return context.throwBadRequestError("Population not found");
      }
      const resolved = resolvePowerPopulation(savedPopulation, {
        // An experiment's Data Source is fixed; otherwise the Population's is used.
        datasource: experiment?.datasource ?? savedPopulation.datasource,
        userIdType: population.userIdType,
      });
      if (!resolved.ok) {
        return context.throwBadRequestError(resolved.violations.join(" "));
      }
      if (!factTableMap.get(resolved.step.source.factTableId)) {
        return context.throwBadRequestError(
          "The Population's Fact Table was not found",
        );
      }
      datasourceId = savedPopulation.datasource;
      break;
    }
  }

  // Metrics: an experiment's goal metrics, as stored on the experiment now.
  // Otherwise the ones named in the request, or the existing set.
  let metricIds: string[];
  if (experimentContext) {
    metricIds = experimentContext.sync.goalMetricIds;
    if (!metricIds.length) {
      return context.throwBadRequestError(
        "Add goal metrics to the experiment before calculating power",
      );
    }
    const others = Object.keys(body.metrics ?? {}).filter(
      (id) => !metricIds.includes(id),
    );
    if (others.length) {
      return context.throwBadRequestError(
        `Not goal metrics of this experiment: ${others.join(", ")}`,
      );
    }
  } else {
    metricIds = body.metrics
      ? Object.keys(body.metrics)
      : Object.keys(existing?.metrics ?? {});
    if (!metricIds.length) {
      return context.throwBadRequestError("Select at least one metric");
    }
  }

  const metrics: Record<string, PowerCalculationMetric> = {};
  metricIds.forEach((id) => {
    const metric = metricMap.get(id);
    if (!metric) {
      return context.throwBadRequestError(`Metric not found: ${id}`);
    }
    if (!isPowerCalculationMetric(metric)) {
      return context.throwBadRequestError(
        `Quantile metrics are not supported: ${metric.name}`,
      );
    }
    if (datasourceId && metric.datasource !== datasourceId) {
      return context.throwBadRequestError(
        `Metric "${metric.name}" is not in the population's Data Source`,
      );
    }
    metrics[id] = buildPowerCalculationMetric({
      metric,
      organization: context.org,
      input: body.metrics?.[id],
      existing: existing?.metrics[id],
      defaultEffectSize: experimentContext?.defaultEffectSizes[id],
    });
  });

  const projectDoc = project
    ? ((await context.models.projects.getById(project)) ?? undefined)
    : undefined;

  const settings: SettingsFields = {
    ...(project ? { project } : {}),
    ...(datasourceId ? { datasourceId } : {}),
    population,
    metrics,
    // Default to the experiment's split; changing it here is a what-if that
    // is never written back to the experiment.
    variationWeights: body.variationWeights ??
      existing?.variationWeights ??
      experimentContext?.sync.variationWeights ?? [0.5, 0.5],
    coverage:
      body.coverage ??
      existing?.coverage ??
      experimentContext?.sync.coverage ??
      1,
    overrides: pruneOverrides(
      mergePowerCalculationOverrides(
        existing?.overrides ?? {},
        body.overrides ?? {},
      ),
      metricIds,
    ),
    ...resolveInheritedSettings({
      organization: context.org,
      project: projectDoc,
      experiment,
    }),
  };

  // A query is needed when the population changed, a metric was added that
  // has never been measured, or the last run did not succeed.
  const needsRun =
    population.type !== "manual" &&
    (!existing ||
      existing.status !== "success" ||
      !existing.measured ||
      !isEqual(existing.population, population) ||
      existing.datasourceId !== datasourceId ||
      metricIds.some((id) => !(id in (existing.measured?.metrics ?? {}))));

  // The queries count each metric per unit of the population's identifier
  // type, so every metric must have it or reach it through an identifier
  // join. Checked before a run, to name the metrics in place of the query
  // builder's error.
  if (needsRun && datasourceId) {
    const datasource = await getDataSourceById(context, datasourceId);
    const unjoinable = metricIds
      .map((id) => metricMap.get(id))
      .filter((metric): metric is ExperimentMetricInterface => !!metric)
      .filter((metric) =>
        isFactMetric(metric)
          ? !isFactMetricJoinable(
              metric,
              population.userIdType,
              (id) => factTableMap.get(id),
              datasource?.settings,
            )
          : !isMetricJoinable(
              metric.userIdTypes ?? [],
              population.userIdType,
              datasource?.settings,
            ),
      );
    if (datasource && unjoinable.length) {
      return context.throwBadRequestError(
        `${unjoinable.map((m) => `"${m.name}"`).join(", ")} cannot be measured per "${population.userIdType}". Choose another identifier type, or add an identifier join for it to the Data Source.`,
      );
    }
  }

  return { settings, needsRun, metricMap, factTableMap };
}

/* ------------------------------------------------------------------ running */

type PopulationDataSource = Pick<
  PopulationDataRunProps,
  | "sourceType"
  | "sourceId"
  | "userIdType"
  | "rowFilters"
  | "trackingKey"
  | "populationId"
>;

// What the population queries read from, or null when nothing is queried.
// A saved Population is resolved here, each time the queries start, so a run
// uses its definition as it is now and the PopulationData records what ran.
async function getPopulationDataSource(
  context: ReqContext,
  calc: PowerCalculationInterface,
): Promise<PopulationDataSource | null> {
  const { population } = calc;
  switch (population.type) {
    case "factTable":
      return {
        sourceType: "factTable",
        sourceId: population.factTableId,
        userIdType: population.userIdType,
        rowFilters: population.rowFilters,
      };
    case "exposureQuery":
      return {
        sourceType: "exposureQuery",
        sourceId: population.exposureQueryId,
        userIdType: population.userIdType,
        trackingKey: population.trackingKey,
      };
    case "population": {
      const savedPopulation = await context.models.populations.getById(
        population.populationId,
      );
      if (!savedPopulation) {
        throw new Error(
          "The Population this calculation uses was deleted or can no longer be read",
        );
      }
      const resolved = resolvePowerPopulation(savedPopulation, {
        datasource: calc.datasourceId ?? savedPopulation.datasource,
        userIdType: population.userIdType,
      });
      if (!resolved.ok) {
        throw new Error(resolved.violations.join(" "));
      }
      return {
        sourceType: "factTable",
        sourceId: resolved.step.source.factTableId,
        userIdType: population.userIdType,
        rowFilters: resolved.step.rowFilters,
        populationId: population.populationId,
      };
    }
    case "manual":
      return null;
  }
}

/**
 * Brings a running calculation up to date with its PopulationData. Safe to
 * call any number of times; does nothing unless the queries have finished.
 */
export async function finalizePowerCalculation(
  context: ReqContext,
  calc: PowerCalculationInterface,
): Promise<PowerCalculationInterface> {
  if (calc.status !== "running") return calc;

  // Conditioned on the run it was computed from: a refresh in between swaps
  // in a new PopulationData, and the old results must not complete it. The
  // permission gate is skipped because this is bookkeeping for a run that was
  // authorized when it started, and a reader's GET has to be able to do it.
  const updated = await context.models.powerCalculations.updateWithCas(
    calc.id,
    ["status", "populationDataId"],
    (fresh) => getFinalizeChanges(context, fresh),
    { dangerouslyBypassCanUpdate: true },
  );
  if (updated) return updated;
  return (await context.models.powerCalculations.getById(calc.id)) ?? calc;
}

async function getFinalizeChanges(
  context: ReqContext,
  calc: PowerCalculationInterface,
): Promise<UpdateProps<PowerCalculationInterface> | null> {
  if (calc.status !== "running") return null;

  if (!calc.populationDataId) {
    // Created but its queries never started, e.g. the process stopped in
    // between. Give a request in flight time to get there first.
    if (Date.now() - calc.dateUpdated.getTime() < RUN_START_GRACE_MS) {
      return null;
    }
    return {
      status: "error",
      error: "The queries for this calculation did not start. Run it again.",
    };
  }

  const populationData = await context.models.populationData.getById(
    calc.populationDataId,
  );
  if (!populationData) {
    return {
      status: "error",
      error: "The query results for this calculation could not be found",
    };
  }
  if (populationData.status === "running") return null;
  if (populationData.status === "error") {
    return {
      status: "error",
      error: populationData.error || "Error running one or more queries",
    };
  }

  const metricTypes = Object.fromEntries(
    Object.entries(calc.metrics).map(([id, m]) => [id, m.type]),
  );
  return {
    status: "success",
    error: undefined,
    measured: derivePopulationInputs(populationData, metricTypes),
  };
}

/**
 * Starts the population queries for a calculation and returns it in its new
 * state. The query runner keeps driving the queries after the request has
 * been answered; when they finish the calculation is finalized here, and GET
 * finalizes it too in case this process is gone by then.
 */
export async function runPowerCalculation(
  context: ReqContext,
  calc: PowerCalculationInterface,
  maps: {
    metricMap?: Map<string, ExperimentMetricInterface>;
    factTableMap?: FactTableMap;
  } = {},
): Promise<PowerCalculationInterface> {
  // Nothing to query: every value comes from the overrides. Conditioned on
  // the population still being manual, so a concurrent change to a queried
  // population (which arms a run) is not overwritten with success.
  if (calc.population.type === "manual" || !calc.datasourceId) {
    const updated = await context.models.powerCalculations.updateWithCas(
      calc.id,
      ["population", "datasourceId", "status"],
      (fresh) =>
        fresh.population.type === "manual" || !fresh.datasourceId
          ? {
              status: "success",
              error: undefined,
              populationDataId: undefined,
              measured: undefined,
            }
          : null,
    );
    return updated ?? (await latestPowerCalculation(context, calc));
  }
  const datasourceId = calc.datasourceId;

  // Every write below is for the run this call was asked to start. The
  // calculation may since have been given a new run (another update, or a
  // refresh), and that run's state must not be touched by this one.
  const ownsRun = (fresh: PowerCalculationInterface) =>
    fresh.runId === calc.runId &&
    fresh.status === "running" &&
    !fresh.populationDataId;
  const writeIfOwned = (changes: UpdateProps<PowerCalculationInterface>) =>
    context.models.powerCalculations.updateWithCas(
      calc.id,
      ["runId", "status", "populationDataId"],
      (fresh) => (ownsRun(fresh) ? changes : null),
    );

  let queryRunner: PopulationDataQueryRunner;
  try {
    const source = await getPopulationDataSource(context, calc);
    if (!source) {
      throw new Error("This calculation has no population to query");
    }
    const integration = await getIntegrationFromDatasourceId(
      context,
      datasourceId,
      true,
    );
    if (
      !context.permissions.canRunPopulationDataQueries(integration.datasource)
    ) {
      context.permissions.throwPermissionError();
    }

    queryRunner = await startPopulationDataRun(
      context,
      integration,
      {
        ...source,
        datasourceId,
        metricIds: Object.keys(calc.metrics),
      },
      maps,
    );
  } catch (e) {
    // Record the failure on the calculation so it is not left in running.
    await writeIfOwned({
      status: "error",
      error: e.message || "The queries could not be started",
      populationDataId: undefined,
      measured: undefined,
    });
    throw e;
  }

  const running = await writeIfOwned({
    status: "running",
    error: undefined,
    populationDataId: queryRunner.model.id,
    measured: undefined,
  });
  if (!running) {
    // Replaced while the queries were starting: they belong to no
    // calculation now, so stop them and report the run that took over.
    await queryRunner.cancelQueries();
    return latestPowerCalculation(context, calc);
  }

  const finalize = async () => {
    try {
      const latest = await context.models.powerCalculations.getById(calc.id);
      if (latest) await finalizePowerCalculation(context, latest);
    } catch (e) {
      logger.error(e, "Failed to finalize power calculation " + calc.id);
    }
  };
  // Not awaited. Failures are stored on the PopulationData, which finalize
  // reads, so both outcomes take the same path.
  queryRunner.waitForResults().then(finalize, finalize);

  // Cached queries can finish before startAnalysis returns.
  return finalizePowerCalculation(context, running);
}

async function latestPowerCalculation(
  context: ReqContext,
  calc: PowerCalculationInterface,
): Promise<PowerCalculationInterface> {
  const latest = await context.models.powerCalculations.getById(calc.id);
  return latest ? finalizePowerCalculation(context, latest) : calc;
}

/**
 * Stops the warehouse queries of a population run. Needs the query permission
 * on the Data Source, checked before anything is killed. Writes nothing.
 */
export async function cancelPopulationDataQueries(
  context: ReqContext,
  populationDataId: string,
): Promise<void> {
  const populationData =
    await context.models.populationData.getById(populationDataId);
  if (!populationData) return;
  const datasource = await getDataSourceById(
    context,
    populationData.datasourceId,
  );
  if (!datasource) {
    return context.throwNotFoundError(
      "Could not cancel query, Data Source not found",
    );
  }
  if (!context.permissions.canRunPopulationDataQueries(datasource)) {
    context.permissions.throwPermissionError();
  }
  const integration = getSourceIntegrationObject(context, datasource);
  const queryRunner = new PopulationDataQueryRunner(
    context,
    populationData,
    integration,
  );
  await queryRunner.cancelQueries();
}

export async function cancelPowerCalculation(
  context: ReqContext,
  calc: PowerCalculationInterface,
): Promise<PowerCalculationInterface> {
  if (calc.status !== "running" || !calc.populationDataId) return calc;
  const cancelled = calc.populationDataId;

  await cancelPopulationDataQueries(context, cancelled);

  // Bookkeeping for the run whose queries were just stopped, and only that
  // one: a run that replaced it meanwhile is still going. The permission
  // gate is skipped because the query permission above is what allows a
  // cancellation; the calculation's own edit permission (experiment edit,
  // for a linked one) is deliberately not required to stop queries.
  const updated = await context.models.powerCalculations.updateWithCas(
    calc.id,
    ["status", "populationDataId"],
    (fresh) =>
      fresh.status === "running" && fresh.populationDataId === cancelled
        ? { status: "error", error: "The queries were cancelled" }
        : null,
    { dangerouslyBypassCanUpdate: true },
  );
  return (
    updated ?? (await context.models.powerCalculations.getById(calc.id)) ?? calc
  );
}
