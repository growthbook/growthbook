import { getClusterSubUnit } from "shared/experiments";
import { format } from "shared/sql";
import type { DataSourceInterface } from "shared/types/datasource";
import type { ExperimentAggregateUnitsQueryParams } from "shared/types/integrations";
import type { SqlDialect } from "shared/types/sql";
import { MAX_ROWS_UNIT_AGGREGATE_QUERY } from "back-end/src/services/experimentQueries/constants";

import {
  getConsistentClusterJoin,
  getSingleClusterPerUnitCondition,
} from "back-end/src/integrations/sql/clauses/cluster-assignment-filter";
import { getDimensionInStatement } from "back-end/src/integrations/sql/fact-metrics/dimension-in-statement";
import { getSwitchbackUnitsQuery } from "back-end/src/integrations/sql/queries/switchback-units-query";
import { getIdentitiesCTE } from "back-end/src/integrations/sql/ctes/identities-cte";
import { getUnitCountCTE } from "back-end/src/integrations/sql/ctes/unit-count-cte";

export function getSwitchbackAggregateUnitsQuery(
  dialect: SqlDialect,
  datasource: DataSourceInterface,
  params: ExperimentAggregateUnitsQueryParams,
): string {
  const { segment, settings, useUnitsTable, unitsSettings } = params;

  const experimentDimensions = params.dimensions;

  const exposureQuery = unitsSettings.exposureQuery;

  const isClusterExperiment = !!unitsSettings.isClusterExperiment;
  const clusterGrain = !!params.clusterGrain && isClusterExperiment;

  const clusterConsistencyPartitionColumns = ["period_index"];

  // Units are counted per assignment-query identifier (the cluster column in a
  // cluster experiment), but the inlined units query is keyed on the sub-unit,
  // so its identity joins are built from that base, as the units query does.
  const baseIdType = exposureQuery.identifierType;
  const unitsBaseIdType =
    getClusterSubUnit(unitsSettings) ?? exposureQuery.identifierType;
  const segmentIdType = segment ? segment.userIdType || "user_id" : null;
  const { idJoinSQL } = getIdentitiesCTE(dialect, datasource.settings, {
    objects: [
      [unitsBaseIdType],
      !useUnitsTable && segmentIdType && segmentIdType !== baseIdType
        ? [segmentIdType]
        : [],
    ],
    from: settings.startDate,
    to: settings.endDate,
    forcedBaseIdType: unitsBaseIdType,
    experimentId: settings.experimentId,
  });

  const unitsSourceName = useUnitsTable
    ? `${params.unitsTableFullName}`
    : "__experimentUnits";

  const clusterConsistencyJoin = isClusterExperiment
    ? getConsistentClusterJoin({
        sourceTable: unitsSourceName,
        clusterIdColumn: baseIdType,
        tableAlias: "u",
        partitionColumns: clusterConsistencyPartitionColumns,
      })
    : "";
  const clusterConsistencyWhere = isClusterExperiment
    ? `WHERE ${getSingleClusterPerUnitCondition({
        clusterIdColumn: baseIdType,
        tableAlias: "u",
      })}`
    : "";

  return format(
    `-- Traffic Query for Health Tab
    WITH
      ${idJoinSQL}
      ${
        !useUnitsTable
          ? `${getSwitchbackUnitsQuery(dialect, datasource, {
              ...params,
              includeIdJoins: false,
            })},`
          : ""
      }
      ${
        clusterGrain
          ? `__clusterCollapsedUnits AS (
        -- One row per (cluster, variation). Counting a cluster again each period would clear the few-clusters warning as the run gets longer.
        SELECT
          ${baseIdType}
          , variation AS variation
          , MIN(first_exposure_timestamp) AS first_exposure_timestamp
          ${experimentDimensions
            .map((d) => `, MAX(dim_exp_${d.id}) AS dim_exp_${d.id}`)
            .join("\n")}
        FROM ${unitsSourceName} u
        ${clusterConsistencyJoin}
        ${clusterConsistencyWhere}
        GROUP BY ${baseIdType}, variation
      ),`
          : ""
      }
      __distinctUnits AS (
        SELECT
          ${baseIdType}
          , variation
          , ${dialect.formatDate(
            dialect.dateTrunc("first_exposure_timestamp", "day"),
          )} AS dim_exposure_date
          ${experimentDimensions
            .map(
              (d) =>
                `, ${getDimensionInStatement(
                  dialect,
                  `dim_exp_${d.id}`,
                  d.specifiedSlices,
                )} AS dim_exp_${d.id}`,
            )
            .join("\n")}
        FROM ${
          clusterGrain
            ? "__clusterCollapsedUnits"
            : isClusterExperiment
              ? `${unitsSourceName} u`
              : unitsSourceName
        }
        ${clusterGrain ? "" : clusterConsistencyJoin}
        ${clusterGrain ? "" : clusterConsistencyWhere}
      )
      , __unitsByDimension AS (
        -- One row per variation per dimension slice
        ${[
          "dim_exposure_date",
          ...experimentDimensions.map((d) => `dim_exp_${d.id}`),
        ]
          .map((d) => getUnitCountCTE(dialect, d))
          .join("\nUNION ALL\n")}
      )

      ${dialect.selectStarLimit(
        "__unitsByDimension",
        MAX_ROWS_UNIT_AGGREGATE_QUERY,
      )}
    `,
    dialect.formatDialect,
  );
}
