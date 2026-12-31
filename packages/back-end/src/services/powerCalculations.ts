import isEqual from "lodash/isEqual";
import {
  ExperimentMetricInterface,
  getRowFilterViolations,
  getUnjoinableMetricNames,
} from "shared/experiments";
import {
  getDetachedTargetMDEOverrides,
  getPowerSyncStatus,
  getTargetMDEsToAttach,
  isPowerCalculationMetric,
  mergePowerCalculationOverrides,
  TargetMDEOverride,
} from "shared/power";
import { resolvePowerPopulation } from "shared/enterprise";
import {
  exposureQueryFiltersByExperiment,
  getExposureQueryIdentifierTypes,
} from "shared/util";
import {
  CreatePowerCalculationBody,
  ExperimentPowerCalculationResponse,
  PowerCalculationInterface,
  PowerCalculationMetric,
  PowerCalculationOverrides,
  PowerCalculationResponse,
  PowerCalculationRunState,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import { ReqContext } from "back-end/types/request";
import { CasConflictError } from "back-end/src/models/BaseModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  getExperimentByTrackingKey,
  updateExperiment,
} from "back-end/src/models/ExperimentModel";
import {
  FactTableMap,
  getFactTableMap,
} from "back-end/src/models/FactTableModel";
import { getMetricMap } from "back-end/src/models/MetricModel";
import { POWER_CALCULATION_EXPERIMENT_INDEX } from "back-end/src/models/PowerCalculationModel";
import { PopulationDataQueryRunner } from "back-end/src/queryRunners/PopulationDataQueryRunner";
import { auditDetailsUpdate } from "back-end/src/services/audit";
import { getIntegrationFromDatasourceId } from "back-end/src/services/datasource";
import { validateExperimentChange } from "back-end/src/services/experimentChanges/changeExperimentStatus";
import {
  cancelPopulationDataQueries,
  PopulationDataRunProps,
  startPopulationDataRun,
} from "back-end/src/services/populationDataRuns";
import {
  findPowerCalculationExperimentContext,
  assertLinkedExperimentEditable,
  getPowerCalculationAccess,
  getPowerCalculationAccessBlocks,
  getPowerCalculationExperimentContext,
  PowerCalculationExperimentContext,
  throwIfBlocked,
} from "back-end/src/services/powerCalculationExperiment";
import {
  buildPowerCalculationMetric,
  computePowerCalculation,
  getPowerCalculationRunState,
  resolveInheritedSettings,
  resolvePowerCalculationPrior,
} from "back-end/src/services/power";
import { logger } from "back-end/src/util/logger";
import { isDuplicateKeyErrorForIndex } from "back-end/src/util/mongo.util";

type MetricMap = Map<string, ExperimentMetricInterface>;

const SETTINGS_KEYS = [
  "project",
  "datasourceId",
  "population",
  "metrics",
  "variationWeights",
  "coverage",
  "overrides",
  "statsEngineSettings",
  "alpha",
] as const satisfies readonly (keyof PowerCalculationInterface)[];

type SettingsFields = Pick<
  PowerCalculationInterface,
  (typeof SETTINGS_KEYS)[number]
>;

type BuiltSettings = {
  settings: SettingsFields;
  needsRun: boolean;
  factTableMap: FactTableMap;
};

type WriteContext = {
  metricMap: MetricMap;
  experimentContext: PowerCalculationExperimentContext | null;
};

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

function resolveMetrics(
  context: ReqContext,
  {
    metricIds,
    metricMap,
    stored,
    input,
    experimentContext,
  }: {
    metricIds: string[];
    metricMap: MetricMap;
    stored?: PowerCalculationInterface["metrics"];
    input?: CreatePowerCalculationBody["metrics"];
    experimentContext: PowerCalculationExperimentContext | null;
  },
): Record<string, PowerCalculationMetric> {
  const metrics: Record<string, PowerCalculationMetric> = {};
  metricIds.forEach((id) => {
    const metric = metricMap.get(id);
    if (!metric) return;
    metrics[id] = buildPowerCalculationMetric({
      metric,
      prior: resolvePowerCalculationPrior({
        metric,
        organization: context.org,
        metricOverrides: experimentContext?.experiment.metricOverrides,
      }),
      input: input?.[id],
      existing: stored?.[id],
      defaultEffectSize: experimentContext?.defaultEffectSizes[id],
    });
  });
  return metrics;
}

