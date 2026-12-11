import { omit } from "lodash";
import { MAX_PRECOMPUTED_UNIT_DIMENSIONS } from "shared/constants";
import {
  ExperimentDimension,
  ExperimentDimensionWithSpecifiedSlices,
} from "shared/types/integrations";
import {
  DataSourceSettings,
  ExposureDimensionSetting,
  ExposureQuery,
} from "shared/types/datasource";
import { DimensionInterface } from "shared/types/dimension";
import {
  isProjectListValidForProject,
  resolveAnalysisIdentifierType,
} from "../util";

export const MAX_PRECOMPUTED_DIMENSION_CELLS = 1000;
// Data source defaults can't know an experiment's variation count, so the
// budget is counted for the smallest experiment.
export const DIMENSION_SETTINGS_BUDGET_VARIATIONS = 2;

const EXPERIMENT_DIMENSION_KEY_PREFIX = "exp:";

export function getExperimentDimensionKey(column: string): string {
  return `${EXPERIMENT_DIMENSION_KEY_PREFIX}${column}`;
}

// SQL dimension pickers offer the experiment's project's dimensions, plus any
// already in use so a selection never disappears.
export function isDimensionOfferedForProject(
  dimension: Pick<DimensionInterface, "id" | "projects">,
  project: string | undefined,
  keepIds: string[],
): boolean {
  return (
    isProjectListValidForProject(dimension.projects, project) ||
    keepIds.includes(dimension.id)
  );
}

export function getExposureQueryDimensions({
  exposureQuery,
}: {
  exposureQuery: ExposureQuery;
}): ExperimentDimension[] {
  // Stored and config.yml queries can lack `dimensions`, and this runs on
  // every data source read.
  return (exposureQuery.dimensions ?? []).map((d) => {
    return {
      type: "experiment",
      id: d,
    };
  });
}

export function getDimensionsWithSpecifiedSlices({
  dimensions,
  exposureQuery,
}: {
  dimensions: ExperimentDimension[];
  exposureQuery: ExposureQuery;
}): ExperimentDimensionWithSpecifiedSlices[] {
  return (
    exposureQuery.dimensionMetadata?.flatMap((d) => {
      if (
        d.specifiedSlices?.length &&
        dimensions.some((dim) => dim.id === d.dimension)
      ) {
        return [
          {
            type: "experiment",
            id: d.dimension,
            specifiedSlices: d.specifiedSlices,
          },
        ];
      }
      return [];
    }) ?? []
  );
}

export function trimPrecomputedDimensionsToMaxCells(
  dimensions: ExperimentDimensionWithSpecifiedSlices[],
  nVariations: number,
): ExperimentDimensionWithSpecifiedSlices[] {
  let totalLevels = countDimensionLevels(dimensions, nVariations);
  while (totalLevels > MAX_PRECOMPUTED_DIMENSION_CELLS) {
    dimensions = dimensions.slice(0, -1);
    if (dimensions.length === 0) {
      break;
    }
    totalLevels = countDimensionLevels(dimensions, nVariations);
  }

  return dimensions;
}

export function countDimensionLevels(
  dimensions: ExperimentDimensionWithSpecifiedSlices[],
  nVariations: number,
): number {
  const nLevels: number[] = [];
  dimensions.forEach((dim) => {
    // add 1 for __other__ slice
    nLevels.push(dim.specifiedSlices.length + 1);
  });

  return nLevels.reduce((acc, n) => acc * n, 1) * nVariations;
}

function getDimensionsWithSlicesUnderBudget(
  exposureQuery: ExposureQuery,
): ExperimentDimensionWithSpecifiedSlices[] {
  return trimPrecomputedDimensionsToMaxCells(
    getDimensionsWithSpecifiedSlices({
      dimensions: getExposureQueryDimensions({ exposureQuery }),
      exposureQuery,
    }),
    DIMENSION_SETTINGS_BUDGET_VARIATIONS,
  );
}

export function derivePostStratificationDimensions(
  exposureQuery: ExposureQuery,
): string[] {
  // In the order a save stores them, so an unchanged query reads as unchanged
  return orderByExposureQueryColumns(
    exposureQuery,
    getDimensionsWithSlicesUnderBudget(exposureQuery).map((d) =>
      getExperimentDimensionKey(d.id),
    ),
  );
}

