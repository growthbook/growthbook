import { isEqual } from "lodash";
import {
  Dimension,
  ExperimentDimension,
  ExperimentDimensionWithSpecifiedSlices,
} from "shared/types/integrations";
import {
  getSavedQueriesSharingId,
  resolveAnalysisIdentifierType,
} from "shared/util";
import {
  ExperimentInterface,
  ExposureDimensionsForSnapshot,
  DimensionConfigSetting,
  dimensionTimingValidator,
} from "shared/validators";
import {
  applyDimensionConfigChanges,
  countPrecomputedSqlDimensions,
  getColumnsWithValues,
  DEFAULT_DIMENSION_TIMING,
  DimensionConfigChange,
  getDimensionsWithSpecifiedSlices,
  getExposureQueryDimensions,
  getLatestPhaseVariations,
  parseDimensionId,
  trimPrecomputedDimensionsToMaxCells,
} from "shared/experiments";
import {
  MAX_CLUSTER_SUBUNIT_DIMENSIONS,
  MAX_PRECOMPUTED_UNIT_DIMENSIONS,
  PRECOMPUTED_DIMENSION_PREFIX,
} from "shared/constants";
import { isExperimentCoveredByIncrementalPipeline } from "shared/enterprise";
import { DataSourceInterface } from "shared/types/datasource";
import { DimensionInterface } from "shared/types/dimension";
import {
  DimensionForSnapshot,
  ExperimentSnapshotSettings,
  SnapshotQueryRunnerKind,
  SnapshotType,
} from "shared/types/experiment-snapshot";
import { ReqContext } from "back-end/types/request";
import {
  canReadDimension,
  findDimensionsByOrganization,
  findDimensionsByIds,
  findDimensionsByDataSource,
  updateDimension,
} from "back-end/src/models/DimensionModel";
import { updateDataSource } from "back-end/src/models/DataSourceModel";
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