// A draft's analysis follows the experiment's goal metrics; once it starts, the stored list is the plan.
function resolveAgainstExperiment(
  context: ReqContext,
  calc: PowerCalculationInterface,
  { metricMap, experimentContext }: WriteContext,
): PowerCalculationInterface {
  if (!experimentContext || experimentContext.experiment.status !== "draft") {
    return calc;
  }
  const metricIds = experimentContext.sync.goalMetricIds;
  return {
    ...calc,
    metrics: resolveMetrics(context, {
      metricIds,
      metricMap,
      stored: calc.metrics,
      experimentContext,
    }),
    overrides: pruneOverrides(calc.overrides, metricIds),
  };
}

async function resolveSavedPopulation(
  context: ReqContext,
  population: Extract<
    PowerCalculationInterface["population"],
    { type: "population" }
  >,
  { datasource, notFound }: { datasource?: string; notFound: string },
) {
  const savedPopulation = await context.models.populations.getById(
    population.populationId,
  );
  if (!savedPopulation) return context.throwBadRequestError(notFound);
  const resolved = resolvePowerPopulation(savedPopulation, {
    datasource: datasource ?? savedPopulation.datasource,
    userIdType: population.userIdType,
  });
  if (!resolved.ok) {
    return context.throwBadRequestError(resolved.violations.join(" "));
  }
  return { savedPopulation, step: resolved.step };
}

async function validatePopulation(
  context: ReqContext,
  {
    population,
    experiment,
    requestedDatasourceId,
    storedDatasourceId,
    factTableMap,
  }: {
    population: PowerCalculationInterface["population"];
    experiment?: PowerCalculationExperimentContext["experiment"];
    requestedDatasourceId?: string;
    storedDatasourceId?: string;
    factTableMap: FactTableMap;
  },
): Promise<string | undefined> {
  if (
    experiment &&
    requestedDatasourceId &&
    requestedDatasourceId !== experiment.datasource
  ) {
    return context.throwBadRequestError(
      "The Data Source must be the experiment's Data Source",
    );
  }
  let datasourceId = experiment
    ? experiment.datasource
    : (requestedDatasourceId ?? storedDatasourceId);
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
      if (
        requestedDatasourceId &&
        requestedDatasourceId !== factTable.datasource
      ) {
        return context.throwBadRequestError(
          "The Fact Table is not in the selected Data Source",
        );
      }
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
      if (
        !population.trackingKey &&
        exposureQueryFiltersByExperiment(exposureQuery)
      ) {
        return context.throwBadRequestError(
          `Experiment assignment query "${exposureQuery.name}" filters by experiment. Choose a past experiment to use its units.`,
        );
      }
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
      const { savedPopulation, step } = await resolveSavedPopulation(
        context,
        population,
        {
          datasource: experiment?.datasource,
          notFound: "Population not found",
        },
      );
      if (!factTableMap.get(step.source.factTableId)) {
        return context.throwBadRequestError(
          "The Population's Fact Table was not found",
        );
      }
      datasourceId = savedPopulation.datasource;
      break;
    }
  }

  return datasourceId || undefined;
}

async function buildPowerCalculationSettings(
  context: ReqContext,
  {
    body,
    existing,
    lastRunMetricIds,
    metricMap,
    experimentContext,
  }: WriteContext & {
    body: CreatePowerCalculationBody | UpdatePowerCalculationBody;
    existing?: PowerCalculationInterface;
    lastRunMetricIds?: string[] | null;
  },
): Promise<BuiltSettings> {
  const population = body.population ?? existing?.population;
  if (!population) {
    return context.throwBadRequestError("A population is required");
  }

  const factTableMap = await getFactTableMap(context);
  const experiment = experimentContext?.experiment;

  const project = experiment
    ? experiment.project || undefined
    : (("project" in body ? body.project : undefined) ?? existing?.project);

  const datasourceId = await validatePopulation(context, {
    population,
    experiment,
    requestedDatasourceId: body.datasourceId,
    storedDatasourceId: existing?.datasourceId,
    factTableMap,
  });

  let metricIds: string[];
  if (experimentContext) {
    metricIds = experimentContext.sync.goalMetricIds;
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
    });
  }

  const projectDoc = project
    ? ((await context.models.projects.getById(project)) ?? undefined)
    : undefined;

  const settings: SettingsFields = {
    ...(project ? { project } : {}),
    ...(datasourceId ? { datasourceId } : {}),
    population,
    metrics: resolveMetrics(context, {
      metricIds,
      metricMap,
      stored: existing?.metrics,
      input: body.metrics,
      experimentContext,
    }),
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

  const needsRun =
    population.type !== "manual" &&
    (!existing ||
      !lastRunMetricIds ||
      !isEqual(existing.population, population) ||
      existing.datasourceId !== datasourceId ||
      metricIds.some((id) => !lastRunMetricIds.includes(id)));

  return { settings, needsRun, factTableMap };
}

