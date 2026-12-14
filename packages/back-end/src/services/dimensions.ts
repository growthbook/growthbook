import { isEqual } from "lodash";
import {
  Dimension,
  ExperimentDimensionWithSpecifiedSlices,
} from "shared/types/integrations";
import { resolveAnalysisIdentifierType } from "shared/util";
import {
  ExperimentInterface,
  ExposureDimensionsForSnapshot,
  dimensionTimingValidator,
} from "shared/validators";
import {
  countDimensionLevels,
  DEFAULT_DIMENSION_TIMING,
  getDimensionsWithSpecifiedSlices,
  getExperimentDimensionKey,
  getEffectivePrecomputedSqlDimensionIds,
  getExposureQueryDimensions,
  getLatestPhaseVariations,
  MAX_PRECOMPUTED_DIMENSION_CELLS,
  inheritsDatasourceSqlDimensions,
  parseDimensionId,
  precomputedDimensionsEnabled,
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
import { DimensionInterface } from "shared/types/dimension";
import {
  DimensionForSnapshot,
  ExperimentSnapshotSettings,
  SnapshotQueryRunnerKind,
  SnapshotType,
} from "shared/types/experiment-snapshot";
import { ReqContext } from "back-end/types/request";
import {
  findDimensionsByOrganization,
  findDimensionsByIds,
} from "back-end/src/models/DimensionModel";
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

function getPrecomputedExposureDimensionKeys(
  settings: Pick<DataSourceSettings, "exposureDimensionSettings">,
): string[] {
  return (settings.exposureDimensionSettings ?? [])
    .filter((s) => s.precompute)
    .map((s) => s.dimension);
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
