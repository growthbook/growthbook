import type { ExperimentUnitsQuerySettings } from "shared/types/integrations";
import type { SqlDialect } from "shared/types/sql";

/** Carried on __experimentUnits so the metric join can bound a per-exposure attribution window. */
export const NEXT_UNIT_START_COLUMN = "next_unit_start";

const EXPOSURE_STARTS_CTE = "__distinctExposureStarts";

export type ExposureUnitGrouping = {
  cte: string;
  join: string;
  extraGroupByColumns: string[];
  nextUnitStartColumn: { alias: string; expr: string } | null;
};

/**
 * - Grouping and attribution data.
 */
export function getExposureUnitGrouping(
  dialect: SqlDialect,
  unitsSettings: Pick<
    ExperimentUnitsQuerySettings,
    "perExposure" | "exposureAttribution"
  >,
  {
    baseIdType,
    sourceCte,
    rowColumns,
  }: {
    baseIdType: string;
    sourceCte: string;
    rowColumns: string[];
  },
): ExposureUnitGrouping {
  if (!unitsSettings.perExposure) {
    return {
      cte: "",
      join: "",
      extraGroupByColumns: [],
      nextUnitStartColumn: null,
    };
  }
  const extraGroupByColumns = ["e.timestamp", ...rowColumns];
  if (unitsSettings.exposureAttribution === "allPreceding") {
    return {
      cte: "",
      join: "",
      extraGroupByColumns,
      nextUnitStartColumn: null,
    };
  }
  return {
    // Exposures that share a timestamp read the same next start, so they
    // share one attribution window.
    cte: `, ${EXPOSURE_STARTS_CTE} AS (
      SELECT
        ${baseIdType}
        , timestamp
        , ${dialect.leadNullable(
          "timestamp",
          [baseIdType],
          ["timestamp"],
        )} AS ${NEXT_UNIT_START_COLUMN}
      FROM (
        SELECT DISTINCT ${baseIdType}, timestamp FROM ${sourceCte}
      ) distinct_starts
    )`,
    join: `JOIN ${EXPOSURE_STARTS_CTE} es ON (
          es.${baseIdType} = e.${baseIdType}
          AND es.timestamp = e.timestamp
        )`,
    extraGroupByColumns,
    nextUnitStartColumn: {
      alias: NEXT_UNIT_START_COLUMN,
      expr: `MIN(es.${NEXT_UNIT_START_COLUMN})`,
    },
  };
}
