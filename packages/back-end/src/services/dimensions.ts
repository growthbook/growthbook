import { cloneDeep, isEqual, sortBy } from "lodash";
import {
  Dimension,
  ExperimentDimension,
  ExperimentDimensionWithSpecifiedSlices,
} from "shared/types/integrations";
import {
  getExposureQueryIdentifierTypes,
  getSavedQueriesSharingId,
  isEventForwarderManaged,
  resolveAnalysisIdentifierType,
} from "shared/util";
import {
  ExperimentInterface,
  ExposureDimensionsForSnapshot,
  DimensionConfigSetting,
  DimensionValuesQuery,
  DimensionValuesRunStatus,
  DimensionValuesTraffic,
  DimensionValuesUpdate,
  dimensionTimingValidator,
} from "shared/validators";
import {
  applyDimensionConfigChanges,
  countPrecomputedSqlDimensions,
  getColumnsWithValues,
  DEFAULT_DIMENSION_TIMING,
  DimensionConfigChange,
  getDimensionsWithSpecifiedSlices,
  getExperimentDimensionKey,
  getExposureQueryDimensions,
  getLatestPhaseVariations,
  parseDimensionId,
  syncExposureDimensionSettingsWithSavedValues,
  trimPrecomputedDimensionsToMaxCells,
} from "shared/experiments";
import {
  MAX_CLUSTER_SUBUNIT_DIMENSIONS,
  MAX_PRECOMPUTED_UNIT_DIMENSIONS,
  PRECOMPUTED_DIMENSION_PREFIX,
} from "shared/constants";
import { isExperimentCoveredByIncrementalPipeline } from "shared/enterprise";
import {
  DataSourceInterface,
  DataSourceSettings,
  ExposureQuery,
} from "shared/types/datasource";
import {
  DimensionInterface,
  DimensionSlicesInterface,
} from "shared/types/dimension";
import {
  DimensionForSnapshot,
  ExperimentSnapshotSettings,
  SnapshotQueryRunnerKind,
  SnapshotType,
} from "shared/types/experiment-snapshot";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import {
  canReadDimension,
  findDimensionsByOrganization,
  findDimensionsByIds,
  findDimensionsByDataSource,
  updateDimension,
} from "back-end/src/models/DimensionModel";
import { updateDataSource } from "back-end/src/models/DataSourceModel";
import { getQueriesByIds } from "back-end/src/models/QueryModel";
import {
  getDimensionSlicesByIds,
  getLatestDimensionSlicesByQuery,
} from "back-end/src/models/DimensionSlicesModel";
import { BadRequestError } from "back-end/src/util/errors";
import { getExposureQuery } from "back-end/src/integrations/sql/queries/exposure-query";
import { orgHasPremiumFeature } from "back-end/src/enterprise";
import {
  getSourceIntegrationObject,
  testDimensionQueryValidity,
} from "back-end/src/services/datasource";
import { logger } from "back-end/src/util/logger";

type PrecomputedUnitDimensionSkip = {
  reason:
    | "missing-datasource"
    | "not-found"
    | "missing-exposure-query"
    | "datasource-mismatch"
    | "user-id-type-mismatch";
  dimensionId?: string;
};

export async function resolvePrecomputedUnitDimensions({
  context,
  datasource,
  exposureQueryId,
  exposureQueryIdentifierType,
  dimensionIds,
}: {
  context: ReqContext;
  datasource: DataSourceInterface | null;
  exposureQueryId: string | undefined;
  exposureQueryIdentifierType?: string;
  dimensionIds: string[];
}): Promise<{
  dimensions: DimensionInterface[];
  skipped: PrecomputedUnitDimensionSkip[];
}> {
  if (dimensionIds.length === 0) {
    return { dimensions: [], skipped: [] };
  }

  if (!datasource) {
    return {
      dimensions: [],
      skipped: [{ reason: "missing-datasource" }],
    };
  }

  const dims = await findDimensionsByIds(dimensionIds, context.org.id);
  const found = new Set(dims.map((d) => d.id));
  const skipped: PrecomputedUnitDimensionSkip[] = dimensionIds
    .filter((id) => !found.has(id))
    .map((dimensionId) => ({ reason: "not-found", dimensionId }));

  let exposureQueryUserIdType: string;
  try {
    const exposureQuery = getExposureQuery(datasource, exposureQueryId ?? "");
    exposureQueryUserIdType = resolveAnalysisIdentifierType(
      exposureQuery,
      exposureQueryIdentifierType,
    );
  } catch {
    return {
      dimensions: [],
      skipped: [
        ...skipped,
        {
          reason: "missing-exposure-query",
        },
      ],
    };
  }

  const dimensions = dims.filter((dimension) => {
    if (dimension.datasource !== datasource.id) {
      skipped.push({
        reason: "datasource-mismatch",
        dimensionId: dimension.id,
      });
      return false;
    }

    if (dimension.userIdType !== exposureQueryUserIdType) {
      skipped.push({
        reason: "user-id-type-mismatch",
        dimensionId: dimension.id,
      });
      return false;
    }

    return true;
  });

  return { dimensions, skipped };
}

/**
 * Resolves "always compute" unit dimensions into the subset still valid for
 * this experiment's datasource and exposure-query identifier type.
 *
 * Used when creating a snapshot from already-saved experiment configuration.
 * Invalid saved ids are ignored so refreshes can continue, but saved configs
 * with more than 5 ids still fail because create/update validation should make
 * that impossible.
 */