async function getRunProps(
  context: ReqContext,
  settings: SettingsFields,
): Promise<Omit<PopulationDataRunProps, "datasourceId" | "metricIds"> | null> {
  const { population } = settings;
  switch (population.type) {
    case "manual":
      return null;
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
      const { step } = await resolveSavedPopulation(context, population, {
        datasource: settings.datasourceId,
        notFound:
          "The Population this analysis uses was deleted or can no longer be read. Choose another population.",
      });
      return {
        sourceType: "factTable",
        sourceId: step.source.factTableId,
        userIdType: population.userIdType,
        rowFilters: step.rowFilters,
        populationId: population.populationId,
        rowFiltersMayUseSql: true,
      };
    }
  }
}

async function startRun(
  context: ReqContext,
  { settings, factTableMap }: BuiltSettings,
  metricMap: MetricMap,
): Promise<PopulationDataQueryRunner | null> {
  const runProps = await getRunProps(context, settings);
  if (!runProps || !settings.datasourceId) return null;

  const integration = await getIntegrationFromDatasourceId(
    context,
    settings.datasourceId,
    true,
  );
  if (
    !context.permissions.canRunPopulationDataQueries(integration.datasource)
  ) {
    context.permissions.throwPermissionError(
      "You do not have permission to run queries on this Data Source.",
    );
  }
  const unjoinable = getUnjoinableMetricNames({
    metricIds: Object.keys(settings.metrics),
    identifierType: runProps.userIdType,
    datasourceSettings: integration.datasource.settings,
    metricGroups: [],
    getMetricById: (id) => metricMap.get(id),
    getFactTableById: (id) => factTableMap.get(id),
  });
  if (unjoinable.length) {
    return context.throwBadRequestError(
      `${unjoinable.map((name) => `"${name}"`).join(", ")} cannot be measured per "${runProps.userIdType}". Choose another identifier type, or add an identifier join for it to the Data Source.`,
    );
  }
  return startPopulationDataRun(
    context,
    integration,
    {
      ...runProps,
      datasourceId: settings.datasourceId,
      metricIds: Object.keys(settings.metrics),
    },
    { metricMap, factTableMap },
  );
}

async function cancelQuietly(
  context: ReqContext,
  populationDataId: string | undefined,
) {
  if (!populationDataId) return;
  try {
    await cancelPopulationDataQueries(context, populationDataId);
  } catch (e) {
    logger.warn(e, `Could not cancel population data run ${populationDataId}`);
  }
}

// What the last finished run queried, so a metric that returned no rows is not queried again.
async function getLastRunMetricIds(
  context: ReqContext,
  calc: PowerCalculationInterface,
): Promise<string[] | null> {
  const run = calc.populationDataId
    ? await context.models.populationData.getById(calc.populationDataId)
    : null;
  if (run?.status !== "success") return null;
  return run.metricIds ?? run.metrics.map((m) => m.metricId);
}

async function getRunState(
  context: ReqContext,
  calc: PowerCalculationInterface,
): Promise<PowerCalculationRunState> {
  return getPowerCalculationRunState(
    calc,
    calc.populationDataId
      ? await context.models.populationData.getById(calc.populationDataId)
      : null,
  );
}

function assertPlanAllows(
  context: ReqContext,
  population: PowerCalculationInterface["population"],
) {
  if (
    population.type !== "manual" &&
    !context.hasPremiumFeature("historical-power")
  ) {
    context.throwPlanDoesNotAllowError(
      "Query-based power analysis is a Pro feature.",
    );
  }
}

