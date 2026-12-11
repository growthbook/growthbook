import { cloneDeep, omit } from "lodash";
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
import { isProjectListValidForProject } from "../util";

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
  return getDimensionsWithSlicesUnderBudget(exposureQuery).map((d) =>
    getExperimentDimensionKey(d.id),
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

// Unconfirmed settings are derived on every read, so storing them would only
// leave copies that nothing reads.
export function omitUnconfirmedExposureDimensionSettings(
  settings: DataSourceSettings,
): DataSourceSettings {
  if (settings.exposureDimensionSettingsConfirmed) return settings;
  const rest = omit(settings, "exposureDimensionSettings");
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

export function getColumnsWithValues(
  exposureQuery: ExposureQuery,
): Set<string> {
  return new Set(
    (exposureQuery.dimensionMetadata ?? [])
      .filter((m) => m.specifiedSlices?.length)
      .map((m) => m.dimension),
  );
}

// For save paths that only write values: a column that gets its first values
// joins the query's post-stratification list if it's pre-computed. A column
// with no setting yet becomes pre-computed, as it would have before the
// settings were explicit; one turned off stays off.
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
      const setting = exposureDimensionSettings.find(
        (s) => s.dimension === dimension,
      );
      if (setting && !setting.precompute) return;
      if (!setting) {
        exposureDimensionSettings.push({ dimension, precompute: true });
      }
      if (!postStratificationDimensions.includes(dimension)) {
        postStratificationDimensions.push(dimension);
      }
    });
  return { exposureDimensionSettings, postStratificationDimensions };
}

export type DimensionConfigChange = {
  dimension: string;
  precompute: boolean;
  // Assignment queries whose post-stratification list gains (precompute on)
  // or loses (precompute off) the dimension
  postStratificationExposureQueryIds: string[];
};

// Applies pre-compute flags from the Dimensions list and returns confirmed
// settings, plus what each flag change does to post-stratification. Flags that
// match the stored settings are dropped.
export function applyDimensionConfigChanges(
  current: DataSourceSettings,
  columnSettings: ExposureDimensionSetting[],
): { settings: DataSourceSettings; changes: DimensionConfigChange[] } {
  const settings = cloneDeep(current);
  const exposureQueries = settings.queries?.exposure ?? [];
  const keys = new Set(
    exposureQueries.flatMap((q) =>
      (q.dimensions ?? []).map(getExperimentDimensionKey),
    ),
  );
  const flags = new Set(
    (settings.exposureDimensionSettings ?? [])
      .filter((s) => s.precompute)
      .map((s) => s.dimension),
  );
  // Derived settings are off for every column without values, which nobody
  // chose, so only the derived "on" flags are kept when first confirming. A
  // column with no setting gets pre-computed when it gets values.
  const stored = (settings.exposureDimensionSettings ?? []).filter(
    (s) => settings.exposureDimensionSettingsConfirmed || s.precompute,
  );
  const changes: DimensionConfigChange[] = [];

  new Map(columnSettings.map((s) => [s.dimension, s.precompute])).forEach(
    (precompute, dimension) => {
      if (!keys.has(dimension)) {
        throw new Error(`Unknown dimension: ${dimension}`);
      }
      const index = stored.findIndex((s) => s.dimension === dimension);
      // An off flag with nothing stored is still saved, so the column's first
      // values don't turn it on
      if (flags.has(dimension) === precompute && (precompute || index !== -1)) {
        return;
      }
      if (index === -1) stored.push({ dimension, precompute });
      else stored[index] = { dimension, precompute };

      const column = dimension.slice(EXPERIMENT_DIMENSION_KEY_PREFIX.length);
      const postStratificationExposureQueryIds = exposureQueries.flatMap(
        (q) => {
          const list = q.postStratificationDimensions ?? [];
          if (!precompute) {
            if (!list.includes(dimension)) return [];
            q.postStratificationDimensions = list.filter(
              (d) => d !== dimension,
            );
            return [q.id];
          }
          // Pre-computed columns are still post-stratified until they can be
          // chosen apart, so the list follows the flag.
          if (list.includes(dimension) || !getColumnsWithValues(q).has(column))
            return [];
          q.postStratificationDimensions = [...list, dimension];
          return [q.id];
        },
      );
      changes.push({
        dimension,
        precompute,
        postStratificationExposureQueryIds,
      });
    },
  );

  settings.exposureDimensionSettings = stored;
  settings.exposureDimensionSettingsConfirmed = true;
  return { settings, changes };
}

// Per identifier type, for the MAX_PRECOMPUTED_UNIT_DIMENSIONS cap
export function countPrecomputedSqlDimensions(
  dimensions: Pick<DimensionInterface, "userIdType" | "precompute">[],
): Map<string, number> {
  const counts = new Map<string, number>();
  dimensions
    .filter((d) => d.precompute)
    .forEach((d) =>
      counts.set(d.userIdType, (counts.get(d.userIdType) ?? 0) + 1),
    );
  return counts;
}

// Orgs created before the setting existed have it unset, which reads as on,
// the default for new orgs
export function precomputedDimensionsEnabled(
  orgSettings: { disablePrecomputedDimensions?: boolean } | undefined,
): boolean {
  return orgSettings?.disablePrecomputedDimensions !== true;
}
