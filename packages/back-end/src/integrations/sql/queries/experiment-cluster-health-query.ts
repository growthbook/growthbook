import { format } from "shared/sql";
import type { DataSourceInterface } from "shared/types/datasource";
import type { ExperimentAggregateUnitsQueryParams } from "shared/types/integrations";
import type { SqlDialect } from "shared/types/sql";
import { MAX_ROWS_CLUSTER_UNITS_QUERY } from "back-end/src/services/experimentQueries/constants";

import {
  MULTIPLE_CLUSTER_SENTINEL,
  MULTIPLE_VARIATION_SENTINEL,
} from "back-end/src/integrations/sql/clauses/cluster-assignment-filter";
import { getExperimentUnitsQuery } from "back-end/src/integrations/sql/queries/experiment-units-query";

// Discriminator values for the rows returned by the consolidated cluster-health
// query. `metric_a`/`metric_b` carry different meanings depending on `kind`.
export const CLUSTER_HEALTH_KIND_RELIABILITY = "reliability";
export const CLUSTER_HEALTH_KIND_ASSIGNMENT = "assignment";
export const CLUSTER_HEALTH_KIND_MAPPING = "mapping";
export const CLUSTER_HEALTH_KIND_EXPOSURES = "exposures";

/**
 * Consolidated health query for cluster experiments. A single scan of the units
 * set (aggregated once into `__clusterAgg`) powers all three cluster health
 * checks, each emitted as its own `kind` of row:
 *  - reliability: per-cluster sub-unit counts for the top-N largest clusters
 *    (cluster_id/variation populated; metric_a = units, metric_b = pct)
 *  - assignment: cluster-assignment consistency summary
 *    (metric_a = total clusters, metric_b = clusters with mixed assignment)
 *  - mapping: sub-unit-to-cluster mapping summary
 *    (metric_a = total sub-units, metric_b = sub-units mapping to >1 cluster)
 *  - exposures: sub-unit multiple-exposures summary, counted pre-filter at the
 *    sub-unit grain so it is not washed out by the cluster-consistency filter
 *    (metric_a = total distinct sub-units, metric_b = sub-units that saw >1
 *    variation)
 */