async function loadWriteContext(
  context: ReqContext,
  calc: Pick<
    PowerCalculationInterface,
    "experimentId" | "datasourceId" | "project"
  > | null,
  experimentId: string | undefined,
  needs: "edit" | "calculate" | "remove",
): Promise<WriteContext> {
  const metricMap = await getMetricMap(context);
  const experimentContext = experimentId
    ? await getPowerCalculationExperimentContext(
        context,
        experimentId,
        metricMap,
      )
    : null;
  const blocks = await getPowerCalculationAccessBlocks(context, {
    calc,
    experimentContext,
  });
  throwIfBlocked(context, blocks.editBlockedReason);
  if (needs === "calculate") {
    throwIfBlocked(context, blocks.calculateBlockedReason);
  }
  if (needs === "remove") {
    throwIfBlocked(context, blocks.removeBlockedReason);
  }
  return { metricMap, experimentContext };
}

const runInputs = ({ settings }: BuiltSettings) => ({
  population: settings.population,
  datasourceId: settings.datasourceId,
  metricIds: Object.keys(settings.metrics).sort(),
});

async function saveSettings(
  context: ReqContext,
  existing: PowerCalculationInterface,
  body: CreatePowerCalculationBody | UpdatePowerCalculationBody,
  writeContext: WriteContext,
  {
    forceRun = false,
    recheckExperiment = false,
  }: { forceRun?: boolean; recheckExperiment?: boolean } = {},
): Promise<PowerCalculationInterface> {
  const build = async (stored: PowerCalculationInterface) =>
    buildPowerCalculationSettings(context, {
      ...writeContext,
      body,
      existing: stored,
      lastRunMetricIds: await getLastRunMetricIds(context, stored),
    });

  const planned = await build(existing);
  assertPlanAllows(context, planned.settings.population);
  const run =
    forceRun || (planned.needsRun && body.population !== undefined)
      ? await startRun(context, planned, writeContext.metricMap)
      : null;

  let replacedRun: string | undefined;
  let updated: PowerCalculationInterface | null;
  try {
    updated = await context.models.powerCalculations.updateWithCas(
      existing.id,
      [...SETTINGS_KEYS, "populationDataId"],
      async (fresh) => {
        if (recheckExperiment && existing.experimentId) {
          await assertLinkedExperimentEditable(context, existing.experimentId);
        }
        const built = await build(fresh);
        // The queries measure the settings they were started for
        if (run && !isEqual(runInputs(built), runInputs(planned))) return null;
        const populationDataId =
          built.settings.population.type === "manual"
            ? undefined
            : (run?.model.id ?? fresh.populationDataId);
        replacedRun =
          populationDataId === fresh.populationDataId
            ? undefined
            : fresh.populationDataId;
        return {
          ...built.settings,
          project: built.settings.project,
          datasourceId: built.settings.datasourceId,
          populationDataId,
        };
      },
    );
  } catch (e) {
    await cancelQuietly(context, run?.model.id);
    throw e;
  }

  if (!updated) {
    await cancelQuietly(context, run?.model.id);
    const latest = await context.models.powerCalculations.getById(existing.id);
    return latest ?? context.throwNotFoundError("Power analysis not found");
  }
  await cancelQuietly(context, replacedRun);
  return updated;
}

export async function savePowerCalculationBeforeStart(
  context: ReqContext,
  experimentId: string,
): Promise<void> {
  const calc =
    await context.models.powerCalculations.getByExperimentId(experimentId);
  if (!calc) return;
  const metricMap = await getMetricMap(context);
  const experimentContext = await getPowerCalculationExperimentContext(
    context,
    experimentId,
    metricMap,
  );
  await saveSettings(context, calc, {}, { metricMap, experimentContext });
}

async function saveAndRespond(
  context: ReqContext,
  existing: PowerCalculationInterface,
  body: CreatePowerCalculationBody | UpdatePowerCalculationBody,
  writeContext: WriteContext,
  options?: { forceRun?: boolean },
): Promise<PowerCalculationResponse> {
  return buildResponse(
    context,
    await saveSettings(context, existing, body, writeContext, {
      ...options,
      recheckExperiment: true,
    }),
    writeContext,
  );
}

