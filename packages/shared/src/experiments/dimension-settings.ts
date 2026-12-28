import { cloneDeep, isEqual, omit } from "lodash";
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

export function getExperimentDimensionColumn(key: string): string {
  return key.startsWith(EXPERIMENT_DIMENSION_KEY_PREFIX)
    ? key.slice(EXPERIMENT_DIMENSION_KEY_PREFIX.length)
    : key;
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

// Skips columns the query has since lost, or that lost their values
function getListedDimensions(
  exposureQuery: ExposureQuery,
): ExperimentDimensionWithSpecifiedSlices[] {
  const byKey = new Map(
    getDimensionsWithSpecifiedSlices({
      dimensions: getExposureQueryDimensions({ exposureQuery }),
      exposureQuery,
    }).map((d) => [getExperimentDimensionKey(d.id), d]),
  );
  return [...new Set(exposureQuery.postStratificationDimensions)].flatMap(
    (key) => byKey.get(key) ?? [],
  );
}

// Before any cell limit, which depends on the number of variations
export function getPostStratificationOrder(
  settings: Pick<DataSourceSettings, "exposureDimensionSettingsConfirmed">,
  exposureQuery: ExposureQuery,
): ExperimentDimensionWithSpecifiedSlices[] {
  return settings.exposureDimensionSettingsConfirmed
    ? getListedDimensions(exposureQuery)
    : getDimensionsWithSpecifiedSlices({
        dimensions: getExposureQueryDimensions({ exposureQuery }),
        exposureQuery,
      });
}

export function derivePostStratificationDimensions(
  exposureQuery: ExposureQuery,
  beingTurnedOff?: Set<string>,
): string[] {
  const order = getPostStratificationOrder({}, exposureQuery);
  // Dimensions being turned off keep their place but use none of the budget
  const isLeaving = (d: ExperimentDimensionWithSpecifiedSlices) =>
    !!beingTurnedOff?.has(getExperimentDimensionKey(d.id));
  const fits = new Set(
    trimPrecomputedDimensionsToMaxCells(
      order.filter((d) => !isLeaving(d)),
      DIMENSION_SETTINGS_BUDGET_VARIATIONS,
    ),
  );
  return order
    .filter((d) => isLeaving(d) || fits.has(d))
    .map((d) => getExperimentDimensionKey(d.id));
}

export function getPostStratificationList(
  settings: Pick<DataSourceSettings, "exposureDimensionSettingsConfirmed">,
  exposureQuery: ExposureQuery,
): string[] {
  return settings.exposureDimensionSettingsConfirmed
    ? getPostStratificationOrder(settings, exposureQuery).map((d) =>
        getExperimentDimensionKey(d.id),
      )
    : derivePostStratificationDimensions(exposureQuery);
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

function orderByExposureQueryColumns(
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

export function getListedDimensionsWithValues(
  exposureQuery: ExposureQuery,
  list: string[],
): ExperimentDimensionWithSpecifiedSlices[] {
  return [...new Set(list)].flatMap(
    (key): ExperimentDimensionWithSpecifiedSlices[] => {
      const metadata = exposureQuery.dimensionMetadata?.find(
        (m) => getExperimentDimensionKey(m.dimension) === key,
      );
      return metadata?.specifiedSlices?.length
        ? [
            {
              type: "experiment",
              id: metadata.dimension,
              specifiedSlices: metadata.specifiedSlices,
            },
          ]
        : [];
    },
  );
}

// Only post-stratified dimensions count against the cell budget. The list is
// kept in order, so the ones at the end are the first to go.
export function getOverBudgetColumns(
  exposureQuery: ExposureQuery,
): Set<string> {
  const listed = getListedDimensions(exposureQuery);
  const fits = new Set(
    trimPrecomputedDimensionsToMaxCells(
      listed,
      DIMENSION_SETTINGS_BUDGET_VARIATIONS,
    ).map((d) => d.id),
  );
  return new Set(listed.map((d) => d.id).filter((id) => !fits.has(id)));
}

export function getPrecomputedExposureDimensionKeys(
  settings: Pick<DataSourceSettings, "exposureDimensionSettings">,
): string[] {
  return (settings.exposureDimensionSettings ?? [])
    .filter((s) => s.precompute)
    .map((s) => s.dimension);
}

// Being listed pre-computes a dimension, so one already listed needs no flag
export function needsPrecompute(
  exposureQuery: ExposureQuery,
  dimension: string,
  flagged: Set<string>,
): boolean {
  return (
    !flagged.has(dimension) &&
    !exposureQuery.postStratificationDimensions?.includes(dimension)
  );
}

// Mutates `query`. Returns whether anything changed.
export function setDimensionValues(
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
  const listed = updated.postStratificationDimensions ?? [];
  const added: string[] = [];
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
      if (!listed.includes(dimension)) added.push(dimension);
    });
  return {
    exposureDimensionSettings,
    postStratificationDimensions: [
      ...listed,
      ...orderByExposureQueryColumns(updated, added),
    ],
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
  const flags = new Set(getPrecomputedExposureDimensionKeys(settings));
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

export function applyPostStratificationLists(
  current: DataSourceSettings,
  lists: { id: string; dimensions: string[] }[],
): { settings: DataSourceSettings; turnedOn: string[] } {
  const { settings } = applyDimensionConfigChanges(current, []);
  const flagged = new Set(getPrecomputedExposureDimensionKeys(settings));
  const turnedOn = new Set<string>();
  lists.forEach(({ id, dimensions }) =>
    (settings.queries?.exposure ?? [])
      .filter((q) => q.id === id)
      .forEach((q) => {
        dimensions
          .filter((d) => needsPrecompute(q, d, flagged))
          .forEach((d) => turnedOn.add(d));
        q.postStratificationDimensions = [...dimensions];
      }),
  );
  settings.exposureDimensionSettings = [
    ...(settings.exposureDimensionSettings ?? []).filter(
      (s) => !turnedOn.has(s.dimension),
    ),
    ...[...turnedOn].map((dimension) => ({ dimension, precompute: true })),
  ];
  return { settings, turnedOn: [...turnedOn] };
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
