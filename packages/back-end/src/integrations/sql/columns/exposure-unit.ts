import type { ExperimentUnitsQuerySettings } from "shared/types/integrations";

/** Carried on __experimentUnits so the metric join can bound a per-exposure attribution window. */
export const NEXT_UNIT_START_COLUMN = "next_unit_start";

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
 * - Each exposure (`perExposure`): one unit per (user, exposure timestamp);
 *   the caller additionally groups by the exposure timestamp, so `unit_start`
 *   is the exposure's own timestamp. `next_unit_start` is the following
 *   exposure's start for the same user (NULL for the last one).
 *
 * A future explicit-session mode would return a session-id column in
 * `extraGroupByColumns` instead of the timestamp, keeping `unitStartExpr` as
 * `MIN(timestamp)`; nothing downstream changes.
 */
export function getExposureUnitGrouping(
  unitsSettings: Pick<ExperimentUnitsQuerySettings, "perExposure">,
  {
    baseIdType,
    timestampColumn,
    unitStartExpr,
  }: {
    baseIdType: string;
    timestampColumn: string;
    unitStartExpr: string;
  },
): ExposureUnitGrouping {
  if (!unitsSettings.perExposure) {
    return { extraGroupByColumns: [], nextUnitStartColumn: null };
  }
  return {
    extraGroupByColumns: [timestampColumn],
    nextUnitStartColumn: {
      alias: NEXT_UNIT_START_COLUMN,
      expr: `LEAD(${unitStartExpr}) OVER (PARTITION BY e.${baseIdType} ORDER BY ${unitStartExpr})`,
    },
  };
}