export async function getEligiblePrecomputedUnitDimensionIds({
  context,
  experiment,
  datasource,
  dimensionIds,
}: {
  context: ReqContext;
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
  dimensionIds: string[];
}): Promise<string[]> {
  if (dimensionIds.length === 0) {
    return [];
  }

  // Bounds the per-snapshot warehouse query fan-out: each id adds one
  // isolated metric query per metric-group on every refresh.
  if (dimensionIds.length > MAX_PRECOMPUTED_UNIT_DIMENSIONS) {
    throw new Error(
      `A maximum of ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} precomputed unit dimensions are allowed`,
    );
  }

  if (!datasourceHasWritableEphemeralPipeline({ context, datasource })) {
    // Not ignored under the Incremental Pipeline: they run as queued
    // breakdowns after the Overall Results update, not inside this snapshot.
    if (
      !isExperimentCoveredByIncrementalPipeline(
        datasource.settings.pipelineSettings,
        experiment.id,
      )
    ) {
      logger.info(
        {
          experimentId: experiment.id,
          datasourceId: datasource.id,
          dimensionIds,
        },
        "Ignoring precomputed unit dimensions because datasource cannot honor them",
      );
    }
    return [];
  }

  const { dimensions, skipped } = await resolvePrecomputedUnitDimensions({
    context,
    datasource,
    exposureQueryId: experiment.exposureQueryId,
    exposureQueryIdentifierType: experiment.exposureQueryIdentifierType,
    dimensionIds,
  });

  if (skipped.length > 0) {
    logger.info(
      {
        experimentId: experiment.id,
        skipped,
      },
      "Ignoring ineligible precomputed unit dimensions",
    );
  }

  // Bounds the per-snapshot warehouse query fan-out: each id adds one
  // isolated metric query per metric-group on every refresh. Check after
  // filtering so that stale/invalid saved ids don't count toward the limit.
  if (dimensions.length > MAX_PRECOMPUTED_UNIT_DIMENSIONS) {
    throw new Error(
      `A maximum of ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} precomputed unit dimensions are allowed`,
    );
  }

  return dimensions.map((dimension) => dimension.id);
}

// Either Pipeline Mode
export function datasourceHasWritablePipeline({
  context,
  datasource,
}: {
  context: ReqContext;
  datasource: DataSourceInterface;
}): boolean {
  const integration = getSourceIntegrationObject(context, datasource);
  const pipelineSettings = datasource.settings.pipelineSettings;
  return (
    !!integration.getSourceProperties().supportsWritingTables &&
    !!pipelineSettings?.allowWriting &&
    !!pipelineSettings?.writeDataset &&
    orgHasPremiumFeature(context.org, "pipeline-mode")
  );
}

export function datasourceHasWritableEphemeralPipeline({
  context,
  datasource,
}: {
  context: ReqContext;
  datasource: DataSourceInterface;
}): boolean {
  return (
    datasource.settings.pipelineSettings?.mode === "ephemeral" &&
    datasourceHasWritablePipeline({ context, datasource })
  );
}

/**
 * Validates the precomputed unit dimension ids are valid for saving on the
 * experiment.
 *
 * @throws {Error} if the precomputed unit dimension ids are not valid
 */
export async function assertExperimentPrecomputedUnitDimensionIdsAreValid({
  context,
  datasource,
  experimentId,
  exposureQueryId,
  exposureQueryIdentifierType,
  dimensionIds,
  previousDimensionIds = [],
}: {
  context: ReqContext;
  datasource: DataSourceInterface | null;
  // Omitted for an experiment that is being created
  experimentId?: string;
  exposureQueryId: string | undefined;
  exposureQueryIdentifierType?: string;
  dimensionIds: string[];
  // Already on the experiment: not re-checked for read access, so other edits
  // keep working after a dimension's projects change.
  previousDimensionIds?: string[];
}): Promise<void> {
  // Nothing to validate when clearing the config
  if (dimensionIds.length === 0) {
    return;
  }

  if (dimensionIds.length > MAX_PRECOMPUTED_UNIT_DIMENSIONS) {
    throw new Error(
      `A maximum of ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} precomputed unit dimensions are allowed`,
    );
  }

  if (!datasource) {
    throw new Error(
      "precomputedUnitDimensionIds requires the experiment to have a datasource",
    );
  }

  // Under the Incremental Pipeline each dimension runs as its own breakdown
  // after the Overall Results update, instead of inside the snapshot. A new
  // experiment has no ID to be listed under, so it is covered only when the
  // pipeline takes every experiment.
  if (
    !isExperimentCoveredByIncrementalPipeline(
      datasource.settings.pipelineSettings,
      experimentId ?? "",
    ) &&
    !datasourceHasWritableEphemeralPipeline({ context, datasource })
  ) {
    throw new Error(
      "Precomputed unit dimensions require a datasource with ephemeral Pipeline Mode enabled, or an experiment in Incremental Pipeline mode",
    );
  }

  const { skipped } = await resolvePrecomputedUnitDimensions({
    context,
    datasource,
    exposureQueryId,
    exposureQueryIdentifierType,
    dimensionIds,
  });

  const addedIds = dimensionIds.filter(
    (id) => !previousDimensionIds.includes(id),
  );
  const unreadable = (
    await findDimensionsByIds(addedIds, context.org.id)
  ).filter((d) => !context.permissions.canReadMultiProjectResource(d.projects));
  const missing = [
    ...skipped
      .filter((s) => s.reason === "not-found")
      .map((s) => s.dimensionId),
    ...unreadable.map((d) => d.id),
  ];
  if (missing.length > 0) {
    throw new Error(
      `Unknown precomputedUnitDimensionIds: ${missing.join(", ")}`,
    );
  }

  const missingExposureQuery = skipped.find(
    (s) => s.reason === "missing-exposure-query",
  );
  if (missingExposureQuery) {
    throw new Error(
      "precomputedUnitDimensionIds requires a valid experiment exposure query",
    );
  }

  const invalidDimension = skipped.find(
    (s) =>
      s.reason === "datasource-mismatch" ||
      s.reason === "user-id-type-mismatch",
  );
  if (invalidDimension) {
    if (invalidDimension.reason === "datasource-mismatch") {
      throw new Error(
        `precomputedUnitDimension "${invalidDimension.dimensionId}" datasource does not match the experiment datasource`,
      );
    }
    throw new Error(
      `precomputedUnitDimension "${invalidDimension.dimensionId}" userIdType does not match the experiment exposure query`,
    );
  }
}

