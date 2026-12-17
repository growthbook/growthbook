import {
  ExplorationConfig,
  explorationConfigValidator,
  internalExplorationConfigValidator,
  ProductAnalyticsExploration,
  ExplorationCacheQuery,
  factMetricValidator,
  PopulationQueryInput,
  PopulationStep,
  isSavedExplorationPopulation,
} from "shared/validators";
import {
  getPopulationExperimentIds,
  getPopulationFactTableIds,
  getPopulationRuleViolations,
  getSinglePopulationStep,
  isPopulationStepOfType,
} from "shared/populations";
import { pick } from "lodash";
import {
  calculateProductAnalyticsDateRange,
  EXPLORATION_METRIC_QUERY_FIELDS,
  encodeExplorationConfig,
  explorationConfigReferencesColumn,
  getExplorationPopulationViolations,
  hasTimestampColumn,
  isFunnelSupportedDatasourceType,
  isJourneySupportedDatasourceType,
  buildFactTableStepQueryInput,
  checkSavedPopulation,
  getExperimentPreviewValue,
  getExperimentPreviewPopulation,
  withRequestedDisplayConfig,
} from "shared/enterprise";
import {
  journeyMinUnusedLookahead,
  validateJourneyDataset,
  validateJourneyStepColumns,
} from "shared/journeys";
import {
  ColumnCachedExplorations,
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import { DataSourceInterface } from "shared/types/datasource";
import {
  getFactTable,
  getFactTablesByIds,
} from "back-end/src/models/FactTableModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  BadRequestError,
  NotFoundError,
  getErrorMessage,
} from "back-end/src/util/errors";
import { logger } from "back-end/src/util/logger";
import {
  getDatasourceIdentifierQuote,
  getIntegrationSqlDialect,
  getSourceIntegrationObject,
} from "back-end/src/services/datasource";
import SqlIntegration from "back-end/src/integrations/SqlIntegration";
import { assertReadOnlySqlTemplate } from "back-end/src/util/sql";
import { ProductAnalyticsExplorationQueryRunner } from "back-end/src/queryRunners/ProductAnalyticsExplorationQueryRunner";
import { ApiReqContext } from "back-end/types/api";
import { ReqContext } from "back-end/types/request";
import { APP_ORIGIN } from "back-end/src/util/secrets";
import { FactMetricModel } from "back-end/src/models/FactMetricModel";
import { buildExperimentExposureStepQueryInput } from "./product-analytics-populations";

// Max time to wait synchronously for an exploration's queries before
// returning the in-progress model and letting the frontend poll for the
// result. Bounds request latency for heavy funnel/metric queries over large
// event tables.
const PRODUCT_ANALYTICS_SYNC_TIMEOUT_MS = 5000;

type ExplorationCacheKeys = {
  population: PopulationQueryInput | null;
  populationExperimentIds: string[];
  savedFactMetrics: FactMetricInterface[];
  metricDefinitions: Map<string, object>;
};

// Loaded before any cache lookup, which is keyed on the population's
// definition and on each saved metric's query fields: edits to either don't
// serve stale results, but a metric rename still hits.
export async function loadExplorationCacheKeys(
  context: ReqContext | ApiReqContext,
  config: ExplorationConfig,
  // Pass the Data Source when it's already loaded.
  datasource?: DataSourceInterface,
): Promise<ExplorationCacheKeys> {
  const populationStep = await getPopulationStep(context, config);
  const population = populationStep
    ? await buildPopulationQueryInput(
        context,
        config,
        populationStep,
        datasource,
      )
    : null;
  const dataset = config.dataset;
  const savedFactMetrics =
    dataset?.type === "metric"
      ? await context.models.factMetrics.getByIds(
          dataset.values
            .filter((value) => !value.draftMetric)
            .map((value) => value.metricId),
        )
      : [];
  const metricDefinitions = new Map<string, object>(
    savedFactMetrics.map((fm) => [
      fm.id,
      pick(fm, EXPLORATION_METRIC_QUERY_FIELDS),
    ]),
  );
  return {
    population,
    populationExperimentIds: populationStep
      ? getPopulationExperimentIds([populationStep.step])
      : [],
    savedFactMetrics,
    metricDefinitions,
  };
}

