import { cloneDeep, omit } from "lodash";
import {
  ExperimentDimension,
  ExperimentDimensionWithSpecifiedSlices,
} from "shared/types/integrations";
import {
  DataSourceSettings,
  DimensionSetting,
  ExposureQuery,
} from "shared/types/datasource";
import { DimensionInterface } from "shared/types/dimension";
import { getExposureQueryIdentifierTypes } from "../util/exposure-queries";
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

type DimensionSettingsFields = Pick<
  DataSourceSettings,
  "dimensionSettings" | "dimensionSettingsConfirmed"
>;

type EligibleDimensions = {
  eligibleDimensions: ExperimentDimension[];
  // Use for traffic analysis
  eligibleDimensionsWithSlices: ExperimentDimensionWithSpecifiedSlices[];
  // Use for pre-computing/post-stratification
  eligibleDimensionsWithSlicesUnderMaxCells: ExperimentDimensionWithSpecifiedSlices[];
};

function getPrecomputeFlags(
  dimensionSettings: DimensionSetting[] | undefined,
): Set<string> {
  return new Set(
    (dimensionSettings ?? [])
      .filter((s) => s.precompute)
      .map((s) => s.dimension),
  );
}

// Post-stratification order first, so those dimensions get the budget before
// the other flagged ones.
function orderFlaggedDimensions(
  dimensionsWithSlices: ExperimentDimensionWithSpecifiedSlices[],
  exposureQuery: ExposureQuery,
  dimensionSettings: DimensionSetting[] | undefined,
): ExperimentDimensionWithSpecifiedSlices[] {
  const flags = getPrecomputeFlags(dimensionSettings);
  const flagged = dimensionsWithSlices.filter((d) =>
    flags.has(getExperimentDimensionKey(d.id)),
  );
  const listed = [
    ...new Set(exposureQuery.postStratificationDimensions ?? []),
  ].flatMap((key) =>
    flagged.filter((d) => getExperimentDimensionKey(d.id) === key).slice(0, 1),
  );
  return [...listed, ...flagged.filter((d) => !listed.includes(d))];
}