type DimensionWriteFields = Pick<
  DimensionInterface,
  "datasource" | "userIdType" | "precompute" | "projects"
> & { id?: string };

export async function assertDimensionWriteAllowed(
  context: ReqContext,
  datasource: DataSourceInterface,
  dimension: DimensionWriteFields,
  existing?: DimensionWriteFields,
): Promise<void> {
  const datasourceProjects = datasource.projects ?? [];
  // Unchanged scopes are left alone so existing dimensions stay editable.
  const scopeChanged =
    !existing ||
    existing.datasource !== dimension.datasource ||
    !isEqual(existing.projects ?? [], dimension.projects ?? []);
  const outsideDatasource =
    scopeChanged && datasourceProjects.length
      ? (dimension.projects ?? []).filter(
          (p) => !datasourceProjects.includes(p),
        )
      : [];
  if (outsideDatasource.length) {
    throw new Error(
      `Projects ${outsideDatasource.join(", ")} are not part of the Data Source's Projects`,
    );
  }

  const precomputeChanged =
    !existing?.precompute ||
    existing.datasource !== dimension.datasource ||
    existing.userIdType !== dimension.userIdType;
  if (!dimension.precompute || !precomputeChanged) return;

  // Pre-computing a SQL dimension adds warehouse queries to every experiment
  // refresh, so it is capped like the experiment-level list. The Incremental
  // Pipeline runs each one as a breakdown after the Overall Results update.
  if (!datasourceHasWritablePipeline({ context, datasource })) {
    throw new Error(
      "Pre-computing a dimension requires a Data Source with Pipeline Mode enabled",
    );
  }
  const precomputed = (
    await findDimensionsByOrganization(context.org.id)
  ).filter(
    (d) =>
      d.datasource === datasource.id &&
      d.precompute &&
      d.userIdType === dimension.userIdType &&
      d.id !== dimension.id,
  );
  if (precomputed.length >= MAX_PRECOMPUTED_UNIT_DIMENSIONS) {
    throw new Error(
      `A maximum of ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} dimensions per identifier type can be pre-computed`,
    );
  }
}

type SnapshotDimensionSettings = Required<
  Pick<
    ExperimentSnapshotSettings,
    "dimensions" | "precomputedUnitDimensionIds" | "exposureDimensions"
  >
>;

export function getExperimentDimensionsWithSlices(
  dimensions: ExposureDimensionsForSnapshot["unitsQuery"] | undefined,
): ExperimentDimensionWithSpecifiedSlices[] {
  return (dimensions ?? []).map((d) => ({
    type: "experiment",
    id: d.id,
    specifiedSlices: d.slices ?? [],
  }));
}

// One GROUP BY in the results runner's metric queries serves both its
// `precomputed:` breakdowns and post-stratification, so it cannot
// post-stratify by any other list than the one those queries run with.
export function assertResultsRunnerPostStratification(
  planned: ExposureDimensionsForSnapshot["postStratification"] | undefined,
  metricQueryDimensions: Dimension[],
): void {
  if (
    planned &&
    !isEqual(getExperimentDimensionsWithSlices(planned), metricQueryDimensions)
  ) {
    throw new Error(
      "The planned post-stratification dimensions do not match the dimensions of the snapshot's metric queries.",
    );
  }
}

const withSlices = (d: ExperimentDimensionWithSpecifiedSlices) => ({
  id: d.id,
  slices: d.specifiedSlices,
});

// The units and health query dimensions of a run on the results runner, which
// reads both lists as slices of assignment query columns.
export function planResultsRunnerQueryDimensions({
  exposureDimensions,
  snapshotDimensions,
  runsHealthQuery,
}: {
  exposureDimensions: ExperimentDimensionWithSpecifiedSlices[];
  snapshotDimensions: DimensionForSnapshot[];
  runsHealthQuery: boolean;
}): Pick<ExposureDimensionsForSnapshot, "unitsQuery" | "healthQuery"> {
  const allDimensions = exposureDimensions.map(withSlices);
  const snapshotExposureDimensions = snapshotDimensions.flatMap((d) => {
    const parsed = parseDimensionId(d.id);
    return parsed.kind === "experiment" && d.slices?.length
      ? [{ id: parsed.column, slices: d.slices }]
      : [];
  });
  return {
    // A snapshot with dimensions of its own writes only those to its units
    // query, so its health query is split by the ones that have slices.
    unitsQuery: snapshotDimensions.length ? [] : allDimensions,
    healthQuery: runsHealthQuery
      ? snapshotExposureDimensions.length
        ? snapshotExposureDimensions
        : allDimensions
      : null,
  };
}