async function buildPopulationQueryInput(
  context: ReqContext | ApiReqContext,
  config: ExplorationConfig,
  { step, unit }: PopulationStepForUnit,
  datasource?: DataSourceInterface,
): Promise<PopulationQueryInput> {
  if (isPopulationStepOfType(step, "factTable")) {
    return buildFactTableStepQueryInput(step, unit);
  }
  const populationDatasource =
    datasource ?? (await getDataSourceById(context, config.datasource));
  if (!populationDatasource) {
    throw new NotFoundError("Datasource not found");
  }
  return buildExperimentExposureStepQueryInput(
    context,
    step,
    unit,
    populationDatasource,
  );
}

type PopulationStepForUnit = { step: PopulationStep; unit: string };

// Checked before any cache lookup, so a deleted, unreadable or mismatched
// population can't serve cached results. Fact Table previews have no step.
async function getPopulationStep(
  context: ReqContext | ApiReqContext,
  config: ExplorationConfig,
): Promise<PopulationStepForUnit | null> {
  const { dataset } = config;
  const previewValue = getExperimentPreviewValue(dataset);
  if (previewValue) {
    if (!previewValue.unit) {
      throw new BadRequestError("Population unit is required.");
    }
    return {
      step: {
        source: previewValue.source,
        phase: previewValue.phase,
        variationIds: previewValue.variationIds,
      },
      unit: previewValue.unit,
    };
  }
  if (dataset.type !== "metric" || !dataset.population) return null;

  const { population } = dataset;
  if (!isSavedExplorationPopulation(population)) {
    const step = getSinglePopulationStep(population);
    if (!step) {
      throw new BadRequestError(
        "Ad-hoc populations currently support a single experiment exposure step.",
      );
    }
    return { step, unit: population.unit };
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

// The latest successful result for a config, or null. Only reads: the model
// returns results only to users who can read the Data Source.
export async function findCachedProductAnalyticsExploration(
  context: ReqContext | ApiReqContext,
  config: ExplorationConfig,
  {
    population,
    metricDefinitions,
  }: Pick<ExplorationCacheKeys, "population" | "metricDefinitions">,
): Promise<ProductAnalyticsExploration | null> {
  const existing =
    await context.models.analyticsExplorations.findLatestByConfig(config, {
      population,
      metricDefinitions,
      // Every journey request needs one unused frontier level to project a
      // display payload. Prefix cache hits are reused; a miss runs SQL with
      // the full lookahead still in the dataset.
      minUnusedLookahead:
        config.dataset?.type === "journey"
          ? journeyMinUnusedLookahead(config.dataset.lookaheadDepth, "one")
          : undefined,
    });
  return existing ? withRequestedDisplayConfig(existing, config) : null;
}

export async function runProductAnalyticsExploration(
  context: ReqContext | ApiReqContext,
  config: ExplorationConfig,
  options: ExplorationCacheQuery & {
    // Only the internal app endpoint (metric editor preview) may run unsaved
    // `draftMetric` definitions; every other caller gets them stripped.
    allowDraftMetrics?: boolean;
  },
): Promise<ProductAnalyticsExploration | null> {
  config = (
    options.allowDraftMetrics
      ? internalExplorationConfigValidator
      : explorationConfigValidator
  ).parse(config);

  const dataset = config.dataset;
  if (!dataset) {
    throw new BadRequestError("Dataset is required");
  }
  if (config.chartType === "rawTable") {
    if (dataset.type !== "sql") {
      throw new BadRequestError("Raw tables require a SQL dataset");
    }
    if (config.dimensions.length > 0 || dataset.values.length > 0) {
      throw new BadRequestError(
        "Raw tables cannot include grouped dimensions or aggregate values",
      );
    }
  }

  const datasource = await getDataSourceById(context, config.datasource);
  if (!datasource) {
    throw new NotFoundError("Datasource not found");
  }
  // Before the cache lookup and any warehouse query (draft row filters are
  // validated against the warehouse below).
  if (
    !context.permissions.canRunProductAnalyticsExplorationQueries(
      datasource,
      dataset.type,
    )
  ) {
    context.permissions.throwPermissionError();
  }

  const cacheKeys = await loadExplorationCacheKeys(context, config, datasource);
  const {
    population,
    populationExperimentIds,
    savedFactMetrics,
    metricDefinitions,
  } = cacheKeys;
  // An experiment's members can only join during its phase, which may have
  // ended long before the requested dates.
  const experimentPreview = getExperimentPreviewPopulation(config, population);
  if (experimentPreview) {
    config = {
      ...config,
      dateRange: {
        predefined: "customDateRange",
        startDate: experimentPreview.phase.startDate,
        endDate: experimentPreview.phase.endDate ?? new Date().toISOString(),
      },
    };
  }

  if (options.cache !== "never") {
    const existing = await findCachedProductAnalyticsExploration(
      context,
      config,
      cacheKeys,
    );
    if (existing) return existing;
  }

  if (options.cache === "required") {
    return null;
  }

  // If no existing exploration, create a new one
  const metricMap: Map<string, FactMetricInterface> = new Map();
  const factTableMap: Map<string, FactTableInterface> = new Map();

  if (dataset.type === "fact_table") {
    if (!dataset.factTableId) {
      throw new BadRequestError("Fact table ID is required");
    }
    const factTable = await getFactTable(context, dataset.factTableId);
    if (!factTable) {
      throw new NotFoundError("Fact table not found");
    }
    factTableMap.set(factTable.id, factTable);

    if (factTable.datasource !== datasource.id) {
      throw new BadRequestError(
        "Fact table must belong to the same datasource as the exploration",
      );
    }
  } else if (dataset.type === "metric") {
    // Populate fact metric map
    const metricIds = dataset.values.map((value) => value.metricId);
    if (!metricIds.length) {
      throw new BadRequestError("No metrics provided");
    }
    if (
      dataset.values.some((value) => value.draftMetric) &&
      (dataset.values.length !== 1 || metricIds[0] !== "fact__preview")
    ) {
      throw new BadRequestError(
        "A draft preview must contain only fact__preview",
      );
    }

    const factMetrics = [...savedFactMetrics];
    for (const value of dataset.values) {
      if (!value.draftMetric) continue;
      factMetrics.push(
        factMetricValidator.parse({
          ...value.draftMetric,
          compoundSettings: null,
          id: value.metricId,
          organization: context.org.id,
          dateCreated: new Date(0),
          dateUpdated: new Date(0),
        }),
      );
    }
    // `getByIds` just omits what it cannot find, and an id that resolves to
    // nothing contributes no datasource — which reads downstream as a mismatch.
    const foundIds = new Set(factMetrics.map((fm) => fm.id));
    const missingIds = metricIds.filter((id) => !foundIds.has(id));
    if (missingIds.length) {
      throw new NotFoundError(`Metric not found: ${missingIds.join(", ")}`);
    }
    factMetrics.forEach((fm) => metricMap.set(fm.id, fm));

    // Populate fact table map
    const factTableIds = new Set<string>();
    factMetrics.forEach((fm) => {
      if (fm.numerator?.factTableId) {
        factTableIds.add(fm.numerator.factTableId);
      }
      if (fm.metricType === "ratio" && fm.denominator?.factTableId) {
        factTableIds.add(fm.denominator.factTableId);
      }
    });
    const factTables = await getFactTablesByIds(
      context,
      Array.from(factTableIds),
    );
    factTables.forEach((ft) => factTableMap.set(ft.id, ft));

    if (population) {
      const violations = getExplorationPopulationViolations({
        population,
        isSaved:
          !!dataset.population &&
          isSavedExplorationPopulation(dataset.population),
        values: dataset.values,
        dimensions: config.dimensions,
        datasource: datasource.id,
        metricMap,
        factTableMap,
      });
      if (violations.length) {
        throw new BadRequestError(violations.join(" "));
      }
    }

    for (const value of dataset.values) {
      if (!value.draftMetric) continue;
      const metric = metricMap.get(value.metricId);
      if (!metric) throw new NotFoundError("Draft metric not found");
      // A draft is user-authored SQL, gated like saving a new fact metric.
      if (!context.permissions.canCreateFactMetric(metric)) {
        context.permissions.throwPermissionError();
      }
      try {
        await FactMetricModel.validateFactMetric(
          metric,
          null,
          factTableMap,
          context,
        );
      } catch (e) {
        throw new BadRequestError(e instanceof Error ? e.message : String(e));
      }
    }

    // Populate datasource
    const datasourceIds = new Set(factMetrics.map((fm) => fm.datasource));
    if (datasourceIds.size > 1) {
      throw new BadRequestError(
        "All metrics must belong to the same datasource",
      );
    }
    if (!datasourceIds.has(datasource.id)) {
      throw new BadRequestError(
        "Metrics must belong to the same datasource as the exploration",
      );
    }
  } else if (dataset.type === "data_source") {
    if (!hasTimestampColumn(dataset.timestampColumn)) {
      throw new BadRequestError("Timestamp column is required");
    }
  } else if (dataset.type === "sql") {
    if (!dataset.sql.trim()) {
      throw new BadRequestError("SQL query is required");
    }
    const dialect = getIntegrationSqlDialect(
      getSourceIntegrationObject(context, datasource),
    );
    if (!dialect) {
      throw new BadRequestError(
        "This Data Source does not support SQL queries",
      );
    }
    try {
      assertReadOnlySqlTemplate(
        dataset.sql,
        calculateProductAnalyticsDateRange(config.dateRange),
        dialect,
      );
    } catch (e) {
      throw new BadRequestError(getErrorMessage(e));
    }
    if (hasTimestampColumn(dataset.timestampColumn)) {
      if (!dataset.columnTypes[dataset.timestampColumn]) {
        throw new BadRequestError(
          "Timestamp column must exist in query results",
        );
      }
      if (dataset.columnTypes[dataset.timestampColumn] !== "date") {
        throw new BadRequestError(
          "Timestamp column must be a date or timestamp",
        );
      }
    } else {
      if (
        config.chartType === "line" ||
        config.chartType === "area" ||
        config.chartType === "timeseries-table"
      ) {
        throw new BadRequestError(
          "Time-series charts require a timestamp column",
        );
      }
      if (
        config.dimensions.some(
          (dimension) => dimension.dimensionType === "date",
        )
      ) {
        throw new BadRequestError("Date dimensions require a timestamp column");
      }
      if (
        dataset.values.some((value) => value.valueColumn === "$$distinctDates")
      ) {
        throw new BadRequestError(
          "Distinct date values require a timestamp column",
        );
      }
    }
  } else if (dataset.type === "funnel") {
    if (dataset.steps.length < 2) {
      throw new BadRequestError("Funnels require at least two steps");
    }
    if (!dataset.unit) {
      throw new BadRequestError("Funnel unit is required");
    }
    const unit = dataset.unit;

    // D-PA2: the funnel explorer launches on a validated subset of warehouse
    // types. Reject datasources whose funnel SQL hasn't been execution-verified
    // yet, rather than running SQL that may be invalid on that engine. Expand
    // the allowlist as each type is tested.
    if (!isFunnelSupportedDatasourceType(datasource.type)) {
      throw new BadRequestError(
        "Funnel explorations aren't supported for this data source yet. Supported warehouses will expand as each is validated.",
      );
    }

    // Load every fact table referenced by any funnel step. We don't fold
    // ids into a Set first because the order in `dataset.steps` is
    // significant for SQL generation; getFactTablesByIds dedupes for us.
    const factTableIds = Array.from(
      new Set(dataset.steps.map((s) => s.factTableId).filter(Boolean)),
    );
    if (
      factTableIds.length === 0 ||
      dataset.steps.some((step) => !step.factTableId)
    ) {
      throw new BadRequestError("Funnel steps require fact tables");
    }
    const factTables = await getFactTablesByIds(context, factTableIds);
    factTables.forEach((ft) => factTableMap.set(ft.id, ft));
    for (const id of factTableIds) {
      const ft = factTableMap.get(id);
      if (!ft) {
        throw new NotFoundError(`Fact table ${id} not found`);
      }
      if (ft.datasource !== datasource.id) {
        throw new BadRequestError(
          "Funnel fact tables must belong to the same datasource as the exploration",
        );
      }
      if (!ft.userIdTypes.includes(unit)) {
        throw new BadRequestError(
          `Funnel unit "${unit}" must exist on every step's fact table`,
        );
      }
    }
  } else if (dataset.type === "journey") {
    // Every dataset-shape rule lives in validateJourneyDataset so the SQL
    // builder and the explorer's Run button can't drift from this endpoint.
    const errors = validateJourneyDataset(dataset, config.dimensions[0]);
    if (errors.length) {
      throw new BadRequestError(errors.join(" "));
    }
    if (!isJourneySupportedDatasourceType(datasource.type)) {
      throw new BadRequestError(
        "User Journey explorations aren't supported for this Data Source yet. Supported warehouses will expand as each is validated.",
      );
    }
    const factTable = await getFactTable(context, dataset.factTableId ?? "");
    if (!factTable) {
      throw new NotFoundError("Fact table not found");
    }
    factTableMap.set(factTable.id, factTable);
    if (factTable.datasource !== datasource.id) {
      throw new BadRequestError(
        "Fact Table must belong to the same Data Source as the exploration",
      );
    }
    const columnErrors = validateJourneyStepColumns(dataset, factTable);
    if (columnErrors.length) {
      throw new BadRequestError(columnErrors.join(" "));
    }
    if (dataset.unit && !factTable.userIdTypes.includes(dataset.unit)) {
      throw new BadRequestError(
        `Journey unit "${dataset.unit}" is not a userIdType on the Fact Table`,
      );
    }
  } else if (dataset.type === "population") {
    if (!dataset.values.length) {
      throw new BadRequestError("No populations provided");
    }
    if (config.dimensions.some((d) => d.dimensionType !== "date")) {
      throw new BadRequestError(
        "Population previews can only be grouped by date",
      );
    }
    const factTables = await getFactTablesByIds(
      context,
      getPopulationFactTableIds(dataset.values),
    );
    factTables.forEach((ft) => factTableMap.set(ft.id, ft));
    // An experiment value was checked when its query input was built.
    const violations = dataset.values.flatMap((value) => {
      if (!value.unit) return [`${value.name}: Population unit is required.`];
      return getPopulationRuleViolations({
        datasource: datasource.id,
        userIdTypes: [value.unit],
        steps: [value],
        factTables,
      }).map((violation) => `${value.name}: ${violation}`);
    });
    if (violations.length) {
      throw new BadRequestError(violations.join(" "));
    }
  } else {
    throw new BadRequestError("Invalid dataset type");
  }

  const configHashes = context.models.analyticsExplorations.getConfigHashes(
    config,
    population,
    metricDefinitions,
  );
  if (!configHashes) {
    throw new BadRequestError("Invalid config");
  }

  const dateRange = calculateProductAnalyticsDateRange(config.dateRange);

  const exploration = await context.models.analyticsExplorations.create({
    config,
    datasource: datasource.id,
    configHash: configHashes.generalSettingsHash,
    valueHashes: configHashes.valueHashes,
    dateStart: dateRange.startDate.toISOString(),
    dateEnd: dateRange.endDate.toISOString(),
    queries: [],
    result: { rows: [] },
    runStarted: null,
    status: "running",
    error: null,
    populationExperimentIds,
  });

  // Start queries
  const integration = getSourceIntegrationObject(
    context,
    datasource,
    options.cache !== "never",
  );
  if (!(integration instanceof SqlIntegration)) {
    throw new BadRequestError("This Data Source does not support SQL queries");
  }

  const queryRunner = new ProductAnalyticsExplorationQueryRunner(
    context,
    exploration,
    integration,
    true,
  );

  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await queryRunner.startAnalysis({
      factTableMap,
      factMetricMap: metricMap,
      population,
    });
    // If results aren't ready within the sync budget, return the in-progress
    // exploration (status "running") instead of blocking the request. The
    // warehouse query is NOT cancelled — the QueryRunner keeps driving it and
    // persists status updates via its own background timers, so the frontend
    // shows a loading state and polls getExplorationById for the result.
    // This bounds request latency (no UI hang) without re-running the query.
    const timeout = new Promise<void>((resolve) => {
      syncTimer = setTimeout(resolve, PRODUCT_ANALYTICS_SYNC_TIMEOUT_MS);
    });
    await Promise.race([
      // Swallow a late resolve/reject so it can't surface as an unhandled
      // rejection after the timeout wins; errors are persisted to the model
      // and surfaced to the client via polling.
      queryRunner.waitForResults().catch(() => {}),
      timeout,
    ]);
  } catch (e) {
    // startAnalysis threw before it could persist an outcome. Record the
    // error, or the exploration stays "running" with nothing driving it.
    logger.error(e, `Failed to start exploration ${exploration.id}`);
    await queryRunner
      .updateModel({
        status: "failed",
        queries: queryRunner.model.queries,
        error: `Error starting queries: ${getErrorMessage(e)}`,
      })
      .then((updated) => {
        queryRunner.model = updated;
      })
      .catch((writeErr) =>
        logger.error(
          writeErr,
          `Failed to persist start error for exploration ${exploration.id}`,
        ),
      );
  } finally {
    // Clear the timer so the fast path doesn't leave a dangling timeout.
    if (syncTimer) clearTimeout(syncTimer);
  }

  return withRequestedDisplayConfig(queryRunner.model, config);
}

const DATASET_TYPE_PATH: Record<
  Exclude<ExplorationConfig["dataset"]["type"], "population">,
  string
> = {
  metric: "metrics",
  fact_table: "fact-table",
  data_source: "data-source",
  sql: "sql",
  funnel: "funnel",
  journey: "journey",
};

export function getProductAnalyticsExplorationUrl(config: ExplorationConfig) {
  if (config.dataset.type === "population") {
    throw new Error("Population previews have no explorer page");
  }
  const baseUrl = `${APP_ORIGIN}/product-analytics/explore/${DATASET_TYPE_PATH[config.dataset.type]}`;
  return `${baseUrl}?config=${encodeURIComponent(encodeExplorationConfig(config))}`;
}

const CACHED_EXPLORATIONS_LIMIT = 10;

// Cached explorations the caller can read that use `columnName`, shown as an
// advisory warning before a virtual column delete (they never block it). Every
// run writes a cache row, so re-runs that open the same Explorer page collapse
// into the newest one. Population previews have no Explorer page, so they're left out.
export async function getColumnCachedExplorations(
  context: ReqContext | ApiReqContext,
  factTable: FactTableInterface,
  columnName: string,
): Promise<ColumnCachedExplorations> {
  const [cached, identifierQuote] = await Promise.all([
    context.models.analyticsExplorations.getAllWithoutResultsForDatasource(
      factTable.datasource,
    ),
    getDatasourceIdentifierQuote(context, factTable.datasource),
  ]);

  const seenUrls = new Set<string>();
  const explorations: ColumnCachedExplorations["explorations"] = [];
  for (const e of cached) {
    const { config } = e;
    if (config.dataset.type === "population") continue;
    if (
      !explorationConfigReferencesColumn(
        config,
        factTable.id,
        columnName,
        identifierQuote,
        factTable.filters,
      )
    ) {
      continue;
    }
    const url = getProductAnalyticsExplorationUrl(config);
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);
    explorations.push({
      id: e.id,
      datasetType: config.dataset.type,
      dateUpdated: e.dateUpdated,
      url,
    });
  }

  return {
    total: explorations.length,
    explorations: explorations.slice(0, CACHED_EXPLORATIONS_LIMIT),
  };
}