export function deriveExposureDimensionSettings(
  exposureQueries: ExposureQuery[],
): ExposureDimensionSetting[] {
  const precomputed = new Set(
    exposureQueries.flatMap(derivePostStratificationDimensions),
  );
  const keys = new Set(
    exposureQueries.flatMap((q) =>
      (q.dimensions ?? []).map(getExperimentDimensionKey),
    ),
  );
  return [...keys].map((dimension) => ({
    dimension,
    precompute: precomputed.has(dimension),
  }));
}

// Mutates. Confirmed settings are left as stored, so an explicit `[]` or
// `false` is kept.
export function applyDerivedExposureDimensionSettings(
  settings: DataSourceSettings,
): void {
  if (settings.exposureDimensionSettingsConfirmed) return;
  const exposureQueries = settings.queries?.exposure ?? [];
  settings.exposureDimensionSettings =
    deriveExposureDimensionSettings(exposureQueries);
  exposureQueries.forEach((q) => {
    q.postStratificationDimensions = derivePostStratificationDimensions(q);
  });
}

// Only confirmed settings are ever stored, so stored ones mean confirmed
export function markStoredExposureDimensionSettingsConfirmed(
  settings: DataSourceSettings,
): void {
  if (settings.exposureDimensionSettings !== undefined) {
    settings.exposureDimensionSettingsConfirmed = true;
  }
}

// Unconfirmed settings are derived on every read, so storing them would only
// leave copies that nothing reads. The marker itself is never stored.
export function omitUnconfirmedExposureDimensionSettings(
  settings: DataSourceSettings,
): DataSourceSettings {
  const stored = omit(settings, "exposureDimensionSettingsConfirmed");
  if (settings.exposureDimensionSettingsConfirmed) return stored;
  const rest = omit(stored, "exposureDimensionSettings");
  const exposure = rest.queries?.exposure;
  if (!rest.queries || !exposure) return rest;
  return {
    ...rest,
    queries: {
      ...rest.queries,
      exposure: exposure.map((q) => omit(q, "postStratificationDimensions")),
    },
  };
}

// Post-stratification keeps Exposure dimensions while they fit the cell budget, so the
// query's column order is their priority.
export function orderByExposureQueryColumns(
  exposureQuery: Pick<ExposureQuery, "dimensions">,
  dimensions: string[],
): string[] {
  const position = new Map(
    (exposureQuery.dimensions ?? []).map((column, i) => [
      getExperimentDimensionKey(column),
      i,
    ]),
  );
  return [...dimensions].sort(
    (a, b) => (position.get(a) ?? Infinity) - (position.get(b) ?? Infinity),
  );
}

function getColumnsWithValues(exposureQuery: ExposureQuery): Set<string> {
  return new Set(
    (exposureQuery.dimensionMetadata ?? [])
      .filter((m) => m.specifiedSlices?.length)
      .map((m) => m.dimension),
  );
}

// For save paths that only write values: a column that gets its first values
// becomes pre-computed and joins the query's post-stratification list, as it
// would have before the settings were explicit.
export function syncExposureDimensionSettingsWithSavedValues({
  settings,
  previous,
  updated,
}: {
  settings: Pick<DataSourceSettings, "exposureDimensionSettings">;
  previous: ExposureQuery;
  updated: ExposureQuery;
}): {
  exposureDimensionSettings: ExposureDimensionSetting[];
  postStratificationDimensions: string[];
} {
  const exposureDimensionSettings = [
    ...(settings.exposureDimensionSettings ?? []),
  ];
  const postStratificationDimensions = [
    ...(updated.postStratificationDimensions ?? []),
  ];
  const hadValues = getColumnsWithValues(previous);
  [...getColumnsWithValues(updated)]
    .filter((column) => !hadValues.has(column))
    .forEach((column) => {
      const dimension = getExperimentDimensionKey(column);
      const index = exposureDimensionSettings.findIndex(
        (s) => s.dimension === dimension,
      );
      if (index === -1) {
        exposureDimensionSettings.push({ dimension, precompute: true });
      } else {
        exposureDimensionSettings[index] = { dimension, precompute: true };
      }
      if (!postStratificationDimensions.includes(dimension)) {
        postStratificationDimensions.push(dimension);
      }
    });
  return {
    exposureDimensionSettings,
    postStratificationDimensions: orderByExposureQueryColumns(
      updated,
      postStratificationDimensions,
    ),
  };
}