async function getQueuedUnitDimensionIds({
  context,
  experiment,
  datasource,
}: {
  context: ReqContext;
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
}): Promise<string[]> {
  const requestedDimensionIds = [
    ...new Set(experiment.precomputedUnitDimensionIds),
  ];
  const { dimensions, skipped } = await resolvePrecomputedUnitDimensions({
    context,
    datasource,
    exposureQueryId: experiment.exposureQueryId,
    exposureQueryIdentifierType: experiment.exposureQueryIdentifierType,
    dimensionIds: requestedDimensionIds,
  });
  if (skipped.length > 0) {
    logger.info(
      { experimentId: experiment.id, skipped },
      "Ignoring ineligible precomputed unit dimensions",
    );
  }
  const eligibleDimensionIds = new Set(dimensions.map((d) => d.id));
  return requestedDimensionIds.filter((id) => eligibleDimensionIds.has(id));
}

// An Overall Results update on the Incremental Pipeline: the run that builds
// the tables its breakdowns read.
export function isIncrementalOverallUpdate(
  runnerKind: SnapshotQueryRunnerKind,
): boolean {
  return (
    runnerKind === "incremental-full" || runnerKind === "incremental-update"
  );
}

export async function planSnapshotDimensions({
  context,
  experiment,
  datasource,
  runnerKind,
  snapshotType,
  dimension,
  unitsTableDimensions,
}: {
  context: ReqContext;
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
  runnerKind: SnapshotQueryRunnerKind;
  snapshotType: SnapshotType;
  // The dimension the snapshot is a breakdown by, if any
  dimension: string | null;
  unitsTableDimensions: string[] | null;
}): Promise<
  SnapshotDimensionSettings & {
    queuedExposureDimensions: string[];
    queuedStandaloneDimensions: string[];
  }
> {
  const exposureQuery = datasource.settings.queries?.exposure?.find(
    (q) => q.id === experiment.exposureQueryId,
  );
  const exposureDimensions = exposureQuery
    ? getExposureQueryDimensions({ exposureQuery })
    : [];

  // A full refresh rebuilds the units table and the results runner does not
  // read it, so only an update is limited to the dimensions the table holds.
  const availableExposureDimensions =
    runnerKind === "incremental-update" && unitsTableDimensions
      ? exposureDimensions.filter((d) => unitsTableDimensions.includes(d.id))
      : exposureDimensions;

  const availableExposureDimensionsWithSlices = exposureQuery
    ? getDimensionsWithSpecifiedSlices({
        dimensions: availableExposureDimensions,
        exposureQuery,
      })
    : [];

  const disabledByOrg = context.org.settings?.disablePrecomputedDimensions;
  const precomputesBreakdowns =
    snapshotType === "standard" &&
    experiment.type !== "multi-armed-bandit" &&
    !dimension;
  const precomputesExposureBreakdowns =
    precomputesBreakdowns && disabledByOrg === false;
  const isClusterExperiment =
    !!experiment.isClusterExperiment && !!experiment.clusterSubUnitIdentifier;

  // TODO(dimensions): replace with the explicitly post-stratified dimensions.
  const trimmedExposureDimensions = trimPrecomputedDimensionsToMaxCells(
    availableExposureDimensionsWithSlices,
    getLatestPhaseVariations(experiment).length,
  );

  let dimensions: DimensionForSnapshot[] = dimension ? [{ id: dimension }] : [];
  if (precomputesExposureBreakdowns) {
    dimensions = trimmedExposureDimensions.map((d) => ({
      id: PRECOMPUTED_DIMENSION_PREFIX + d.id,
      slices: d.specifiedSlices,
    }));
  }
  if (
    isClusterExperiment &&
    dimensions.length > MAX_CLUSTER_SUBUNIT_DIMENSIONS
  ) {
    logger.warn(
      {
        experimentId: experiment.id,
        requested: dimensions.length,
        max: MAX_CLUSTER_SUBUNIT_DIMENSIONS,
      },
      "Trimming cluster sub-unit breakdown dimensions to the max allowed",
    );
    dimensions = dimensions.slice(0, MAX_CLUSTER_SUBUNIT_DIMENSIONS);
  }

  // A refresh of an old phase is an exploratory snapshot without a dimension,
  // and still gets a health query.
  const runsHealthQuery =
    !!context.org.settings?.runHealthTrafficQuery &&
    (snapshotType === "standard" ||
      (snapshotType === "exploratory" && !dimension));

  // TODO(dimensions): the runners disagree. The Incremental Pipeline
  // post-stratifies any Overall Results run, and reads an unset organization
  // setting as enabled.
  let postStratifies: boolean;
  let unitsQuery: ExposureDimensionsForSnapshot["unitsQuery"];
  let healthQuery: ExposureDimensionsForSnapshot["healthQuery"];
  switch (runnerKind) {
    case "results":
      postStratifies = precomputesExposureBreakdowns;
      ({ unitsQuery, healthQuery } = planResultsRunnerQueryDimensions({
        exposureDimensions: availableExposureDimensionsWithSlices,
        snapshotDimensions: dimensions,
        runsHealthQuery,
      }));
      break;
    case "incremental-full":
    case "incremental-update":
      postStratifies = disabledByOrg !== true;
      unitsQuery = availableExposureDimensions.map((d) => ({
        id: d.id,
        slices: null,
      }));
      healthQuery = runsHealthQuery
        ? availableExposureDimensionsWithSlices.map(withSlices)
        : null;
      break;
    case "incremental-exploratory":
      postStratifies = false;
      unitsQuery = [];
      healthQuery = null;
      break;
    default:
      runnerKind satisfies never;
      throw new Error(`Unknown snapshot runner: ${runnerKind}`);
  }

  // Kept apart from `dimensions`, which would cross every one of them into
  // every main metric query: each gets a units table column and its own
  // metric queries instead.
  const precomputedUnitDimensionIds = precomputesBreakdowns
    ? await getEligiblePrecomputedUnitDimensionIds({
        context,
        experiment,
        datasource,
        dimensionIds: experiment.precomputedUnitDimensionIds ?? [],
      })
    : [];

  // TODO(dimensions): not implemented yet. At some point we will need to accept
  // desiredPrecomputedDimensions and make sure to remove any dimensions not in
  // availableExposureDimensions AND not already covered in postStratification
  const precomputedOnlyDimensions: ExperimentDimension[] = [];

  const queuesBreakdowns = isIncrementalOverallUpdate(runnerKind);

  let queuedExposureDimensions: string[] = [];
  let queuedStandaloneDimensions: string[] = [];
  if (queuesBreakdowns) {
    queuedExposureDimensions = precomputedOnlyDimensions.map(
      (d) => "exp:" + d.id,
    );
    // A failed lookup queues nothing rather than failing the update
    queuedStandaloneDimensions = await getQueuedUnitDimensionIds({
      context,
      experiment,
      datasource,
    }).catch((e) => {
      logger.error(
        { err: e, experimentId: experiment.id },
        "Failed to queue the breakdowns of an Overall Results update",
      );
      return [];
    });
  }

  return {
    dimensions,
    precomputedUnitDimensionIds,
    exposureDimensions: {
      unitsQuery,
      healthQuery,
      // A cluster experiment is not post-stratified: each `precomputed:` entry
      // in `dimensions` gets its own queries instead.
      postStratification:
        postStratifies && !isClusterExperiment
          ? trimmedExposureDimensions.map(withSlices)
          : [],
    },
    queuedExposureDimensions,
    queuedStandaloneDimensions,
  };
}

