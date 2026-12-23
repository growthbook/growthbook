import { cloneDeep, isEqual, partition, uniq } from "lodash";
import {
  Dimension,
  ExperimentDimensionWithSpecifiedSlices,
} from "shared/types/integrations";
import {
  getExposureQueryIdentifierTypes,
  getSavedQueriesSharingId,
  isEventForwarderManaged,
  resolveAnalysisIdentifierType,
} from "shared/util";
import {
  ApiDimensionSettings,
  ExperimentInterface,
  ExposureDimensionsForSnapshot,
  DimensionConfigSetting,
  DimensionValuesQuery,
  DimensionValuesRunStatus,
  DimensionValuesTraffic,
  DimensionValuesUpdate,
  dimensionTimingValidator,
  PostStratificationList,
} from "shared/validators";
import {
  applyDimensionConfigChanges,
  applyPostStratificationLists,
  countDimensionLevels,
  countPrecomputedSqlDimensions,
  DIMENSION_SETTINGS_BUDGET_VARIATIONS,
  getColumnsWithValues,
  getOverBudgetColumns,
  getPrecomputedExposureDimensionKeys,
  getUsablePostStratificationDimensions,
  needsPrecompute,
  DEFAULT_DIMENSION_TIMING,
  DimensionConfigChange,
  getDimensionsWithSpecifiedSlices,
  getExperimentDimensionColumn,
  getExperimentDimensionKey,
  getEffectivePrecomputedSqlDimensionIds,
  getExposureQueryDimensions,
  applyDerivedExposureDimensionSettings,
  getLatestPhaseVariations,
  DIMENSION_VALUES_LOOKBACK_DAYS,
  MAX_PRECOMPUTED_DIMENSION_CELLS,
  inheritsDatasourceSqlDimensions,
  parseDimensionId,
  precomputedDimensionsEnabled,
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
import {
  getDataSourceById,
  updateDataSource,
} from "back-end/src/models/DataSourceModel";
import { getQueriesByIds } from "back-end/src/models/QueryModel";
import {
  createDimensionSlices,
  getDimensionSlicesById,
  getDimensionSlicesByIds,
  getLatestDimensionSlicesByQuery,
  getRecentDimensionSlicesForQuery,
  updateDimensionSlices,
} from "back-end/src/models/DimensionSlicesModel";
import {
  BadRequestError,
  ConflictError,
  InvalidDimensionChangesError,
  NotFoundError,
} from "back-end/src/util/errors";
import { usingFileConfig } from "back-end/src/init/config";
import { DimensionSlicesQueryRunner } from "back-end/src/queryRunners/DimensionSlicesQueryRunner";
import { getExposureQuery } from "back-end/src/integrations/sql/queries/exposure-query";
import { orgHasPremiumFeature } from "back-end/src/enterprise";
import {
  getIntegrationFromDatasourceId,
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
  userIdType,
  dimensionIds,
}: {
  context: ReqContext;
  datasource: DataSourceInterface | null;
  exposureQueryId: string | undefined;
  exposureQueryIdentifierType?: string;
  // Picks the default query of a legacy experiment without a query id
  userIdType?: "anonymous" | "user";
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
    const exposureQuery = getExposureQuery(
      datasource,
      exposureQueryId ?? "",
      userIdType,
    );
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
      `A maximum of ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} pre-computed SQL Dimensions are allowed`,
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
    userIdType: experiment.userIdType,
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
      `A maximum of ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} pre-computed SQL Dimensions are allowed`,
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
  userIdType,
  dimensionIds,
  previousDimensionIds = [],
}: {
  context: ReqContext;
  datasource: DataSourceInterface | null;
  // Omitted for an experiment that is being created
  experimentId?: string;
  exposureQueryId: string | undefined;
  exposureQueryIdentifierType?: string;
  userIdType?: "anonymous" | "user";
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
      `A maximum of ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} pre-computed SQL Dimensions are allowed`,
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
      "Pre-computed SQL Dimensions require a datasource with ephemeral Pipeline Mode enabled, or an experiment in Incremental Pipeline mode",
    );
  }

  const { skipped } = await resolvePrecomputedUnitDimensions({
    context,
    datasource,
    exposureQueryId,
    exposureQueryIdentifierType,
    userIdType,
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
      "Pre-computing a SQL Dimension requires a Data Source with Pipeline Mode enabled",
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
      `A maximum of ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} SQL Dimensions per identifier type can be pre-computed`,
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

// An experiment's own list overrides the dimensions its Data Source
// pre-computes for the experiment's identifier type and Project.
export async function getRequestedPrecomputedSqlDimensionIds({
  context,
  experiment,
  datasource,
}: {
  context: ReqContext;
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
}): Promise<string[]> {
  // SQL dimensions only run on a writable pipeline, so skip the lookup without
  // one
  const lookup =
    inheritsDatasourceSqlDimensions(experiment, context.org.settings) &&
    !!datasource.settings.pipelineSettings?.allowWriting;
  return getEffectivePrecomputedSqlDimensionIds(
    experiment,
    datasource,
    lookup ? await findDimensionsByOrganization(context.org.id) : [],
    context.org.settings,
  );
}

async function getQueuedUnitDimensionIds({
  context,
  experiment,
  datasource,
  requestedDimensionIds,
}: {
  context: ReqContext;
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
  requestedDimensionIds: string[];
}): Promise<string[]> {
  const { dimensions, skipped } = await resolvePrecomputedUnitDimensions({
    context,
    datasource,
    exposureQueryId: experiment.exposureQueryId,
    exposureQueryIdentifierType: experiment.exposureQueryIdentifierType,
    userIdType: experiment.userIdType,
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

// The Overall Results query can only expand as many post-stratification
// dimensions as fit its cell limit. Every other pre-computed dimension runs as
// its own breakdown.
export function splitPrecomputedDimensions({
  precomputedDimensions,
  postStratificationDimensions,
  nVariations,
}: {
  precomputedDimensions: ExperimentDimensionWithSpecifiedSlices[];
  postStratificationDimensions: ExperimentDimensionWithSpecifiedSlices[];
  nVariations: number;
}): {
  expanded: ExperimentDimensionWithSpecifiedSlices[];
  queued: ExperimentDimensionWithSpecifiedSlices[];
} {
  const expanded = trimPrecomputedDimensionsToMaxCells(
    postStratificationDimensions,
    nVariations,
  );
  const queued = precomputedDimensions.filter(
    (d) => !expanded.some((e) => e.id === d.id),
  );
  return { expanded, queued };
}

// Until a Data Source's dimension settings are confirmed, every Exposure
// dimension with values is post-stratified and none is pre-computed only, as before the
// settings existed. The derived settings assume 2 variations, so following
// them for an experiment with more would queue a breakdown for every
// Exposure dimension that no longer fits.
export function planExposureDimensionSettings({
  settings,
  exposureQuery,
  dimensionsWithSlices,
  nVariations,
}: {
  settings: Pick<
    DataSourceSettings,
    "exposureDimensionSettings" | "exposureDimensionSettingsConfirmed"
  >;
  exposureQuery: ExposureQuery | undefined;
  // The Exposure dimensions with values that this run can read
  dimensionsWithSlices: ExperimentDimensionWithSpecifiedSlices[];
  nVariations: number;
}): {
  postStratification: ExperimentDimensionWithSpecifiedSlices[];
  precomputedOnly: ExperimentDimensionWithSpecifiedSlices[];
} {
  if (!settings.exposureDimensionSettingsConfirmed) {
    return {
      postStratification: trimPrecomputedDimensionsToMaxCells(
        dimensionsWithSlices,
        nVariations,
      ),
      precomputedOnly: [],
    };
  }
  const byKey = new Map(
    dimensionsWithSlices.map((d) => [getExperimentDimensionKey(d.id), d]),
  );
  const pick = (keys: string[]) =>
    [...new Set(keys)].flatMap((key) => {
      const dimension = byKey.get(key);
      return dimension ? [dimension] : [];
    });
  const { expanded, queued } = splitPrecomputedDimensions({
    precomputedDimensions: pick(getPrecomputedExposureDimensionKeys(settings)),
    postStratificationDimensions: pick(
      exposureQuery?.postStratificationDimensions ?? [],
    ),
    nVariations,
  });
  return { postStratification: expanded, precomputedOnly: queued };
}

function getPrecomputedExposureDimensionsWithoutValues({
  settings,
  columns,
  dimensionsWithSlices,
}: {
  settings: Pick<
    DataSourceSettings,
    "exposureDimensionSettings" | "exposureDimensionSettingsConfirmed"
  >;
  columns: string[];
  dimensionsWithSlices: ExperimentDimensionWithSpecifiedSlices[];
}): string[] {
  if (!settings.exposureDimensionSettingsConfirmed) return [];
  const withValues = new Set(
    dimensionsWithSlices.map((d) => getExperimentDimensionKey(d.id)),
  );
  const available = new Set(columns.map(getExperimentDimensionKey));
  return [...new Set(getPrecomputedExposureDimensionKeys(settings))].filter(
    (key) => available.has(key) && !withValues.has(key),
  );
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
    queuedExposureDimensions: DimensionForSnapshot[];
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

  const enabledByOrg = precomputedDimensionsEnabled(context.org.settings);
  const precomputesBreakdowns =
    snapshotType === "standard" &&
    experiment.type !== "multi-armed-bandit" &&
    !dimension;
  const precomputesExposureBreakdowns = precomputesBreakdowns && enabledByOrg;
  const isClusterExperiment =
    !!experiment.isClusterExperiment && !!experiment.clusterSubUnitIdentifier;

  const nVariations = getLatestPhaseVariations(experiment).length;
  const {
    postStratification: trimmedExposureDimensions,
    precomputedOnly: precomputedOnlyDimensions,
  } = planExposureDimensionSettings({
    settings: datasource.settings,
    exposureQuery,
    dimensionsWithSlices: availableExposureDimensionsWithSlices,
    nVariations,
  });

  // A cluster experiment queries each Exposure dimension on its own, so it also takes the
  // pre-compute-only ones, each within the cell limit by itself. Elsewhere
  // every snapshot dimension is post-stratified.
  const snapshotExposureDimensions = !isClusterExperiment
    ? trimmedExposureDimensions
    : [...trimmedExposureDimensions, ...precomputedOnlyDimensions].filter(
        (d) =>
          countDimensionLevels([d], nVariations) <=
          MAX_PRECOMPUTED_DIMENSION_CELLS,
      );

  // A breakdown on the Incremental Pipeline is bucketed by the dimension's saved
  // values, as its queued breakdown is, so a manual refresh shows the same rows
  const savedValues =
    dimension && runnerKind === "incremental-exploratory"
      ? availableExposureDimensionsWithSlices.find(
          (d) => getExperimentDimensionKey(d.id) === dimension,
        )?.specifiedSlices
      : undefined;
  let dimensions: DimensionForSnapshot[] = dimension
    ? [savedValues ? { id: dimension, slices: savedValues } : { id: dimension }]
    : [];
  if (precomputesExposureBreakdowns) {
    dimensions = snapshotExposureDimensions.map((d) => ({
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
  // post-stratifies any Overall Results run.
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
      postStratifies = enabledByOrg;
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
  const queuesBreakdowns = isIncrementalOverallUpdate(runnerKind);
  // A failed lookup pre-computes nothing rather than failing the update
  const requestedSqlDimensionIds =
    precomputesBreakdowns || queuesBreakdowns
      ? await getRequestedPrecomputedSqlDimensionIds({
          context,
          experiment,
          datasource,
        }).catch((e) => {
          logger.error(
            { err: e, experimentId: experiment.id },
            "Failed to look up the Data Source's pre-computed dimensions",
          );
          return [];
        })
      : [];

  const precomputedUnitDimensionIds = precomputesBreakdowns
    ? await getEligiblePrecomputedUnitDimensionIds({
        context,
        experiment,
        datasource,
        dimensionIds: requestedSqlDimensionIds,
      })
    : [];

  let queuedExposureDimensions: DimensionForSnapshot[] = [];
  let queuedStandaloneDimensions: string[] = [];
  if (queuesBreakdowns) {
    if (precomputesExposureBreakdowns) {
      // A cluster experiment pre-computes these in its own snapshot, so it
      // queues only the ones that didn't fit there
      const inSnapshot = new Set(dimensions.map((d) => d.id));
      // Bucketed by their saved values, as in the main update
      queuedExposureDimensions = precomputedOnlyDimensions
        .filter(
          (d) =>
            !isClusterExperiment ||
            !inSnapshot.has(PRECOMPUTED_DIMENSION_PREFIX + d.id),
        )
        .map((d) => ({
          id: getExperimentDimensionKey(d.id),
          slices: d.specifiedSlices,
        }));
      // A pre-computed Exposure dimension without saved values can't be bucketed in the
      // main query, so it is queued for every experiment
      queuedExposureDimensions.push(
        ...getPrecomputedExposureDimensionsWithoutValues({
          settings: datasource.settings,
          columns: availableExposureDimensions.map((d) => d.id),
          dimensionsWithSlices: availableExposureDimensionsWithSlices,
        }).map((id) => ({ id })),
      );
    }
    // A failed lookup queues nothing rather than failing the update
    queuedStandaloneDimensions = await getQueuedUnitDimensionIds({
      context,
      experiment,
      datasource,
      requestedDimensionIds: requestedSqlDimensionIds,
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

export type DimensionChangeProblem = {
  key: string;
  message: string;
  // The values update it's about, for values problems
  index?: number;
  // The key names no dimension the user can see
  unknown?: boolean;
  // The post-stratification order it's about, and the entry within it
  list?: { index: number; entry?: number };
  // The `postStratified` update it's about
  postStratified?: number;
};

type DimensionChangeChecks = {
  problems: DimensionChangeProblem[];
  // A missing permission is a 403 rather than one of the listed problems
  forbidden: boolean;
};

// Internal endpoints report only the first problem
function throwFirstDimensionProblem(
  context: ReqContext,
  { problems, forbidden }: DimensionChangeChecks,
): void {
  if (forbidden) context.permissions.throwPermissionError();
  if (problems.length) throw new BadRequestError(problems[0].message);
}

export function assertNoDimensionProblems(
  context: ReqContext,
  { problems, forbidden }: DimensionChangeChecks,
  getPath: (problem: DimensionChangeProblem) => string,
): void {
  if (forbidden) context.permissions.throwPermissionError();
  if (problems.length) {
    throw new InvalidDimensionChangesError(
      problems
        .map((p) => ({ path: getPath(p), message: p.message }))
        .sort(compareByRequestPath),
    );
  }
}

// Plain string order would put [10] before [2]
export function compareByRequestPath(
  a: { path: string },
  b: { path: string },
): number {
  const key = (path: string) =>
    path.replace(/\[(\d+)\]/g, (_, n: string) => `[${n.padStart(6, "0")}]`);
  return key(a.path).localeCompare(key(b.path));
}

export async function getEditableDataSource(
  context: ReqContext,
  id: string,
): Promise<DataSourceInterface> {
  if (usingFileConfig()) {
    throw new BadRequestError(
      "Dimensions can't be changed while Data Sources are managed by config.yml",
    );
  }
  const datasource = await getDataSourceById(context, id);
  if (!datasource) {
    throw new NotFoundError("Could not find Data Source");
  }
  return datasource;
}

export type DimensionConfigPlan = DimensionChangeChecks & {
  settings: DataSourceSettings;
  changes: DimensionConfigChange[];
  // Any explicit flag saves settings never saved, so derivation can't undo it
  confirms: boolean;
  sqlUpdates: { dimension: DimensionInterface; precompute: boolean }[];
  // The Data Source's SQL dimensions the user can read, as they'd be saved
  sqlDimensions: DimensionInterface[];
};

// Keys are `exp:<column>` for exposure dimensions, else a SQL dimension's id
export async function planDimensionConfig(
  context: ReqContext,
  datasource: DataSourceInterface,
  requested: DimensionConfigSetting[],
  checkListPermissions = true,
): Promise<DimensionConfigPlan> {
  const problems: DimensionChangeProblem[] = [];
  let forbidden = false;
  const seen = new Set<string>();
  const dimensionSettings = requested.filter(({ dimension }) => {
    if (!seen.has(dimension)) {
      seen.add(dimension);
      return true;
    }
    const parsed = parseDimensionId(dimension);
    problems.push({
      key: dimension,
      message: `${parsed.kind === "experiment" ? parsed.column : dimension} is listed more than once. List each dimension once, with all of its changes.`,
    });
    return false;
  });
  const isExposureDimension = (s: DimensionConfigSetting) =>
    parseDimensionId(s.dimension).kind === "experiment";
  const sqlSettings = new Map(
    dimensionSettings
      .filter((s) => !isExposureDimension(s))
      .map((s) => [s.dimension, s.precompute]),
  );

  const readableIds = new Set([datasource.id]);
  const allSqlDimensions = await findDimensionsByDataSource(
    datasource.id,
    context.org.id,
  );
  const sqlDimensions = allSqlDimensions.filter((d) =>
    canReadDimension(context, d, readableIds),
  );
  const sqlUpdates: DimensionConfigPlan["sqlUpdates"] = [];
  sqlSettings.forEach((precompute, id) => {
    // Hidden dimensions get the same error as missing ones
    const dimension = sqlDimensions.find((d) => d.id === id);
    if (!dimension) {
      problems.push({
        key: id,
        message: `Unknown SQL Dimension: ${id}`,
        unknown: true,
      });
      return;
    }
    if (!!dimension.precompute === precompute) return;
    // Matches updateDimension: API-managed ones are open to API keys
    if (
      dimension.managedBy === "config" ||
      (dimension.managedBy === "api" && context.auditUser?.type !== "api_key")
    ) {
      problems.push({
        key: id,
        message:
          dimension.managedBy === "config"
            ? `${dimension.name} is managed by config.yml, so its pre-compute can't be changed`
            : `${dimension.name} is managed by the API, so only an API key can change its pre-compute`,
      });
      return;
    }
    if (!context.permissions.canUpdateDimension(dimension, dimension)) {
      forbidden = true;
      return;
    }
    sqlUpdates.push({ dimension, precompute });
  });
  const turnedOn = sqlUpdates.filter((u) => u.precompute);
  if (
    turnedOn.length &&
    !datasourceHasWritablePipeline({ context, datasource })
  ) {
    turnedOn.forEach(({ dimension }) =>
      problems.push({
        key: dimension.id,
        message:
          "Pre-computing a SQL Dimension requires a Data Source with Pipeline Mode enabled",
      }),
    );
  } else {
    // Counted on the whole save; hidden ones count, so the message omits totals
    const updated = new Map(
      sqlUpdates.map(({ dimension, precompute }) => [dimension.id, precompute]),
    );
    const counts = countPrecomputedSqlDimensions(
      allSqlDimensions.map((d) => ({
        ...d,
        precompute: updated.get(d.id) ?? d.precompute,
      })),
    );
    turnedOn
      .filter(
        ({ dimension }) =>
          (counts.get(dimension.userIdType) ?? 0) >
          MAX_PRECOMPUTED_UNIT_DIMENSIONS,
      )
      .forEach(({ dimension }) =>
        problems.push({
          key: dimension.id,
          message: `A maximum of ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} SQL Dimensions per identifier type can be pre-computed`,
        }),
      );
  }

  const saved = datasource.settings?.queries?.exposure ?? [];
  const columnKeys = new Set(
    saved.flatMap((q) => (q.dimensions ?? []).map(getExperimentDimensionKey)),
  );
  const exposureDimensionSettings = dimensionSettings.filter((s) => {
    const parsed = parseDimensionId(s.dimension);
    if (parsed.kind !== "experiment") return false;
    if (columnKeys.has(s.dimension)) return true;
    problems.push({
      key: s.dimension,
      message: `Unknown Exposure Dimension: ${parsed.column}`,
      unknown: true,
    });
    return false;
  });
  let changes: DimensionConfigChange[] = [];
  let settings = datasource.settings;
  const confirms =
    exposureDimensionSettings.length > 0 &&
    !datasource.settings.exposureDimensionSettingsConfirmed;
  if (exposureDimensionSettings.length) {
    ({ settings, changes } = applyDimensionConfigChanges(
      datasource.settings,
      exposureDimensionSettings,
    ));
    // Confirming freezes the flags of every query, even when no flag changes
    if (
      (changes.length || confirms) &&
      !context.permissions.canUpdateDataSourceSettings(datasource)
    ) {
      forbidden = true;
    }
    // Without incremental refresh, one with no values anywhere would never run
    const incremental = hasIncrementalRefresh(context, datasource);
    changes.forEach((c) => {
      const parsed = parseDimensionId(c.dimension);
      if (
        !incremental &&
        c.precompute &&
        parsed.kind === "experiment" &&
        !saved.some((q) => getColumnsWithValues(q).has(parsed.column))
      ) {
        problems.push({
          key: c.dimension,
          message: `${parsed.column} has no values on any assignment query. Set its values first, or in the same request. Only a Data Source with incremental refresh can pre-compute an Exposure Dimension without values.`,
        });
      }
      if (
        checkListPermissions &&
        c.postStratificationExposureQueryIds
          .flatMap((id) => getSavedQueriesSharingId(saved, id))
          .some(
            (q) => !context.permissions.canUpdateExposureQuery(q, datasource),
          )
      ) {
        forbidden = true;
      }
    });
  }

  return {
    problems,
    forbidden,
    settings,
    changes,
    confirms,
    sqlUpdates,
    sqlDimensions: sqlDimensions.map((d) => {
      const update = sqlUpdates.find((u) => u.dimension.id === d.id);
      return update ? { ...d, precompute: update.precompute } : d;
    }),
  };
}

export async function saveDimensionConfig(
  context: ReqContext,
  datasource: DataSourceInterface,
  dimensionSettings: DimensionConfigSetting[],
): Promise<void> {
  const plan = await planDimensionConfig(
    context,
    datasource,
    dimensionSettings,
  );
  throwFirstDimensionProblem(context, plan);
  await writeDimensionSettings(context, datasource, plan);
}

function getValidPostStratificationLists(
  saved: ExposureQuery[],
  lists: PostStratificationList[],
  problems: DimensionChangeProblem[],
): (PostStratificationList & { query: ExposureQuery })[] {
  const seen = new Set<string>();
  return lists.flatMap(({ id, dimensions }) => {
    const query = saved.find((q) => q.id === id);
    if (!query) {
      problems.push({
        key: id,
        message: `Unknown assignment query: ${id}`,
      });
      return [];
    }
    if (seen.has(query.id)) {
      problems.push({
        key: id,
        message: `${query.name} is listed more than once. List each assignment query once.`,
      });
      return [];
    }
    seen.add(query.id);
    const keys = new Set(
      (query.dimensions ?? []).map(getExperimentDimensionKey),
    );
    const withValues = getColumnsWithValues(query);
    const seenKeys = new Set<string>();
    const valid = dimensions.filter((key) => {
      const name = getExperimentDimensionColumn(key);
      const message = !keys.has(key)
        ? `${name} isn't a dimension of the ${query.name} assignment query`
        : seenKeys.has(key)
          ? `${name} is listed more than once for the ${query.name} assignment query`
          : !withValues.has(name)
            ? `${name} has no values in the ${query.name} assignment query, so it can't be used for post-stratification there. Set its values first.`
            : null;
      seenKeys.add(key);
      if (message === null) return true;
      problems.push({ key, message });
      return false;
    });
    return [{ id, query, dimensions: valid }];
  });
}

export async function savePostStratification(
  context: ReqContext,
  datasource: DataSourceInterface,
  requested: PostStratificationList[],
  precompute: string[],
): Promise<void> {
  const { settings } = datasource;
  const saved = settings.queries?.exposure ?? [];
  const problems: DimensionChangeProblem[] = [];
  const lists = getValidPostStratificationLists(saved, requested, problems);
  const flagged = new Set(getPrecomputedExposureDimensionKeys(settings));
  const [turnedOn, notPrecomputed] = partition(
    uniq(
      lists.flatMap(({ query, dimensions }) =>
        dimensions.filter((d) => needsPrecompute(query, d, flagged)),
      ),
    ),
    (d) => precompute.includes(d),
  );
  notPrecomputed.forEach((key) =>
    problems.push({
      key,
      message: `${getExperimentDimensionColumn(key)} isn't pre-computed, which post-stratification needs. Reload the page to see the latest settings, then try again.`,
    }),
  );
  // Confirming freezes the flags of every query, even when no flag changes
  const changesFlags =
    turnedOn.length > 0 || !settings.exposureDimensionSettingsConfirmed;
  const forbidden =
    (changesFlags &&
      !context.permissions.canUpdateDataSourceSettings(datasource)) ||
    lists.some(
      ({ id }) => !canUpdateExposureQueryById(context, datasource, id),
    );
  throwFirstDimensionProblem(context, { problems, forbidden });
  await updateDataSource(
    context,
    datasource,
    {
      settings: applyPostStratificationLists(settings, lists, turnedOn),
      dateUpdated: new Date(),
    },
    // Only dimension settings change, never the queries' SQL
    { skipExposureQueryValidation: true },
  );
}

// The save runs later as whoever started the refresh, so check access now
export function assertCanApplyDimensionValuesRun(
  context: ReqContext,
  datasource: DataSourceInterface,
  exposureQueryId: string,
): void {
  if (
    !context.permissions.canUpdateDataSourceSettings(datasource) ||
    !canUpdateExposureQueryById(context, datasource, exposureQueryId)
  ) {
    context.permissions.throwPermissionError();
  }
}

function canUpdateExposureQueryById(
  context: ReqContext,
  datasource: DataSourceInterface,
  exposureQueryId: string,
): boolean {
  return getSavedQueriesSharingId(
    datasource.settings?.queries?.exposure ?? [],
    exposureQueryId,
  ).every((q) => context.permissions.canUpdateExposureQuery(q, datasource));
}

// Mutates `settings`, which holds the query as updated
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

// Stored statuses freeze if the runner's server stops, so its queries decide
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
  query.dimensionMetadata = metadata;
  return true;
}

function getColumnFromKey(dimension: string): string {
  const parsed = parseDimensionId(dimension);
  if (parsed.kind !== "experiment" || parsed.precomputed) {
    throw new BadRequestError(`Unknown Exposure Dimension: ${dimension}`);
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
              noTraffic: status === "succeeded" && !latest.results.length,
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

export type DimensionValuesPlan = DimensionChangeChecks & {
  settings: DataSourceSettings;
  changed: boolean;
};

export async function planDimensionValues(
  context: ReqContext,
  datasource: DataSourceInterface,
  updates: DimensionValuesUpdate[],
): Promise<DimensionValuesPlan> {
  const problems: DimensionChangeProblem[] = [];
  let forbidden = false;
  const settings = cloneDeep(datasource.settings);
  const runs = await getDimensionSlicesByIds(context.org.id, [
    ...(settings.queries?.exposure ?? []).flatMap((q) =>
      q.dimensionSlicesId ? [q.dimensionSlicesId] : [],
    ),
    ...updates.flatMap((u) => (u.run ? [u.run] : [])),
  ]);
  const changed = new Map<string, ExposureQuery>();
  const requestedRuns = new Map<string, string>();
  for (const [index, update] of updates.entries()) {
    try {
      const query = findEditableExposureQuery(settings, update.source.id);
      const column = getColumnFromKey(update.dimension);
      if (!(query.dimensions ?? []).includes(column)) {
        throw new BadRequestError(
          `${column} isn't an Exposure Dimension of ${query.name}`,
        );
      }
      // One refresh per query, as each saves to all its exposure dimensions
      if (update.run) {
        const requested = requestedRuns.get(query.id);
        if (requested && requested !== update.run) {
          throw new BadRequestError(
            `This request names two different refreshes for ${query.name}. Saving a refresh updates every Top Values Exposure Dimension of its assignment query, so use the same refresh for all of them.`,
          );
        }
        requestedRuns.set(query.id, update.run);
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
        if (!run) {
          const elsewhere = runs.some(
            (r) => r.id === update.run && r.datasource === datasource.id,
          );
          throw new BadRequestError(
            elsewhere
              ? `${update.run} is a refresh of another assignment query`
              : `Unknown refresh: ${update.run}`,
          );
        }
        if (getDimensionValuesRunStatus(run) !== "succeeded") {
          throw new BadRequestError(
            `${update.run} can't be saved because it hasn't succeeded. It's still running, or it failed or was cancelled.`,
          );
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
    } catch (e) {
      if (!(e instanceof BadRequestError)) throw e;
      problems.push({ key: update.dimension, message: e.message, index });
    }
  }

  for (const [id, previous] of changed) {
    if (!canUpdateExposureQueryById(context, datasource, id)) forbidden = true;
    const before = cloneDeep(settings.exposureDimensionSettings ?? []);
    syncDimensionSettingsWithSavedValues({
      context,
      datasource,
      settings,
      previous,
      checkPermissions: false,
    });
    // The flags apply to every query on the Data Source, so changing them
    // needs more than access to this query.
    if (
      !isEqual(before, settings.exposureDimensionSettings ?? []) &&
      !context.permissions.canUpdateDataSourceSettings(datasource)
    ) {
      forbidden = true;
    }
  }
  return { problems, forbidden, settings, changed: changed.size > 0 };
}

export async function writeDimensionValues(
  context: ReqContext,
  datasource: DataSourceInterface,
  plan: DimensionValuesPlan,
): Promise<void> {
  if (!plan.changed) return;
  await updateDataSource(
    context,
    datasource,
    { settings: plan.settings, dateUpdated: new Date() },
    // Only values change, never the queries' SQL
    { skipExposureQueryValidation: true },
  );
}

export async function saveDimensionValues(
  context: ReqContext,
  datasource: DataSourceInterface,
  updates: DimensionValuesUpdate[],
): Promise<void> {
  const plan = await planDimensionValues(context, datasource, updates);
  throwFirstDimensionProblem(context, plan);
  await writeDimensionValues(context, datasource, plan);
}

// Starting a run saves nothing, so it only needs permission to run queries.
export function assertCanStartDimensionValuesRun(
  context: ReqContext,
  datasource: DataSourceInterface,
  exposureQueryId: string,
): ExposureQuery {
  const query = findEditableExposureQuery(datasource.settings, exposureQueryId);
  if (!query.dimensions?.length) {
    throw new BadRequestError(
      `${query.name} has no Exposure Dimensions to refresh`,
    );
  }
  if (!context.permissions.canRunHealthQueries(datasource)) {
    context.permissions.throwPermissionError();
  }
  return query;
}

export const DIMENSION_VALUES_CANCELLED = "Cancelled";

// Only recent refreshes are checked, so many failures keep the saved values
const LATEST_FINISHED_RUN_LOOKBACK = 20;

export async function getLatestFinishedDimensionValuesRun(
  context: ReqContext,
  datasource: DataSourceInterface,
  exposureQueryId: string,
): Promise<DimensionSlicesInterface | null> {
  const runs = await getRecentDimensionSlicesForQuery(
    context.org.id,
    datasource.id,
    exposureQueryId,
    LATEST_FINISHED_RUN_LOOKBACK,
  );
  const statuses = await getDimensionValuesRunStatuses(context, runs);
  return runs.find((r) => statuses.get(r.id) === "succeeded") ?? null;
}

export async function getJoinableDimensionValuesRun(
  context: ReqContext,
  datasource: DataSourceInterface,
  exposureQueryId: string,
  applyWhenFinished: boolean,
): Promise<DimensionSlicesInterface | null> {
  const [latest] = await getRecentDimensionSlicesForQuery(
    context.org.id,
    datasource.id,
    exposureQueryId,
    1,
  );
  if (
    !latest ||
    (await getDimensionValuesRunStatuses(context, [latest])).get(latest.id) !==
      "running"
  ) {
    return null;
  }
  // Turning the save on mid-run could miss its finish and run as its starter
  if (applyWhenFinished && !latest.applyWhenFinished) {
    throw new ConflictError(
      `A refresh of assignment query ${exposureQueryId} is already running without \`applyWhenFinished\`, which can't be turned on once a refresh has started. Wait for it to finish, then save it with a \`topValues\` update that names its \`runId\`.`,
    );
  }
  return latest;
}

export async function startDimensionValuesRun(
  context: ReqContext,
  datasource: DataSourceInterface,
  exposureQueryId: string,
  {
    applyWhenFinished = false,
    returnFailedStart = false,
  }: {
    applyWhenFinished?: boolean;
    // Return a refresh that failed to start as a failed run rather than throw
    returnFailedStart?: boolean;
  } = {},
): Promise<DimensionSlicesInterface> {
  const query = assertCanStartDimensionValuesRun(
    context,
    datasource,
    exposureQueryId,
  );
  if (applyWhenFinished) {
    assertCanApplyDimensionValuesRun(context, datasource, exposureQueryId);
  }

  // One run per query at a time; a second click waits on the first
  const running = await getJoinableDimensionValuesRun(
    context,
    datasource,
    query.id,
    applyWhenFinished,
  );
  if (running) return running;

  const integration = await getIntegrationFromDatasourceId(
    context,
    datasource.id,
    true,
  );
  const model = await createDimensionSlices({
    organization: context.org.id,
    dataSourceId: datasource.id,
    queryId: query.id,
    applyWhenFinished,
  });
  const runner = new DimensionSlicesQueryRunner(context, model, integration);
  let run: DimensionSlicesInterface;
  try {
    run = await runner.startAnalysis({
      exposureQueryId: query.id,
      lookbackDays: DIMENSION_VALUES_LOOKBACK_DAYS,
    });
  } catch (e) {
    // Without an error the run would read as still starting
    const failed = await updateDimensionSlices(model, {
      error: e.message || "Failed to start the refresh",
    });
    if (returnFailedStart) return failed;
    throw e;
  }
  // A cancel during start had no queries to stop yet
  const latestState = await getDimensionSlicesById(context.org.id, run.id);
  if (latestState?.cancelledAt) {
    await runner.cancelQueries();
    run = await updateDimensionSlices(run, {
      queries: [],
      error: DIMENSION_VALUES_CANCELLED,
    });
  }
  return run;
}

function hasIncrementalRefresh(
  context: ReqContext,
  datasource: DataSourceInterface,
): boolean {
  return (
    datasource.settings.pipelineSettings?.mode === "incremental" &&
    datasourceHasWritablePipeline({ context, datasource })
  );
}

export type DimensionSettingsWarning = {
  column: string;
  exposureQueryId: string;
  message: string;
};

// Only what the change adds, so saving the same settings doesn't repeat it
function getDimensionSettingsWarnings(
  context: ReqContext,
  datasource: DataSourceInterface,
  updated: DataSourceSettings,
): DimensionSettingsWarning[] {
  const incremental = hasIncrementalRefresh(context, datasource);
  const withoutValues = (settings: DataSourceSettings) => {
    const precomputed = new Set(getPrecomputedExposureDimensionKeys(settings));
    return new Set(
      (settings.queries?.exposure ?? []).flatMap((q) => {
        const withValues = getColumnsWithValues(q);
        return (q.dimensions ?? [])
          .filter(
            (c) =>
              precomputed.has(getExperimentDimensionKey(c)) &&
              !withValues.has(c),
          )
          .map((c) => `${q.id}/${c}`);
      }),
    );
  };
  const current = cloneDeep(datasource.settings);
  applyDerivedExposureDimensionSettings(current);
  const before = withoutValues(current);
  const after = withoutValues(updated);
  const overBudgetBefore = new Map(
    (current.queries?.exposure ?? []).map((q) => [
      q.id,
      getOverBudgetColumns(q),
    ]),
  );
  const cellLimit = `${MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString("en-US")}-cell limit`;
  return (updated.queries?.exposure ?? []).flatMap((q) => [
    ...(q.dimensions ?? [])
      .filter((c) => after.has(`${q.id}/${c}`) && !before.has(`${q.id}/${c}`))
      .map((c) => ({
        column: c,
        exposureQueryId: q.id,
        message: incremental
          ? `${c} has no values in the ${q.name} assignment query, so it runs as a separate warehouse query on every experiment update and won't be used for post-stratification in experiments using that query. Refresh its Top Values or set custom values on that assignment query to make it available for post-stratification and, in some cases, reduce query load.`
          : `${c} has no values in the ${q.name} assignment query, so it won't be pre-computed or used for post-stratification in experiments using that query. Refresh its Top Values or set custom values on that assignment query to pre-compute it and make it available for post-stratification.`,
      })),
    ...[...getOverBudgetColumns(q)]
      .filter((c) => !overBudgetBefore.get(q.id)?.has(c))
      .map((c) => ({
        column: c,
        exposureQueryId: q.id,
        message: `${c} goes over the ${cellLimit} in the ${q.name} assignment query, even for experiments with ${DIMENSION_SETTINGS_BUDGET_VARIATIONS} variations, so ${
          incremental
            ? "it runs as a separate warehouse query on every experiment update and won't be used for post-stratification"
            : "it won't be pre-computed or used for post-stratification"
        } in experiments using that query. Post-stratify by fewer dimensions or save fewer values to make room for it.`,
      })),
  ]);
}

export type DimensionSettingsPlan = DimensionChangeChecks & {
  settings: DataSourceSettings;
  warnings: DimensionSettingsWarning[];
  changes: DimensionConfigChange[];
  confirms: boolean;
  listsChanged: boolean;
  sqlUpdates: DimensionConfigPlan["sqlUpdates"];
  sqlDimensions: DimensionInterface[];
  valuesChanged: boolean;
};

export type PostStratifiedUpdate = {
  exposureQueryId: string;
  dimension: string;
  postStratified: boolean;
};

function getPostStratificationLists(
  settings: DataSourceSettings,
  postStratified: PostStratifiedUpdate[],
  orders: PostStratificationList[],
): { lists: PostStratificationList[]; problems: DimensionChangeProblem[] } {
  const problems: DimensionChangeProblem[] = [];
  const queries = settings.queries?.exposure ?? [];
  const flagged = new Set(getPrecomputedExposureDimensionKeys(settings));
  const changed = new Map<string, string[]>();
  const listOf = (q: ExposureQuery) =>
    changed.get(q.id) ?? getUsablePostStratificationDimensions(q);

  postStratified.forEach((update, index) => {
    const { exposureQueryId, dimension } = update;
    const query = queries.find((q) => q.id === exposureQueryId);
    const column = getExperimentDimensionColumn(dimension);
    if (!query || !(query.dimensions ?? []).includes(column)) {
      problems.push({
        key: dimension,
        message: query
          ? `${column} isn't a dimension of the ${query.name} assignment query`
          : `Unknown assignment query: ${exposureQueryId}`,
        postStratified: index,
      });
      return;
    }
    const list = listOf(query);
    if (list.includes(dimension) === update.postStratified) return;
    if (!update.postStratified) {
      changed.set(
        query.id,
        list.filter((d) => d !== dimension),
      );
      return;
    }
    const message = !getColumnsWithValues(query).has(column)
      ? `${column} has no values in the ${query.name} assignment query, so it can't be used for post-stratification there. Set its values first.`
      : needsPrecompute(query, dimension, flagged)
        ? `${column} must be pre-computed to be used for post-stratification. Turn its pre-compute on in the same request.`
        : null;
    if (message) {
      problems.push({ key: dimension, message, postStratified: index });
    }
    changed.set(query.id, [...list, dimension]);
  });

  const seen = new Set<string>();
  orders.forEach(({ id, dimensions }, index) => {
    const query = queries.find((q) => q.id === id);
    if (!query || seen.has(id)) {
      problems.push({
        key: id,
        message: query
          ? `${query.name} is listed more than once. List each assignment query once.`
          : `Unknown assignment query: ${id}`,
        list: { index },
      });
      return;
    }
    seen.add(query.id);
    const list = listOf(query);
    dimensions.forEach((key, entry) => {
      const name = getExperimentDimensionColumn(key);
      if (dimensions.indexOf(key) !== entry) {
        problems.push({
          key,
          message: `${name} is listed more than once for the ${query.name} assignment query`,
          list: { index, entry },
        });
      } else if (!list.includes(key)) {
        problems.push({
          key,
          message: `${name} isn't used for post-stratification in the ${query.name} assignment query. Set its \`postStratified\` to true in the same request, or leave it out of the order.`,
          list: { index, entry },
        });
      }
    });
    const missing = list.filter((key) => !dimensions.includes(key));
    if (missing.length) {
      problems.push({
        key: id,
        message: `The order for the ${query.name} assignment query must list every dimension used for post-stratification there. Missing: ${missing.map(getExperimentDimensionColumn).join(", ")}.`,
        list: { index },
      });
    }
    if (!isEqual(list, dimensions)) changed.set(query.id, dimensions);
  });

  return {
    problems,
    lists: [...changed].map(([id, dimensions]) => ({ id, dimensions })),
  };
}

export async function planDimensionSettings(
  context: ReqContext,
  datasource: DataSourceInterface,
  {
    precompute,
    values,
    postStratified = [],
    postStratificationOrder = [],
  }: {
    precompute: DimensionConfigSetting[];
    values: DimensionValuesUpdate[];
    postStratified?: PostStratifiedUpdate[];
    postStratificationOrder?: PostStratificationList[];
  },
): Promise<DimensionSettingsPlan> {
  const valuesPlan = await planDimensionValues(context, datasource, values);
  // Re-derive from the new values; only dimensions left on use the budget
  const settings = cloneDeep(valuesPlan.settings);
  applyDerivedExposureDimensionSettings(
    settings,
    new Set(precompute.filter((s) => !s.precompute).map((s) => s.dimension)),
  );
  // Lists can undo what a flag did to them, so check permission on the result
  const configPlan = await planDimensionConfig(
    context,
    { ...datasource, settings },
    precompute,
    false,
  );
  const { lists, problems: listProblems } = getPostStratificationLists(
    configPlan.settings,
    postStratified,
    postStratificationOrder,
  );
  const setsLists =
    postStratified.length > 0 || postStratificationOrder.length > 0;
  const updated = setsLists
    ? applyPostStratificationLists(configPlan.settings, lists, [])
    : configPlan.settings;
  const confirms =
    configPlan.confirms ||
    (setsLists && !settings.exposureDimensionSettingsConfirmed);
  const queriesWithChangedLists = (settings.queries?.exposure ?? []).filter(
    (q, i) =>
      !isEqual(
        q.postStratificationDimensions ?? [],
        updated.queries?.exposure?.[i].postStratificationDimensions ?? [],
      ),
  );
  return {
    problems: [...valuesPlan.problems, ...configPlan.problems, ...listProblems],
    forbidden:
      valuesPlan.forbidden ||
      configPlan.forbidden ||
      (confirms &&
        !context.permissions.canUpdateDataSourceSettings(datasource)) ||
      queriesWithChangedLists.some(
        (q) => !canUpdateExposureQueryById(context, datasource, q.id),
      ),
    settings: updated,
    warnings: getDimensionSettingsWarnings(context, datasource, updated),
    changes: configPlan.changes,
    confirms,
    listsChanged: queriesWithChangedLists.length > 0,
    sqlUpdates: configPlan.sqlUpdates,
    sqlDimensions: configPlan.sqlDimensions,
    valuesChanged: valuesPlan.changed,
  };
}

export async function writeDimensionSettings(
  context: ReqContext,
  datasource: DataSourceInterface,
  plan: DimensionConfigPlan & {
    valuesChanged?: boolean;
    listsChanged?: boolean;
  },
): Promise<void> {
  if (
    plan.valuesChanged ||
    plan.changes.length ||
    plan.confirms ||
    plan.listsChanged
  ) {
    await updateDataSource(
      context,
      datasource,
      { settings: plan.settings, dateUpdated: new Date() },
      // Only dimension settings change, never the queries' SQL
      { skipExposureQueryValidation: true },
    );
  }
  for (const { dimension, precompute } of plan.sqlUpdates) {
    await updateDimension(context, dimension, {
      precompute,
      dateUpdated: new Date(),
    });
  }
}

const pendingDimensionValuesApplies = new Map<string, Promise<void>>();

// Each save writes the whole settings it read, so saves run one at a time
export async function applyFinishedDimensionValuesRun(
  context: ReqContext,
  run: DimensionSlicesInterface,
): Promise<void> {
  const key = `${run.organization}/${run.datasource}`;
  const current = (pendingDimensionValuesApplies.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => saveFinishedDimensionValuesRun(context, run));
  pendingDimensionValuesApplies.set(key, current);
  try {
    await current;
  } finally {
    if (pendingDimensionValuesApplies.get(key) === current) {
      pendingDimensionValuesApplies.delete(key);
    }
  }
}

async function saveFinishedDimensionValuesRun(
  context: ReqContext,
  run: DimensionSlicesInterface,
): Promise<void> {
  const datasource = await getDataSourceById(context, run.datasource);
  if (!datasource) return;
  const [query] = await getDimensionValues(context, datasource, {
    query: run.exposureQueryId,
  });
  const updates: DimensionValuesUpdate[] = (query?.dimensions ?? [])
    .filter((d) => d.mode === "topValues")
    .map((d) => ({
      source: { type: "exposureQuery", id: run.exposureQueryId },
      dimension: d.dimension,
      mode: "topValues",
      run: run.id,
    }));
  if (!updates.length) return;
  const plan = await planDimensionValues(context, datasource, updates);
  if (plan.forbidden || plan.problems.length) {
    logger.warn(
      { runId: run.id, problems: plan.problems, forbidden: plan.forbidden },
      "Could not save a finished Top Values refresh",
    );
    return;
  }
  await writeDimensionValues(context, datasource, plan);
}

export function toDimensionSettingsApiInterface(
  settings: DataSourceSettings,
  sqlDimensions: DimensionInterface[],
  valuesQueries: DimensionValuesQuery[],
): ApiDimensionSettings {
  const queries = settings.queries?.exposure ?? [];
  const columns = [...new Set(queries.flatMap((q) => q.dimensions ?? []))];
  return {
    dimensions: [
      ...columns.map((column) => {
        const key = getExperimentDimensionKey(column);
        return {
          type: "exposure" as const,
          column,
          precompute: !!settings.exposureDimensionSettings?.find(
            (s) => s.dimension === key,
          )?.precompute,
          assignmentQueries: queries
            .filter((q) => (q.dimensions ?? []).includes(column))
            .map((q) => {
              const entry = valuesQueries
                .find((v) => v.source.id === q.id)
                ?.dimensions.find((d) => d.column === column);
              return {
                id: q.id,
                postStratified:
                  getUsablePostStratificationDimensions(q).includes(key),
                valuesSource: entry?.mode ?? "topValues",
                values: entry?.values ?? [],
                traffic: entry?.traffic?.topValues ?? null,
              };
            }),
        };
      }),
      ...sqlDimensions.map((d) => ({
        type: "sql" as const,
        dimensionId: d.id,
        name: d.name,
        identifierType: d.userIdType,
        precompute: !!d.precompute,
      })),
    ],
    postStratificationOrder: queries.map((q) => ({
      assignmentQueryId: q.id,
      columns: getUsablePostStratificationDimensions(q).map(
        getExperimentDimensionColumn,
      ),
    })),
  };
}

export function getDimensionValuesRunColumns(run: DimensionSlicesInterface): {
  column: string;
  topValues: { value: string; share: number }[];
}[] {
  return run.results.map((r) => ({
    column: r.dimension,
    topValues: getColumnTraffic(run, r.dimension).topValues,
  }));
}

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
