import { DimensionInterface } from "shared/types/dimension";
import { ExperimentDimensionWithSpecifiedSlices } from "shared/types/integrations";
import { DataSourceSettings, ExposureQuery } from "shared/types/datasource";
import {
  countDimensionLevels,
  DIMENSION_SETTINGS_BUDGET_VARIATIONS,
  getColumnsWithValues,
  getExperimentDimensionKey,
  trimPrecomputedDimensionsToMaxCells,
} from "shared/experiments";
import { getExposureQueryIdentifierTypes } from "shared/util";

export type DimensionConfigRow = {
  // Dimension key for Exposure Dimensions, dimension id for SQL Dimensions
  dimension: string;
  name: string;
  type: "exposure" | "sql";
  // Assignment queries that have the column; empty for SQL Dimensions
  exposureQueryIds: string[];
  identifierTypes: string[];
  precompute: boolean;
  // Assignment queries that experiments post-stratify by the column: listed,
  // with values and within the cell budget
  postStratifiedExposureQueryIds: string[];
  // Assignment queries whose post-stratification list includes the flagged
  // column but can't fit it in the cell budget
  overBudgetExposureQueryIds: string[];
};

function getListedDimensionsWithValues(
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
function getOverBudgetColumns(exposureQuery: ExposureQuery): Set<string> {
  const listed = getListedDimensionsWithValues(
    exposureQuery,
    exposureQuery.postStratificationDimensions ?? [],
  );
  const fits = new Set(
    trimPrecomputedDimensionsToMaxCells(
      listed,
      DIMENSION_SETTINGS_BUDGET_VARIATIONS,
    ).map((d) => d.id),
  );
  return new Set(listed.map((d) => d.id).filter((id) => !fits.has(id)));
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

export type PostStratificationBudgetRow = {
  dimension: string;
  column: string;
  values: number;
  cumulativeCells: number;
  fits: boolean;
};

export function getPostStratificationBudget(
  exposureQuery: ExposureQuery,
  list: string[],
  nVariations: number,
): { rows: PostStratificationBudgetRow[]; cells: number } {
  const listed = getListedDimensionsWithValues(exposureQuery, list);
  const fits = new Set(
    trimPrecomputedDimensionsToMaxCells(listed, nVariations).map((d) => d.id),
  );
  const rows = listed.map((d, i) => ({
    dimension: getExperimentDimensionKey(d.id),
    column: d.id,
    values: d.specifiedSlices.length,
    cumulativeCells: countDimensionLevels(listed.slice(0, i + 1), nVariations),
    fits: fits.has(d.id),
  }));
  return { rows, cells: rows.at(-1)?.cumulativeCells ?? nVariations };
}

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
  const flags = new Set(
    (settings.exposureDimensionSettings ?? [])
      .filter((s) => s.precompute)
      .map((s) => s.dimension),
  );
  const overBudget = new Map(
    exposureQueries.map((q) => [q.id, getOverBudgetColumns(q)]),
  );
  const columns = [
    ...new Set(exposureQueries.flatMap((q) => q.dimensions ?? [])),
  ];

  const columnRows = columns.map((column): DimensionConfigRow => {
    const dimension = getExperimentDimensionKey(column);
    const queries = exposureQueries.filter((q) =>
      (q.dimensions ?? []).includes(column),
    );
    const precompute = flags.has(dimension);
    const listed = queries.filter((q) =>
      q.postStratificationDimensions?.includes(dimension),
    );
    const overBudgetExposureQueryIds = precompute
      ? queries
          .filter((q) => overBudget.get(q.id)?.has(column))
          .map((q) => q.id)
      : [];
    return {
      dimension,
      name: column,
      type: "exposure",
      exposureQueryIds: queries.map((q) => q.id),
      identifierTypes: [
        ...new Set(queries.flatMap(getExposureQueryIdentifierTypes)),
      ],
      precompute,
      postStratifiedExposureQueryIds: listed
        .filter(
          (q) =>
            getColumnsWithValues(q).has(column) &&
            !overBudget.get(q.id)?.has(column),
        )
        .map((q) => q.id),
      overBudgetExposureQueryIds,
    };
  });

  const sqlRows = dimensions.map(
    (d): DimensionConfigRow => ({
      dimension: d.id,
      name: d.name,
      type: "sql",
      exposureQueryIds: [],
      identifierTypes: [d.userIdType],
      precompute: !!d.precompute,
      postStratifiedExposureQueryIds: [],
      overBudgetExposureQueryIds: [],
    }),
  );

  return [...columnRows, ...sqlRows];
}

// On incremental refresh, a query pre-computes a dimension it doesn't
// post-stratify by running a warehouse query of its own.
export function getSeparateExposureQueryIds(
  row: DimensionConfigRow,
  settings: DataSourceSettings,
): string[] {
  if (row.type !== "exposure" || !row.precompute) return [];
  return getPrecomputeCoverage({
    row,
    settings,
    hasIncrementalRefresh: true,
  }).precomputed.filter(
    (id) => !row.postStratifiedExposureQueryIds.includes(id),
  );
}

export function addsSeparateQueries(
  before: DataSourceSettings,
  after: DataSourceSettings,
): boolean {
  const current = new Map(
    getDimensionConfigRows({ settings: before, dimensions: [] }).map((row) => [
      row.dimension,
      getSeparateExposureQueryIds(row, before),
    ]),
  );
  return getDimensionConfigRows({ settings: after, dimensions: [] }).some(
    (row) =>
      getSeparateExposureQueryIds(row, after).some(
        (id) => !current.get(row.dimension)?.includes(id),
      ),
  );
}

export type PrecomputeCoverage = {
  precomputed: string[];
  withoutValues: string[];
  overBudget: string[];
  notPostStratified: string[];
};

// Which assignment queries pre-compute a flagged column, as experiment updates
// plan it. Only confirmed settings on incremental refresh queue columns
// outside the post-stratification list; otherwise a query pre-computes the
// column only by post-stratifying it within the cell budget.
export function getPrecomputeCoverage({
  row,
  settings,
  hasIncrementalRefresh,
}: {
  row: DimensionConfigRow;
  settings: DataSourceSettings;
  hasIncrementalRefresh: boolean;
}): PrecomputeCoverage {
  const coverage: PrecomputeCoverage = {
    precomputed: [],
    withoutValues: [],
    overBudget: [],
    notPostStratified: [],
  };
  const confirmed = !!settings.exposureDimensionSettingsConfirmed;
  (settings.queries?.exposure ?? [])
    .filter((q) => row.exposureQueryIds.includes(q.id))
    .forEach((q) => {
      if (confirmed && hasIncrementalRefresh) {
        coverage.precomputed.push(q.id);
      } else if (!getColumnsWithValues(q).has(row.name)) {
        coverage.withoutValues.push(q.id);
      } else if (row.overBudgetExposureQueryIds.includes(q.id)) {
        coverage.overBudget.push(q.id);
      } else if (!q.postStratificationDimensions?.includes(row.dimension)) {
        // Derived lists leave out only the columns that don't fit
        (confirmed ? coverage.notPostStratified : coverage.overBudget).push(
          q.id,
        );
      } else {
        coverage.precomputed.push(q.id);
      }
    });
  return coverage;
}