type DimensionQueryFields = Pick<
  DimensionInterface,
  "datasource" | "sql" | "userIdType" | "timing"
>;

// Refuses the save when the SQL does not return the columns the timing
// setting requires, so a broken dimension never reaches an experiment query.
// Pass `existing` on update so metadata-only edits (name, owner, ...) skip the
// warehouse round-trip and the runQueries permission it needs.
export async function validateDimensionBeforeSave(
  context: ReqContext,
  datasource: DataSourceInterface,
  dimension: DimensionQueryFields,
  existing?: DimensionQueryFields,
): Promise<void> {
  const timing = dimensionTimingValidator.safeParse(
    dimension.timing ?? DEFAULT_DIMENSION_TIMING,
  );
  if (!timing.success) {
    throw new Error(`Invalid timing setting: ${String(dimension.timing)}`);
  }

  if (
    existing &&
    existing.datasource === dimension.datasource &&
    existing.sql === dimension.sql &&
    existing.userIdType === dimension.userIdType &&
    (existing.timing ?? DEFAULT_DIMENSION_TIMING) === timing.data
  ) {
    return;
  }

  const integration = getSourceIntegrationObject(context, datasource, true);
  const supportsSql = integration.getSourceProperties().queryLanguage === "sql";
  if (!supportsSql) {
    if (timing.data !== "none") {
      throw new Error(
        "Time-aware dimensions are only supported on SQL Data Sources",
      );
    }
    return;
  }

  if (!context.permissions.canRunTestQueries(datasource)) {
    throw new Error(
      "You do not have permission to run queries against this Data Source, which is required to validate the dimension SQL",
    );
  }

  const error = await testDimensionQueryValidity(
    integration,
    dimension,
    context.org.settings?.testQueryDays,
  );
  if (error) {
    throw new Error(`Dimension SQL is invalid: ${error}`);
  }
}