// For a request that may leave the flag out: a list of dimensions turns it
// on. A stored experiment has it set when it is read.
export function overridesPrecomputedSqlDimensions(experiment: {
  overridePrecomputedUnitDimensions?: boolean;
  precomputedUnitDimensionIds?: string[];
}): boolean {
  return (
    experiment.overridePrecomputedUnitDimensions ??
    !!experiment.precomputedUnitDimensionIds?.length
  );
}

// The dimensions an experiment inherits from its Data Source. The cap is
// enforced when `precompute` is saved; the slice covers two saves racing past
// it.
export function getDatasourcePrecomputedSqlDimensions<
  T extends Pick<
    DimensionInterface,
    "id" | "datasource" | "userIdType" | "precompute" | "projects"
  >,
>(
  dimensions: T[],
  {
    datasourceId,
    userIdType,
    project,
  }: { datasourceId: string; userIdType: string; project: string | undefined },
): T[] {
  return dimensions
    .filter(
      (d) =>
        d.precompute &&
        d.datasource === datasourceId &&
        d.userIdType === userIdType &&
        // Unlike a picker, an experiment without a Project can't inherit a
        // dimension scoped to Projects: its results would be readable outside
        // them.
        (!d.projects?.length || (!!project && d.projects.includes(project))),
    )
    .slice(0, MAX_PRECOMPUTED_UNIT_DIMENSIONS);
}

// Whether an experiment runs the dimensions its Data Source pre-computes.
// Those follow the org's pre-compute setting; an experiment's own list doesn't.
export function inheritsDatasourceSqlDimensions(
  experiment: { overridePrecomputedUnitDimensions?: boolean; type?: string },
  orgSettings: { disablePrecomputedDimensions?: boolean } | undefined,
): boolean {
  return (
    experiment.type !== "multi-armed-bandit" &&
    !experiment.overridePrecomputedUnitDimensions &&
    precomputedDimensionsEnabled(orgSettings)
  );
}

export function getEffectivePrecomputedSqlDimensionIds<
  T extends Pick<
    DimensionInterface,
    "id" | "datasource" | "userIdType" | "precompute" | "projects"
  >,
>(
  experiment: {
    overridePrecomputedUnitDimensions?: boolean;
    precomputedUnitDimensionIds?: string[];
    exposureQueryId?: string;
    exposureQueryIdentifierType?: string;
    userIdType?: "anonymous" | "user";
    project?: string;
    type?: string;
  },
  datasource:
    | { id: string; settings: Pick<DataSourceSettings, "queries"> }
    | null
    | undefined,
  dimensions: T[],
  orgSettings: { disablePrecomputedDimensions?: boolean } | undefined,
): string[] {
  // Bandits are never pre-computed
  if (experiment.type === "multi-armed-bandit") return [];
  if (experiment.overridePrecomputedUnitDimensions) {
    return [...new Set(experiment.precomputedUnitDimensionIds)];
  }
  if (!inheritsDatasourceSqlDimensions(experiment, orgSettings)) return [];
  // A legacy experiment has no assignment query id and uses the default query
  // for its user id type
  const exposureQueryId =
    experiment.exposureQueryId ||
    (experiment.userIdType === "user" ? "user_id" : "anonymous_id");
  const exposureQuery = datasource?.settings.queries?.exposure?.find(
    (q) => q.id === exposureQueryId,
  );
  if (!datasource || !exposureQuery) return [];
  return getDatasourcePrecomputedSqlDimensions(dimensions, {
    datasourceId: datasource.id,
    userIdType: resolveAnalysisIdentifierType(
      exposureQuery,
      experiment.exposureQueryIdentifierType,
    ),
    project: experiment.project,
  }).map((d) => d.id);
}

// Orgs created before the setting existed have it unset, which reads as on,
// the default for new orgs
export function precomputedDimensionsEnabled(
  orgSettings: { disablePrecomputedDimensions?: boolean } | undefined,
): boolean {
  return orgSettings?.disablePrecomputedDimensions !== true;
}
