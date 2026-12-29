import { SegmentInterface } from "shared/types/segment";
import type { PopulationDataQuerySettings } from "shared/types/query";
import type { SqlDialect } from "shared/types/sql";
import type { ExposureQuery } from "shared/types/datasource";
import { FactTableMap } from "back-end/src/models/FactTableModel";

import { getPowerPopulationSourceCTE } from "back-end/src/integrations/sql/ctes/power-population-source-cte";

export function getPowerPopulationCTEs(
  dialect: SqlDialect,
  {
    settings,
    factTableMap,
    segment,
    exposureQuery,
  }: {
    settings: PopulationDataQuerySettings;
    factTableMap: FactTableMap;
    segment: SegmentInterface | null;
    exposureQuery?: ExposureQuery | null;
  },
): string {
  // Every source other than a segment outputs a column named `timestamp`.
  const timestampColumn =
    settings.sourceType === "segment" ? "date" : "timestamp";
  // BQ datetime cast for SELECT statements (do not use for where)
  const timestampDateTimeColumn = dialect.castUserDateCol(timestampColumn);

  const firstQuery = getPowerPopulationSourceCTE(dialect, {
    settings,
    factTableMap,
    segment,
    exposureQuery,
  });

  return `
      ${firstQuery}
      , __experimentUnits AS (
        SELECT
          ${settings.userIdType}
          , MIN(${timestampDateTimeColumn}) AS first_exposure_timestamp
          , ${dialect.castToString("''")} as variation
        FROM
          __source
        WHERE
            ${timestampColumn} >= ${dialect.toTimestamp(settings.startDate)}
            AND ${timestampColumn} <= ${dialect.toTimestamp(settings.endDate)}
        GROUP BY ${settings.userIdType}
      ),`;
}