// Saves pre-compute flags from the Dimensions list. Keys are `exp:<column>` for
// assignment query columns and the id for SQL dimensions. Everything is checked
// before anything is written, so a rejected save leaves both collections as
// they were.
export async function saveDimensionConfig(
  context: ReqContext,
  datasource: DataSourceInterface,
  dimensionSettings: DimensionConfigSetting[],
): Promise<void> {
  const isExposureDimension = (s: DimensionConfigSetting) =>
    parseDimensionId(s.dimension).kind === "experiment";
  const exposureDimensionSettings =
    dimensionSettings.filter(isExposureDimension);
  const sqlSettings = new Map(
    dimensionSettings
      .filter((s) => !isExposureDimension(s))
      .map((s) => [s.dimension, s.precompute]),
  );

  const sqlDimensions = await findDimensionsByDataSource(
    datasource.id,
    context.org.id,
  );
  const readableIds = new Set([datasource.id]);
  const sqlUpdates = [...sqlSettings].flatMap(([id, precompute]) => {
    const dimension = sqlDimensions.find((d) => d.id === id);
    // Hidden dimensions get the same error as missing ones
    if (!dimension || !canReadDimension(context, dimension, readableIds)) {
      throw new BadRequestError(`Unknown dimension: ${id}`);
    }
    if (!!dimension.precompute === precompute) return [];
    if (dimension.managedBy) {
      throw new BadRequestError(
        `${dimension.name} is managed by ${dimension.managedBy === "config" ? "config.yml" : "the API"} and can't be changed here`,
      );
    }
    if (!context.permissions.canUpdateDimension(dimension, dimension)) {
      context.permissions.throwPermissionError();
    }
    return [{ dimension, precompute }];
  });
  const turnedOn = sqlUpdates.filter((u) => u.precompute);
  if (
    turnedOn.length &&
    !datasourceHasWritablePipeline({ context, datasource })
  ) {
    throw new BadRequestError(
      "Pre-computing a dimension requires a Data Source with Pipeline Mode enabled",
    );
  }
  // Counted on the result of the whole save, so turning on several at once
  // can't pass the cap. Turning dimensions off never fails, even where an
  // identifier type is already over it.
  const counts = countPrecomputedSqlDimensions(
    sqlDimensions.map((d) => ({
      ...d,
      precompute: sqlSettings.get(d.id) ?? d.precompute,
    })),
  );
  if (
    turnedOn.some(
      ({ dimension }) =>
        (counts.get(dimension.userIdType) ?? 0) >
        MAX_PRECOMPUTED_UNIT_DIMENSIONS,
    )
  ) {
    throw new BadRequestError(
      `A maximum of ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} dimensions per identifier type can be pre-computed`,
    );
  }

  let changes: DimensionConfigChange[] = [];
  let settings = datasource.settings;
  if (exposureDimensionSettings.length) {
    if (!context.permissions.canUpdateDataSourceSettings(datasource)) {
      context.permissions.throwPermissionError();
    }
    try {
      ({ settings, changes } = applyDimensionConfigChanges(
        datasource.settings,
        exposureDimensionSettings,
      ));
    } catch (e) {
      throw new BadRequestError(e.message);
    }
    const saved = datasource.settings?.queries?.exposure ?? [];
    // Without incremental refresh, only the queries with values pre-compute
    // a column, so one with no values anywhere would never run
    const hasIncrementalRefresh =
      datasource.settings.pipelineSettings?.mode === "incremental" &&
      datasourceHasWritablePipeline({ context, datasource });
    if (
      !hasIncrementalRefresh &&
      changes.some((c) => {
        const parsed = parseDimensionId(c.dimension);
        return (
          c.precompute &&
          parsed.kind === "experiment" &&
          !saved.some((q) => getColumnsWithValues(q).has(parsed.column))
        );
      })
    ) {
      throw new BadRequestError(
        "Pre-computing a dimension without values requires a Data Source with incremental refresh enabled",
      );
    }
    const changedQueryIds = new Set(
      changes.flatMap((c) => c.postStratificationExposureQueryIds),
    );
    if (
      [...changedQueryIds]
        .flatMap((id) => getSavedQueriesSharingId(saved, id))
        .some((q) => !context.permissions.canUpdateExposureQuery(q, datasource))
    ) {
      context.permissions.throwPermissionError();
    }
  }

  if (changes.length) {
    await updateDataSource(
      context,
      datasource,
      { settings, dateUpdated: new Date() },
      // Only dimension settings change, never the queries' SQL
      { skipExposureQueryValidation: true },
    );
  }
  for (const { dimension, precompute } of sqlUpdates) {
    await updateDimension(context, dimension, { precompute });
  }
}

function assertCanUpdateExposureQuery(
  context: ReqContext,
  datasource: DataSourceInterface,
  exposureQueryId: string,
): void {
  if (
    getSavedQueriesSharingId(
      datasource.settings?.queries?.exposure ?? [],
      exposureQueryId,
    ).some((q) => !context.permissions.canUpdateExposureQuery(q, datasource))
  ) {
    context.permissions.throwPermissionError();
  }
}

// For save paths that write values. Once a Data Source's settings are
// confirmed, a column that gets its first values is post-stratified if it's
// pre-computed, and pre-computed if it has no setting yet. Mutates
// `settings`, which holds the query as updated.
export function syncDimensionSettingsWithSavedValues({
  context,
  datasource,
  settings,
  previous,
  checkPermissions = true,
}: {
  context: ReqContext | ApiReqContext;
  datasource: DataSourceInterface;
  settings: DataSourceSettings;
  previous: ExposureQuery;
  checkPermissions?: boolean;
}): void {
  // Unconfirmed settings follow saved values on their own
  if (!settings.exposureDimensionSettingsConfirmed) return;
  const updated = settings.queries?.exposure?.find((q) => q.id === previous.id);
  if (!updated) return;
  const synced = syncExposureDimensionSettingsWithSavedValues({
    settings,
    previous,
    updated,
  });
  // The flags apply to every query on the Data Source, so changing them needs
  // more than access to this query.
  if (
    checkPermissions &&
    !isEqual(
      synced.exposureDimensionSettings,
      settings.exposureDimensionSettings ?? [],
    ) &&
    !context.permissions.canUpdateDataSourceSettings(datasource)
  ) {
    context.permissions.throwPermissionError();
  }
  settings.exposureDimensionSettings = synced.exposureDimensionSettings;
  updated.postStratificationDimensions = synced.postStratificationDimensions;
}

// How long a run may go without a sign of life before it counts as failed
const DIMENSION_VALUES_RUN_GRACE_MS = 2 * 60 * 1000;

