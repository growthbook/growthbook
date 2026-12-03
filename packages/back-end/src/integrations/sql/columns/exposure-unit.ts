import type { ExperimentUnitsQuerySettings } from "shared/types/integrations";
import type { SqlDialect } from "shared/types/sql";

/** Carried on __experimentUnits so the metric join can bound a per-exposure attribution window. */
export const NEXT_UNIT_START_COLUMN = "next_unit_start";

export const EXPOSURE_ROW_COLUMN = "exposure_row";

export type ExposureUnitGrouping = {
  extraGroupByColumns: string[];
  nextUnitStartColumn: { alias: string; expr: string } | null;
};

/**
 * Single swap point for the unit abstraction.
 *
 * - First exposure (default, `perExposure` falsy): one unit per user; the
 *   caller groups by the base identifier alone and `unit_start` is
 *   `MIN(timestamp)` (the user's first exposure). No `next_unit_start`.
 * - Each exposure (`perExposure`): one unit per assignment ROW, keyed on a
 *   query-generated per-row key (`EXPOSURE_ROW_COLUMN`) rather than the
 *   timestamp, so two assignments that share a timestamp stay separate units
 *   instead of merging. `unit_start` is the row's own timestamp. `next_unit_start` is
 *   the next *distinct* exposure start for the same user, so same-timestamp
 *   rows share the window `[T, next_distinct_start)` and attribute the same
 *   metric events (NULL for the last start).
 *
 * A future explicit-session mode would return a session-id column in
 * `extraGroupByColumns` instead of the per-row key, keeping `unitStartExpr` as
 * `MIN(timestamp)`; nothing downstream changes.
 */
export function getExposureUnitGrouping(
  unitsSettings: Pick<ExperimentUnitsQuerySettings, "perExposure">,
  {
    nextDistinctStartColumn,
  }: {
    nextDistinctStartColumn: string;
  },
): ExposureUnitGrouping {
  if (!unitsSettings.perExposure) {
    return { extraGroupByColumns: [], nextUnitStartColumn: null };
  }
  return {
    // One unit per raw assignment row, keyed on the query-generated row key.
    extraGroupByColumns: [`e.${EXPOSURE_ROW_COLUMN}`],
    nextUnitStartColumn: {
      alias: NEXT_UNIT_START_COLUMN,
      expr: `MIN(e.${nextDistinctStartColumn})`,
    },
  };
}

export function getExposureRowKeyColumn(
  baseIdType: string,
  timestampColumn: string,
  tieBreakColumns: string[],
): { alias: string; expr: string } {
  const orderBy = [timestampColumn, ...tieBreakColumns].join(", ");
  return {
    alias: EXPOSURE_ROW_COLUMN,
    expr: `ROW_NUMBER() OVER (PARTITION BY ${baseIdType} ORDER BY ${orderBy})`,
  };
}

/**
 * Set so rows sharing a timestamp all read the same value
 * (and get the same `[T, next_distinct_start)` attribution window).
 *
 * @param startsCte  Helper CTE name with columns `${baseIdType}`, `timestamp`,
 *                   and `${NEXT_UNIT_START_COLUMN}`.
 */
export function getDistinctExposureStartsCte(
  dialect: SqlDialect,
  startsCte: string,
  sourceCte: string,
  baseIdType: string,
): string {
  return `${startsCte} AS (
    SELECT
      ${baseIdType}
      , timestamp
      -- Must be NULL on each user's last exposure so it reads as "no upper
      -- bound". 
      , ${dialect.leadNullable(
        "timestamp",
        [baseIdType],
        ["timestamp"],
      )} AS ${NEXT_UNIT_START_COLUMN}
    FROM (
      SELECT DISTINCT ${baseIdType}, timestamp FROM ${sourceCte}
    ) distinct_starts
  )`;
}