async function buildResponse(
  context: ReqContext,
  calc: PowerCalculationInterface,
  writeContext?: WriteContext,
): Promise<PowerCalculationResponse> {
  const metricMap = writeContext?.metricMap ?? (await getMetricMap(context));
  const experimentContext =
    writeContext?.experimentContext ??
    (calc.experimentId
      ? await findPowerCalculationExperimentContext(
          context,
          calc.experimentId,
          metricMap,
        )
      : null);

  const shown = resolveAgainstExperiment(context, calc, {
    metricMap,
    experimentContext,
  });
  const powerCalculation = {
    ...shown,
    ...(await getRunState(context, shown)),
  };
  return {
    powerCalculation,
    results: computePowerCalculation(powerCalculation),
    syncStatus: experimentContext
      ? getPowerSyncStatus(powerCalculation, experimentContext.sync)
      : null,
    access: await getPowerCalculationAccess(context, {
      calc,
      experimentContext,
    }),
  };
}

export async function getPowerCalculationOrThrow(
  context: ReqContext,
  id: string,
): Promise<PowerCalculationInterface> {
  const calc = await context.models.powerCalculations.getById(id);
  return calc ?? context.throwNotFoundError("Power analysis not found");
}

export async function getPowerCalculationResponse(
  context: ReqContext,
  id: string,
): Promise<PowerCalculationResponse> {
  return buildResponse(context, await getPowerCalculationOrThrow(context, id));
}

export async function getExperimentPowerCalculationResponse(
  context: ReqContext,
  experimentId: string,
): Promise<ExperimentPowerCalculationResponse> {
  const calc =
    await context.models.powerCalculations.getByExperimentId(experimentId);
  if (calc) return buildResponse(context, calc);

  const experimentContext = await findPowerCalculationExperimentContext(
    context,
    experimentId,
    await getMetricMap(context),
  );
  return {
    powerCalculation: null,
    results: null,
    syncStatus: null,
    access: await getPowerCalculationAccess(context, {
      calc: null,
      experimentContext,
    }),
  };
}

export async function createPowerCalculation(
  context: ReqContext,
  body: CreatePowerCalculationBody,
): Promise<PowerCalculationResponse> {
  const writeContext = await loadWriteContext(
    context,
    null,
    body.experimentId,
    "calculate",
  );
  const existing = body.experimentId
    ? await context.models.powerCalculations.getByExperimentId(
        body.experimentId,
      )
    : null;
  if (existing) return saveAndRespond(context, existing, body, writeContext);

  const built = await buildPowerCalculationSettings(context, {
    ...writeContext,
    body,
  });
  assertPlanAllows(context, built.settings.population);
  const run = await startRun(context, built, writeContext.metricMap);

  try {
    if (body.experimentId) {
      await assertLinkedExperimentEditable(context, body.experimentId);
    }
    const created = await context.models.powerCalculations.create({
      ...built.settings,
      ...(body.experimentId ? { experimentId: body.experimentId } : {}),
      ...(run ? { populationDataId: run.model.id } : {}),
    });
    return buildResponse(context, created, writeContext);
  } catch (e) {
    await cancelQuietly(context, run?.model.id);
    const winner =
      body.experimentId &&
      isDuplicateKeyErrorForIndex(e, POWER_CALCULATION_EXPERIMENT_INDEX)
        ? await context.models.powerCalculations.getByExperimentId(
            body.experimentId,
          )
        : null;
    if (!winner) throw e;
    return saveAndRespond(context, winner, body, writeContext);
  }
}

async function saveExisting(
  context: ReqContext,
  id: string,
  body: UpdatePowerCalculationBody,
  options?: { forceRun?: boolean },
): Promise<PowerCalculationResponse> {
  const existing = await getPowerCalculationOrThrow(context, id);
  const writeContext = await loadWriteContext(
    context,
    existing,
    existing.experimentId,
    "calculate",
  );
  return saveAndRespond(context, existing, body, writeContext, options);
}

export function updatePowerCalculation(
  context: ReqContext,
  id: string,
  body: UpdatePowerCalculationBody,
): Promise<PowerCalculationResponse> {
  return saveExisting(context, id, body);
}

export function refreshPowerCalculation(
  context: ReqContext,
  id: string,
): Promise<PowerCalculationResponse> {
  return saveExisting(context, id, {}, { forceRun: true });
}