function getDimensionValuesRunStatus(
  run: Pick<
    DimensionSlicesInterface,
    "queries" | "error" | "results" | "cancelledAt"
  >,
): DimensionValuesRunStatus {
  if (run.error || run.cancelledAt) return "failed";
  if (run.queries.some((q) => q.status === "running" || q.status === "queued"))
    return "running";
  // A cancelled run keeps no queries and no results
  if (!run.queries.length || run.queries.some((q) => q.status === "failed"))
    return "failed";
  return "succeeded";
}

// A run's stored statuses only move while the runner that started it is
// alive, so a run whose server stopped would read as running forever. Its
// queries are failed by the stale-query job, so those decide instead.
export async function getDimensionValuesRunStatuses(
  context: ReqContext,
  runs: DimensionSlicesInterface[],
): Promise<Map<string, DimensionValuesRunStatus>> {
  const now = Date.now();
  const recent = (date: Date | undefined) =>
    !!date && now - new Date(date).getTime() < DIMENSION_VALUES_RUN_GRACE_MS;
  const statuses = new Map(
    runs.map((r) => {
      // Just created: its queries are still being started
      if (
        !r.queries.length &&
        !r.error &&
        !r.cancelledAt &&
        recent(r.runStarted)
      ) {
        return [r.id, "running" as const];
      }
      return [r.id, getDimensionValuesRunStatus(r)];
    }),
  );
  const running = runs.filter(
    (r) => r.queries.length && statuses.get(r.id) === "running",
  );
  if (!running.length) return statuses;
  const queries = new Map(
    (
      await getQueriesByIds(
        context,
        running.flatMap((r) => r.queries.map((q) => q.query)),
        false,
      )
    ).map((q) => [q.id, q]),
  );
  for (const run of running) {
    const alive = run.queries.some((pointer) => {
      const query = queries.get(pointer.query);
      if (!query) return false;
      if (query.status === "running" || query.status === "queued") return true;
      // Finished, and its runner may still be saving the results
      return recent(query.finishedAt);
    });
    if (!alive) statuses.set(run.id, "failed");
  }
  return statuses;
}

function setDimensionValues(
  query: ExposureQuery,
  column: string,
  values: string[],
  custom: boolean,
): boolean {
  const metadata = [...(query.dimensionMetadata ?? [])];
  const index = metadata.findIndex((m) => m.dimension === column);
  const existing = index === -1 ? null : metadata[index];
  if (
    existing &&
    isEqual(existing.specifiedSlices ?? [], values) &&
    !!existing.customSlices === custom
  ) {
    return false;
  }
  const entry = {
    ...existing,
    dimension: column,
    specifiedSlices: values,
    customSlices: custom,
  };
  if (index === -1) metadata.push(entry);
  else metadata[index] = entry;
  // Runs keep the earliest columns when the budget runs out
  const order = query.dimensions ?? [];
  query.dimensionMetadata = sortBy(metadata, (m) => {
    const i = order.indexOf(m.dimension);
    return i === -1 ? order.length : i;
  });
  return true;
}

function getColumnFromKey(dimension: string): string {
  const parsed = parseDimensionId(dimension);
  if (parsed.kind !== "experiment" || parsed.precomputed) {
    throw new BadRequestError(`Unknown dimension: ${dimension}`);
  }
  return parsed.column;
}

// Event Forwarder rejects any change to the queries it manages
function findEditableExposureQuery(
  settings: DataSourceSettings,
  id: string,
): ExposureQuery {
  const query = settings.queries?.exposure?.find((q) => q.id === id);
  if (!query) throw new BadRequestError(`Unknown assignment query: ${id}`);
  if (isEventForwarderManaged(query)) {
    throw new BadRequestError(
      `${query.name} is managed by Event Forwarder, so its values can't be changed`,
    );
  }
  return query;
}

export async function getDimensionValues(
  context: ReqContext,
  datasource: DataSourceInterface,
  filters: { query?: string; dimension?: string },
): Promise<DimensionValuesQuery[]> {
  const column = filters.dimension ? getColumnFromKey(filters.dimension) : null;
  const exposureQueries = (datasource.settings?.queries?.exposure ?? []).filter(
    (q) =>
      (!filters.query || q.id === filters.query) &&
      (column === null || (q.dimensions ?? []).includes(column)),
  );
  const [appliedRuns, latestRuns] = await Promise.all([
    getDimensionSlicesByIds(
      context.org.id,
      exposureQueries.flatMap((q) =>
        q.dimensionSlicesId ? [q.dimensionSlicesId] : [],
      ),
    ),
    getLatestDimensionSlicesByQuery(context.org.id, datasource.id),
  ]);
  const statuses = await getDimensionValuesRunStatuses(context, [
    ...latestRuns.values(),
  ]);

  return exposureQueries.map((q) => {
    // A run from another query's id would show the wrong traffic
    const applied =
      appliedRuns.find(
        (r) => r.id === q.dimensionSlicesId && r.exposureQueryId === q.id,
      ) ?? null;
    const latest = latestRuns.get(q.id) ?? null;
    const status = latest ? (statuses.get(latest.id) ?? null) : null;
    const pending =
      latest && status === "succeeded" && latest.id !== applied?.id
        ? latest
        : null;
    const columns = (q.dimensions ?? []).filter(
      (c) => column === null || c === column,
    );
    return {
      source: { type: "exposureQuery", id: q.id },
      name: q.name,
      identifierTypes: getExposureQueryIdentifierTypes(q),
      lastUpdated: applied?.runStarted ?? null,
      latestRun:
        latest && status
          ? {
              id: latest.id,
              status,
              error: latest.error ?? "",
              runStarted: latest.runStarted,
              saved: latest.id === applied?.id,
              changedDimensions: pending
                ? applyRunToQuery(cloneDeep(q), pending)
                : [],
            }
          : null,
      dimensions: columns.map((c) => {
        const metadata = q.dimensionMetadata?.find((m) => m.dimension === c);
        return {
          dimension: getExperimentDimensionKey(c),
          column: c,
          mode: metadata?.customSlices ? "custom" : "topValues",
          values: metadata?.specifiedSlices ?? [],
          traffic: applied ? getColumnTraffic(applied, c) : null,
          pendingTraffic: pending ? getColumnTraffic(pending, c) : null,
        };
      }),
    };
  });
}

