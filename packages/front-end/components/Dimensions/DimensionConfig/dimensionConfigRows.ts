import { DataSourceSettings } from "shared/types/datasource";
import { DimensionInterface } from "shared/types/dimension";
import {
  DIMENSION_SETTINGS_BUDGET_VARIATIONS,
  getColumnsWithValues,
  getExperimentDimensionKey,
  getExposureQueryEligibleDimensions,
  getPrecomputeFlags,
} from "shared/experiments";
import { getExposureQueryIdentifierTypes } from "shared/util";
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
    }),
  );

  return [...columnRows, ...sqlRows];
}
