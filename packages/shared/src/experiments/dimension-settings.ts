import { cloneDeep, omit, partition } from "lodash";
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
  getExperimentExposureQueryId,
  getExposureQueryProjects,
  isProjectListValidForProject,
  resolveAnalysisIdentifierType,
} from "../util";

export const MAX_PRECOMPUTED_DIMENSION_CELLS = 1000;
// Data source defaults can't know an experiment's variation count, so the
// budget is counted for the smallest experiment.
export const DIMENSION_SETTINGS_BUDGET_VARIATIONS = 2;
// Values runs from the Dimensions page look back 14 days, like Auto Slices
export const DIMENSION_VALUES_LOOKBACK_DAYS = 14;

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

// Dimensions being turned off keep their place but use none of the budget
function getDimensionsWithSlicesUnderBudget(
  exposureQuery: ExposureQuery,
  beingTurnedOff?: Set<string>,
): ExperimentDimensionWithSpecifiedSlices[] {
  const dimensions = getDimensionsWithSpecifiedSlices({
    dimensions: getExposureQueryDimensions({ exposureQuery }),
    exposureQuery,
  });
  const [leaving, staying] = partition(dimensions, (d) =>
    beingTurnedOff?.has(getExperimentDimensionKey(d.id)),
  );
  return [
    ...trimPrecomputedDimensionsToMaxCells(
      staying,
      DIMENSION_SETTINGS_BUDGET_VARIATIONS,
    ),
    ...leaving,
  ];
}

export function derivePostStratificationDimensions(
  exposureQuery: ExposureQuery,
  beingTurnedOff?: Set<string>,
): string[] {
  // In the order a save stores them, so an unchanged query reads as unchanged
  return orderByExposureQueryColumns(
    exposureQuery,
    getDimensionsWithSlicesUnderBudget(exposureQuery, beingTurnedOff).map((d) =>
      getExperimentDimensionKey(d.id),
    ),
  );
}

export function deriveExposureDimensionSettings(
  exposureQueries: ExposureQuery[],
  beingTurnedOff?: Set<string>,
): ExposureDimensionSetting[] {
  const precomputed = new Set(
    exposureQueries.flatMap((q) =>
      derivePostStratificationDimensions(q, beingTurnedOff),
    ),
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
  beingTurnedOff?: Set<string>,
): void {
  if (settings.exposureDimensionSettingsConfirmed) return;
  const exposureQueries = settings.queries?.exposure ?? [];
  settings.exposureDimensionSettings = deriveExposureDimensionSettings(
    exposureQueries,
    beingTurnedOff,
  );
  exposureQueries.forEach((q) => {
    q.postStratificationDimensions = derivePostStratificationDimensions(
      q,
      beingTurnedOff,
    );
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

export function getColumnsWithValues(
  exposureQuery: ExposureQuery,
): Set<string> {
  return new Set(
    (exposureQuery.dimensionMetadata ?? [])
      .filter((m) => m.specifiedSlices?.length)
      .map((m) => m.dimension),
  );
}

// One with no setting yet becomes pre-computed, as before settings existed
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
  const exposureQueryId = getExperimentExposureQueryId(experiment);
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

export type DimensionConfigChange = {
  dimension: string;
  precompute: boolean;
  // Assignment queries whose post-stratification list gains or loses it
  postStratificationExposureQueryIds: string[];
};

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
  // Nobody chose the derived "off" flags, so confirming keeps only "on" ones
  const stored = (settings.exposureDimensionSettings ?? []).filter(
    (s) => settings.exposureDimensionSettingsConfirmed || s.precompute,
  );
  const changes: DimensionConfigChange[] = [];

  for (const { dimension, precompute } of columnSettings) {
    if (!keys.has(dimension)) {
      throw new Error(`Unknown dimension: ${dimension}`);
    }
    const index = stored.findIndex((s) => s.dimension === dimension);
    // Saved even with nothing stored, so first values don't turn it on
    if (flags.has(dimension) === precompute && (precompute || index !== -1)) {
      continue;
    }
    if (index === -1) stored.push({ dimension, precompute });
    else stored[index] = { dimension, precompute };

    const column = dimension.slice(EXPERIMENT_DIMENSION_KEY_PREFIX.length);
    const postStratificationExposureQueryIds = exposureQueries.flatMap((q) => {
      const list = q.postStratificationDimensions ?? [];
      if (!precompute) {
        if (!list.includes(dimension)) return [];
        q.postStratificationDimensions = list.filter((d) => d !== dimension);
        return [q.id];
      }
      // Post-stratification follows pre-compute until they can be chosen apart
      if (list.includes(dimension) || !getColumnsWithValues(q).has(column))
        return [];
      q.postStratificationDimensions = [...list, dimension];
      return [q.id];
    });
    changes.push({
      dimension,
      precompute,
      postStratificationExposureQueryIds,
    });
  }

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