function getColumnTraffic(
  run: DimensionSlicesInterface,
  column: string,
): DimensionValuesTraffic {
  const result = run.results.find((r) => r.dimension === column);
  return {
    topValues: (result?.dimensionSlices ?? []).map((s) => ({
      value: s.name,
      share: s.percent / 100,
    })),
    totalValues: result?.totalValues ?? null,
  };
}

// Top Values takes the values from the run the query's values come from: the
// update's finished refresh when it has one, else the run saved before.
export async function saveDimensionValues(
  context: ReqContext,
  datasource: DataSourceInterface,
  updates: DimensionValuesUpdate[],
): Promise<void> {
  const settings = cloneDeep(datasource.settings);
  const runs = await getDimensionSlicesByIds(context.org.id, [
    ...(settings.queries?.exposure ?? []).flatMap((q) =>
      q.dimensionSlicesId ? [q.dimensionSlicesId] : [],
    ),
    ...updates.flatMap((u) => (u.run ? [u.run] : [])),
  ]);
  const changed = new Map<string, ExposureQuery>();
  for (const update of updates) {
    const query = findEditableExposureQuery(settings, update.source.id);
    const column = getColumnFromKey(update.dimension);
    if (!(query.dimensions ?? []).includes(column)) {
      throw new BadRequestError(`${query.name} has no ${column} column`);
    }
    const previous = cloneDeep(query);
    let savedRun = false;
    if (update.run && update.run !== query.dimensionSlicesId) {
      const run = runs.find(
        (r) =>
          r.id === update.run &&
          r.datasource === datasource.id &&
          r.exposureQueryId === query.id,
      );
      if (!run) throw new BadRequestError(`Unknown refresh: ${update.run}`);
      if (getDimensionValuesRunStatus(run) !== "succeeded") {
        throw new BadRequestError("Only a finished refresh can be saved");
      }
      applyRunToQuery(query, run);
      savedRun = true;
    }
    let values: string[];
    if (update.mode === "custom") {
      values = [...new Set(update.values)];
    } else {
      const run = runs.find(
        (r) =>
          r.id === query.dimensionSlicesId && r.exposureQueryId === query.id,
      );
      const fromRun = run?.results
        .find((r) => r.dimension === column)
        ?.dimensionSlices.map((s) => s.name);
      // Without a run there is nothing newer than the saved values
      values =
        fromRun ??
        query.dimensionMetadata?.find((m) => m.dimension === column)
          ?.specifiedSlices ??
        [];
    }
    if (
      (setDimensionValues(query, column, values, update.mode === "custom") ||
        savedRun) &&
      !changed.has(query.id)
    ) {
      changed.set(query.id, previous);
    }
  }
  if (!changed.size) return;

  for (const [id, previous] of changed) {
    assertCanUpdateExposureQuery(context, datasource, id);
    syncDimensionSettingsWithSavedValues({
      context,
      datasource,
      settings,
      previous,
    });
  }
  await updateDataSource(
    context,
    datasource,
    { settings, dateUpdated: new Date() },
    // Only values change, never the queries' SQL
    { skipExposureQueryValidation: true },
  );
}

// Starting a run saves nothing, so it only needs permission to run queries.
export function assertCanStartDimensionValuesRun(
  context: ReqContext,
  datasource: DataSourceInterface,
  exposureQueryId: string,
): ExposureQuery {
  const query = findEditableExposureQuery(datasource.settings, exposureQueryId);
  if (!query.dimensions?.length) {
    throw new BadRequestError(`${query.name} has no dimension columns`);
  }
  if (!context.permissions.canRunHealthQueries(datasource)) {
    context.permissions.throwPermissionError();
  }
  return query;
}

// Saves a finished run's values to the query's Top Values dimensions and
// returns the keys of the ones that changed.
function applyRunToQuery(
  query: ExposureQuery,
  run: DimensionSlicesInterface,
): string[] {
  const changedDimensions = (query.dimensions ?? []).flatMap((column) => {
    const metadata = query.dimensionMetadata?.find(
      (m) => m.dimension === column,
    );
    if (metadata?.customSlices) return [];
    const values = run.results
      .find((r) => r.dimension === column)
      ?.dimensionSlices.map((s) => s.name);
    if (!values?.length) return [];
    return setDimensionValues(query, column, values, false)
      ? [getExperimentDimensionKey(column)]
      : [];
  });
  // Custom lists show this run's shares too
  query.dimensionSlicesId = run.id;
  return changedDimensions;
}