export async function cancelPowerCalculationRun(
  context: ReqContext,
  id: string,
): Promise<PowerCalculationResponse> {
  const calc = await getPowerCalculationOrThrow(context, id);
  await loadWriteContext(context, calc, calc.experimentId, "edit");
  if (calc.populationDataId) {
    await cancelPopulationDataQueries(context, calc.populationDataId);
  }
  return buildResponse(context, calc);
}

const WRITE_ATTEMPTS = 3;

async function writeTargetMDEs(
  context: ReqContext,
  calc: PowerCalculationInterface,
  needs: "edit" | "calculate",
  getChanges: (
    metricMap: MetricMap,
    experimentContext: PowerCalculationExperimentContext,
  ) => {
    targetMDEOverrides: TargetMDEOverride[];
    attachedTargetMDEs: PowerCalculationInterface["attachedTargetMDEs"];
  },
): Promise<PowerCalculationInterface> {
  for (let attempt = 1; ; attempt++) {
    const { metricMap, experimentContext } = await loadWriteContext(
      context,
      calc,
      calc.experimentId,
      needs,
    );
    if (!experimentContext) {
      return context.throwBadRequestError(
        "This power analysis is not linked to an experiment.",
      );
    }
    const { experiment } = experimentContext;
    const { targetMDEOverrides, attachedTargetMDEs } = getChanges(
      metricMap,
      experimentContext,
    );
    const changes = {
      decisionFrameworkSettings: {
        ...experiment.decisionFrameworkSettings,
        decisionFrameworkMetricOverrides: targetMDEOverrides,
      },
    };
    await validateExperimentChange({ context, experiment, changes });
    try {
      const updated = await updateExperiment({
        context,
        experiment,
        changes,
        guard: { dateUpdated: experiment.dateUpdated },
      });
      await context.auditLog({
        event: "experiment.update",
        entity: { object: "experiment", id: experiment.id },
        details: auditDetailsUpdate(experiment, updated),
      });
    } catch (e) {
      if (e instanceof CasConflictError && attempt < WRITE_ATTEMPTS) continue;
      throw e;
    }
    return context.models.powerCalculations.update(calc, {
      attachedTargetMDEs,
    });
  }
}

function detach(
  context: ReqContext,
  calc: PowerCalculationInterface,
): Promise<PowerCalculationInterface> {
  return writeTargetMDEs(context, calc, "edit", (metricMap, { sync }) => ({
    targetMDEOverrides: getDetachedTargetMDEOverrides(
      calc,
      sync.targetMDEOverrides,
    ),
    attachedTargetMDEs: undefined,
  }));
}

export async function attachPowerCalculation(
  context: ReqContext,
  id: string,
): Promise<PowerCalculationResponse> {
  const calc = await getPowerCalculationOrThrow(context, id);
  const attached = await writeTargetMDEs(
    context,
    calc,
    "calculate",
    (metricMap, experimentContext) =>
      getTargetMDEsToAttach(
        resolveAgainstExperiment(context, calc, {
          metricMap,
          experimentContext,
        }),
        experimentContext.sync,
      ),
  );
  return buildResponse(context, attached);
}

export async function detachPowerCalculation(
  context: ReqContext,
  id: string,
): Promise<PowerCalculationResponse> {
  const calc = await getPowerCalculationOrThrow(context, id);
  return buildResponse(context, await detach(context, calc));
}

export async function deletePowerCalculation(
  context: ReqContext,
  id: string,
  { clearTargetMDEs }: { clearTargetMDEs: boolean },
): Promise<void> {
  const calc = await getPowerCalculationOrThrow(context, id);
  // Power analysis only applies to standard experiments; for any other, only the model's permission check applies.
  const linkedToStandard =
    !!calc.experimentId &&
    !!(await findPowerCalculationExperimentContext(
      context,
      calc.experimentId,
      await getMetricMap(context),
    ));
  if (linkedToStandard || !calc.experimentId) {
    await loadWriteContext(context, calc, calc.experimentId, "remove");
  }
  if (clearTargetMDEs && linkedToStandard) {
    await detach(context, calc);
  }
  await cancelQuietly(context, calc.populationDataId);
  await context.models.powerCalculations.deleteById(calc.id);
}