export function getExposureQueryEligibleDimensions({
  exposureQuery,
  datasourceSettings,
  unitsTableDimensions,
  nVariations,
}: {
  exposureQuery: ExposureQuery;
  datasourceSettings: DimensionSettingsFields | undefined;
  // The dimensions in the Incremental Pipeline's units table, which limit an
  // incremental update. Null for any other run.
  unitsTableDimensions: string[] | null;
  nVariations: number;
}): EligibleDimensions {
  const allDimensions = getExposureQueryDimensions({ exposureQuery });
  const eligibleDimensions = unitsTableDimensions
    ? allDimensions.filter((d) => unitsTableDimensions.includes(d.id))
    : allDimensions;
  const eligibleDimensionsWithSlices = getDimensionsWithSpecifiedSlices({
    dimensions: eligibleDimensions,
    exposureQuery,
  });
  // Unconfirmed settings are derived, and applying them here would not match
  // the trim below for every data source, so they must not be read.
  const eligibleDimensionsWithSlicesUnderMaxCells =
    trimPrecomputedDimensionsToMaxCells(
      datasourceSettings?.dimensionSettingsConfirmed
        ? orderFlaggedDimensions(
            eligibleDimensionsWithSlices,
            exposureQuery,
            datasourceSettings.dimensionSettings,
          )
        : eligibleDimensionsWithSlices,
      nVariations,
    );
  return {
    eligibleDimensions,
    eligibleDimensionsWithSlices,
    eligibleDimensionsWithSlicesUnderMaxCells,
  };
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

export function deriveDimensionSettings(
  exposureQueries: ExposureQuery[],
): DimensionSetting[] {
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
export function applyDerivedDimensionSettings(
  settings: DataSourceSettings,
): void {
  if (settings.dimensionSettingsConfirmed) return;
  const exposureQueries = settings.queries?.exposure ?? [];
  settings.dimensionSettings = deriveDimensionSettings(exposureQueries);
  exposureQueries.forEach((q) => {
    q.postStratificationDimensions = derivePostStratificationDimensions(q);
  });
}

// Unconfirmed settings are derived on every read, so storing them would only
// leave copies that nothing reads.
export function omitUnconfirmedDimensionSettings(
  settings: DataSourceSettings,
): DataSourceSettings {
  if (settings.dimensionSettingsConfirmed) return settings;
  const rest = omit(settings, "dimensionSettings");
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
export function syncDimensionSettingsWithSavedValues({
  settings,
  previous,
  updated,
}: {
  settings: DimensionSettingsFields;
  previous: ExposureQuery;
  updated: ExposureQuery;
}): {
  dimensionSettings: DimensionSetting[];
  postStratificationDimensions: string[];
} {
  const dimensionSettings = [...(settings.dimensionSettings ?? [])];
  const postStratificationDimensions = [
    ...(updated.postStratificationDimensions ?? []),
  ];
  const hadValues = getColumnsWithValues(previous);
  [...getColumnsWithValues(updated)]
    .filter((column) => !hadValues.has(column))
    .forEach((column) => {
      const dimension = getExperimentDimensionKey(column);
      const index = dimensionSettings.findIndex(
        (s) => s.dimension === dimension,
      );
      if (index === -1) {
        dimensionSettings.push({ dimension, precompute: true });
      } else {
        dimensionSettings[index] = { dimension, precompute: true };
      }
      if (!postStratificationDimensions.includes(dimension)) {
        postStratificationDimensions.push(dimension);
      }
    });
  return { dimensionSettings, postStratificationDimensions };
}

export type DimensionConfigRow = {
  // Dimension key for assignment query columns, dimension id for SQL dimensions
  dimension: string;
  name: string;
  source: "exposureQuery" | "sql";
  // Assignment queries that have the column; empty for SQL dimensions
  exposureQueryIds: string[];
  identifierTypes: string[];
  precompute: boolean;
  // Assignment queries whose post-stratification list includes the dimension
  postStratificationExposureQueryIds: string[];
  // Assignment queries where the flagged column has values but doesn't fit
  // the cell budget
  overBudgetExposureQueryIds: string[];
  // Assignment queries that pre-compute the column outside post-stratification,
  // so it runs as its own exploratory query there
  exploratoryExposureQueryIds: string[];
};

// Expects settings as returned by the API, where unconfirmed settings are
// already derived.
export function getDimensionConfigRows({
  settings,
  dimensions,
}: {
  settings: DataSourceSettings;
  dimensions: Pick<
    DimensionInterface,
    "id" | "name" | "userIdType" | "precompute"
  >[];
}): DimensionConfigRow[] {
  const exposureQueries = settings.queries?.exposure ?? [];
  const flags = getPrecomputeFlags(settings.dimensionSettings);
  const columns = [
    ...new Set(exposureQueries.flatMap((q) => q.dimensions ?? [])),
  ];

  const columnRows = columns.map((column): DimensionConfigRow => {
    const dimension = getExperimentDimensionKey(column);
    const queries = exposureQueries.filter((q) =>
      (q.dimensions ?? []).includes(column),
    );
    const precompute = flags.has(dimension);
    const overBudgetExposureQueryIds = precompute
      ? queries
          .filter((q) => {
            if (!getColumnsWithValues(q).has(column)) return false;
            const { eligibleDimensionsWithSlicesUnderMaxCells: underBudget } =
              getExposureQueryEligibleDimensions({
                exposureQuery: q,
                datasourceSettings: {
                  ...settings,
                  dimensionSettingsConfirmed: true,
                },
                unitsTableDimensions: null,
                nVariations: DIMENSION_SETTINGS_BUDGET_VARIATIONS,
              });
            return !underBudget.some((d) => d.id === column);
          })
          .map((q) => q.id)
      : [];
    const exploratoryExposureQueryIds = precompute
      ? queries
          .filter(
            (q) =>
              getColumnsWithValues(q).has(column) &&
              !q.postStratificationDimensions?.includes(dimension),
          )
          .map((q) => q.id)
      : [];
    return {
      dimension,
      name: column,
      source: "exposureQuery",
      exposureQueryIds: queries.map((q) => q.id),
      identifierTypes: [
        ...new Set(queries.flatMap(getExposureQueryIdentifierTypes)),
      ],
      precompute,
      postStratificationExposureQueryIds: queries
        .filter((q) => q.postStratificationDimensions?.includes(dimension))
        .map((q) => q.id),
      overBudgetExposureQueryIds,
      exploratoryExposureQueryIds,
    };
  });

  const sqlRows = dimensions.map(
    (d): DimensionConfigRow => ({
      dimension: d.id,
      name: d.name,
      source: "sql",
      exposureQueryIds: [],
      identifierTypes: [d.userIdType],
      precompute: !!d.precompute,
      postStratificationExposureQueryIds: [],
      overBudgetExposureQueryIds: [],
      exploratoryExposureQueryIds: [],
    }),
  );

  return [...columnRows, ...sqlRows];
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
// match the current settings are dropped.
export function applyDimensionConfigChanges(
  current: DataSourceSettings,
  dimensionSettings: DimensionSetting[],
): { settings: DataSourceSettings; changes: DimensionConfigChange[] } {
  const settings = cloneDeep(current);
  const exposureQueries = settings.queries?.exposure ?? [];
  const keys = new Set(
    exposureQueries.flatMap((q) =>
      (q.dimensions ?? []).map(getExperimentDimensionKey),
    ),
  );
  const flags = getPrecomputeFlags(settings.dimensionSettings);
  const stored = [...(settings.dimensionSettings ?? [])];
  const changes: DimensionConfigChange[] = [];

  new Map(dimensionSettings.map((s) => [s.dimension, s.precompute])).forEach(
    (precompute, dimension) => {
      if (!keys.has(dimension)) {
        throw new Error(`Unknown dimension: ${dimension}`);
      }
      if (flags.has(dimension) === precompute) return;

      const index = stored.findIndex((s) => s.dimension === dimension);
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
          // Until #7917 splits pre-computed dimensions out of the group-by,
          // every one there is post-stratified, so the list follows suit.
          // Revisit once post-stratification can be chosen on its own.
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

  settings.dimensionSettings = stored;
  settings.dimensionSettingsConfirmed = true;
  return { settings, changes };
}

// Capped at MAX_PRECOMPUTED_UNIT_DIMENSIONS per identifier type, like the
// experiment-level list.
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