export function getExperimentClusterHealthQuery(
  dialect: SqlDialect,
  datasource: DataSourceInterface,
  params: ExperimentAggregateUnitsQueryParams,
): string {
  const { useUnitsTable, unitsSettings } = params;

  const exposureQuery = unitsSettings.exposureQuery;
  const clusterIdColumn = exposureQuery.identifierType;
  const subUnitColumn =
    unitsSettings.clusterSubUnitIdentifier ?? exposureQuery.identifierType;

  const unitsSourceName = useUnitsTable
    ? `${params.unitsTableFullName}`
    : "__experimentUnits";

  const unusedSummaryColumn = "''";

  const useSwitchbackPeriods = !!unitsSettings.switchbackSettings;
  const realClusterVariation = useSwitchbackPeriods
    ? dialect.ifElse(
        "min_variation = max_variation",
        "min_variation",
        `'${MULTIPLE_VARIATION_SENTINEL}'`,
      )
    : "min_variation";
  const realClusterWhere = useSwitchbackPeriods
    ? `cluster_id <> '${MULTIPLE_CLUSTER_SENTINEL}'
          AND (
            min_variation <> max_variation
            OR max_variation <> '${MULTIPLE_VARIATION_SENTINEL}'
          )`
    : `cluster_id <> '${MULTIPLE_CLUSTER_SENTINEL}'
          AND min_variation = max_variation
          AND max_variation <> '${MULTIPLE_VARIATION_SENTINEL}'`;

  const switchbackAssignmentCte = useSwitchbackPeriods
    ? `,
      __clusterPeriodAssignment AS (
        -- Per (cluster, period): is the cluster internally consistent in that
        -- period? (sub-units should all share one real variation.)
        SELECT
          ${clusterIdColumn} AS cluster_id
          , CASE
              WHEN MIN(variation) <> MAX(variation)
                OR MAX(variation) = '${MULTIPLE_VARIATION_SENTINEL}'
              THEN 1 ELSE 0
            END AS mixed_in_period
        FROM ${unitsSourceName}
        WHERE ${clusterIdColumn} <> '${MULTIPLE_CLUSTER_SENTINEL}'
        GROUP BY
          ${clusterIdColumn}
          , period_index
      ),
      __clusterAssignment AS (
        -- Roll up to one row per cluster: mixed if any period was mixed.
        SELECT
          cluster_id
          , MAX(mixed_in_period) AS is_mixed
        FROM __clusterPeriodAssignment
        GROUP BY
          cluster_id
      )`
    : "";

  const assignmentSelect = useSwitchbackPeriods
    ? `SELECT
      '${CLUSTER_HEALTH_KIND_ASSIGNMENT}' AS kind
      , ${unusedSummaryColumn} AS cluster_id
      , ${unusedSummaryColumn} AS variation
      , ${dialect.castToFloat("COUNT(*)")} AS metric_a
      , ${dialect.castToFloat("SUM(is_mixed)")} AS metric_b
    FROM __clusterAssignment`
    : `SELECT
      '${CLUSTER_HEALTH_KIND_ASSIGNMENT}' AS kind
      , ${unusedSummaryColumn} AS cluster_id
      , ${unusedSummaryColumn} AS variation
      , ${dialect.castToFloat("COUNT(*)")} AS metric_a
      , ${dialect.castToFloat(
        `SUM(CASE WHEN min_variation <> max_variation OR max_variation = '${MULTIPLE_VARIATION_SENTINEL}' THEN 1 ELSE 0 END)`,
      )} AS metric_b
    FROM __clusterAgg
    WHERE cluster_id <> '${MULTIPLE_CLUSTER_SENTINEL}'`;

  return format(
    `-- Cluster Health Query for Health Tab
    WITH
      ${
        !useUnitsTable
          ? `${getExperimentUnitsQuery(dialect, datasource, {
              ...params,
              includeIdJoins: true,
            })},`
          : ""
      }
      __clusterAgg AS (
        -- One row per cluster: its min/max sub-unit assignment (a cluster is
        -- consistent when they are equal), its sub-unit count, and the number of
        -- its sub-units that saw more than one variation (already bucketed to
        -- '${MULTIPLE_VARIATION_SENTINEL}' in the units set).
        SELECT
          ${clusterIdColumn} AS cluster_id
          , MIN(variation) AS min_variation
          , MAX(variation) AS max_variation
          , COUNT(DISTINCT ${subUnitColumn}) AS units
          , COUNT(DISTINCT CASE WHEN variation = '${MULTIPLE_VARIATION_SENTINEL}' THEN ${subUnitColumn} END) AS multi_exposed_units
        FROM ${unitsSourceName}
        GROUP BY
          ${clusterIdColumn}
      ),
      __realClusters AS (
        -- Drop the multi-cluster sentinel and a cluster that never had one real
        -- variation. A switchback cluster that changes arm across periods stays.
        SELECT
          cluster_id
          , ${realClusterVariation} AS variation
          , units
          , ${dialect.castToFloat("units")} / SUM(units) OVER () AS pct
        FROM __clusterAgg
        WHERE ${realClusterWhere}
      ),
      __topClusters AS (
        ${dialect.selectStarLimit(
          "__realClusters",
          MAX_ROWS_CLUSTER_UNITS_QUERY,
          "ORDER BY units DESC",
        )}
      )${switchbackAssignmentCte}
    SELECT
      '${CLUSTER_HEALTH_KIND_RELIABILITY}' AS kind
      , cluster_id
      , variation
      , ${dialect.castToFloat("units")} AS metric_a
      , ${dialect.castToFloat("pct")} AS metric_b
    FROM __topClusters
    UNION ALL
    ${assignmentSelect}
    UNION ALL
    SELECT
      '${CLUSTER_HEALTH_KIND_MAPPING}' AS kind
      , ${unusedSummaryColumn} AS cluster_id
      , ${unusedSummaryColumn} AS variation
      , ${dialect.castToFloat("SUM(units)")} AS metric_a
      , ${dialect.castToFloat(
        `SUM(CASE WHEN cluster_id = '${MULTIPLE_CLUSTER_SENTINEL}' THEN units ELSE 0 END)`,
      )} AS metric_b
    FROM __clusterAgg
    UNION ALL
    SELECT
      '${CLUSTER_HEALTH_KIND_EXPOSURES}' AS kind
      , ${unusedSummaryColumn} AS cluster_id
      , ${unusedSummaryColumn} AS variation
      , ${dialect.castToFloat("SUM(units)")} AS metric_a
      , ${dialect.castToFloat("SUM(multi_exposed_units)")} AS metric_b
    FROM __clusterAgg
    `,
    dialect.formatDialect,
  );
}
