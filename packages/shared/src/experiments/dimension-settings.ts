import { omit } from "lodash";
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
  getExposureQueryProjects,
  isProjectListValidForProject,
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
  return { exposureDimensionSettings, postStratificationDimensions };
}

/**
 * Dimension keys that only unreadable assignment queries declare. Responses
 * leave them out of the data source's dimension settings, as they leave out
 * the queries, and saves put them back.
 */
export function getUnreadableExposureDimensionKeys(
  queries: Pick<ExposureQuery, "dimensions" | "projects">[],
  datasourceProjects: string[] | undefined,
  canReadProjects: (projects: string[]) => boolean,
): Set<string> {
  const keys = (q: Pick<ExposureQuery, "dimensions">) =>
    (q.dimensions ?? []).map(getExperimentDimensionKey);
  const readable = new Set<string>();
  const unreadable: string[] = [];
  for (const q of queries) {
    if (canReadProjects(getExposureQueryProjects(q, datasourceProjects))) {
      keys(q).forEach((k) => readable.add(k));
    } else {
      unreadable.push(...keys(q));
    }
  }
  return new Set(unreadable.filter((k) => !readable.has(k)));
}

/**
 * A save only sends back the dimension settings the user was shown, so the
 * saved ones for `hiddenKeys` are put back unchanged. Each goes right after the
 * closest setting before it in the saved list that was submitted again, or
 * first if there is none, so an unchanged visible list gives back the saved
 * list. Submitted settings for those keys are ignored. Returns `submitted`
 * itself when there is nothing to change.
 */
export function withUnreadableExposureDimensionSettings(
  saved: ExposureDimensionSetting[] | undefined,
  submitted: ExposureDimensionSetting[] | undefined,
  hiddenKeys: Set<string>,
): ExposureDimensionSetting[] | undefined {
  if (!hiddenKeys.size) return submitted;
  const kept = (submitted ?? []).filter((s) => !hiddenKeys.has(s.dimension));
  const keptKeys = new Set(kept.map((s) => s.dimension));
  // Hidden settings keyed by the visible one they follow; null means first.
  const after = new Map<string | null, ExposureDimensionSetting[]>();
  let anchor: string | null = null;
  for (const s of saved ?? []) {
    if (!hiddenKeys.has(s.dimension)) {
      if (keptKeys.has(s.dimension)) anchor = s.dimension;
      continue;
    }
    after.set(anchor, [...(after.get(anchor) ?? []), s]);
  }
  if (!after.size && kept.length === (submitted ?? []).length) return submitted;
  const merged = [...(after.get(null) ?? [])];
  for (const s of kept) {
    merged.push(s, ...(after.get(s.dimension) ?? []));
    after.delete(s.dimension);
  }
  return merged;
}

// Orgs created before the setting existed have it unset, which reads as on,
// the default for new orgs
export function precomputedDimensionsEnabled(
  orgSettings: { disablePrecomputedDimensions?: boolean } | undefined,
): boolean {
  return orgSettings?.disablePrecomputedDimensions !== true;
}
