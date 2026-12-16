import { getClusterSubUnit, isTimedDimension } from "shared/experiments";
import {
  getExposureQueryExperimentIdColumn,
  getExposureQueryIdentifierColumn,
  getExposureQueryTimestampColumn,
  getExposureQueryVariationIdColumn,
} from "shared/util";
import type { DataSourceInterface } from "shared/types/datasource";
import type { ExperimentUnitsQueryParams } from "shared/types/integrations";
import type { SqlDialect } from "shared/types/sql";
import { compileSqlTemplate } from "back-end/src/util/sql";

import { MULTIPLE_CLUSTER_SENTINEL } from "back-end/src/integrations/sql/clauses/cluster-assignment-filter";
import { getSwitchbackPeriodClauses } from "back-end/src/integrations/sql/clauses/switchback-period";
import { getDimensionCTE } from "back-end/src/integrations/sql/ctes/dimension-cte";
import { getDimensionInStatement } from "back-end/src/integrations/sql/fact-metrics/dimension-in-statement";
import {
  broadcastDimensionToGlobalFirstExposure,
  getDimensionValuePerUnit,
} from "back-end/src/integrations/sql/fact-metrics/dimension-value-per-unit";
import { getUnitDimensionChain } from "back-end/src/integrations/sql/fact-metrics/timed-unit-dimension-value";
import { getExperimentEndDate } from "back-end/src/integrations/sql/dates/experiment-end-date";
import { getIdentitiesCTE } from "back-end/src/integrations/sql/ctes/identities-cte";
import { processDimensions } from "back-end/src/integrations/sql/processing/process-dimensions";
import { getSegmentCTE } from "back-end/src/integrations/sql/ctes/segment-cte";

export function getSwitchbackUnitsQuery(
  dialect: SqlDialect,
  datasource: DataSourceInterface,
  params: ExperimentUnitsQueryParams,
): string {
  const { unitsSettings, segment, factTableMap } = params;

  const { experimentDimensions, unitDimensions } = processDimensions(
    dialect,
    params.dimensions,
    unitsSettings,
    null,
  );

  // Static dims join onto exposures inside the units GROUP BY as always; timed
  // dims need first_exposure_timestamp first, so they join in a wrapper CTE.
  const staticUnitDimensions = unitDimensions.filter(
    (d) => !isTimedDimension(d.dimension),
  );
  const timedUnitDimensions = unitDimensions.filter((d) =>
    isTimedDimension(d.dimension),
  );

  const exposureQuery = unitsSettings.exposureQuery;

  const clusterSubUnit = getClusterSubUnit(unitsSettings);
  const clusterIdColumn = clusterSubUnit ? exposureQuery.identifierType : null;
  const effectiveBaseIdType = clusterSubUnit ?? exposureQuery.identifierType;

  // Dimensions and segments keyed on the cluster column (e.g. region_id) join
  // through the exposure rows directly, so they need no identity join table.
  const isClusterKeyed = (idType: string) => idType === clusterIdColumn;
  const getUnitDimensionIdType = (d: (typeof unitDimensions)[number]) =>
    d.dimension.userIdType || "user_id";
  const segmentIdType = segment ? segment.userIdType || "user_id" : null;

  const { baseIdType, idJoinMap, idJoinSQL } = getIdentitiesCTE(
    dialect,
    datasource.settings,
    {
      objects: [
        [effectiveBaseIdType],
        ...unitDimensions
          .map(getUnitDimensionIdType)
          .filter((idType) => !isClusterKeyed(idType))
          .map((idType) => [idType]),
        segmentIdType && !isClusterKeyed(segmentIdType) ? [segmentIdType] : [],
      ],
      from: unitsSettings.startDate,
      to: unitsSettings.endDate,
      forcedBaseIdType: effectiveBaseIdType,
      experimentId: unitsSettings.experimentId,
    },
  );

  const getUnitDimensionJoinIdType = (
    d: (typeof unitDimensions)[number],
  ): string => {
    const idType = getUnitDimensionIdType(d);
    return isClusterKeyed(idType) ? idType : baseIdType;
  };
  const segmentJoinIdType =
    segmentIdType && isClusterKeyed(segmentIdType) ? segmentIdType : baseIdType;

  const startDate: Date = unitsSettings.startDate;
  const endDate: Date = getExperimentEndDate(unitsSettings, 0);

  // __experimentExposures reads the mapped columns and aliases them to the
  // standard names, so every CTE after it reads e.timestamp
  const rawTimestampColumn = `e.${getExposureQueryTimestampColumn(exposureQuery)}`;
  const timestampColumn = "e.timestamp";

  const switchbackSettings = unitsSettings.switchbackSettings;
  if (!switchbackSettings) {
    throw new Error("Switchback units query requires switchback settings.");
  }
  const switchbackPeriodIndexExpr = getSwitchbackPeriodClauses(dialect, {
    analysisStartDate: startDate,
    scheduleAnchorDate: switchbackSettings.periodAnchorDate,
    periodHours: switchbackSettings.periodHours,
    burnInHours: switchbackSettings.burnInHours,
    burnOutHours: switchbackSettings.burnOutHours,
  }).periodIndexExpr(timestampColumn);

  const variationValuePerUnit = dialect.ifElse(
    "count(distinct e.variation) > 1",
    "'__multiple__'",
    "max(e.variation)",
  );

  const unitsCteName = "__experimentUnits";
  const coreCteName =
    timedUnitDimensions.length > 0 ? "__experimentUnitsCore" : unitsCteName;

  // Exposure-query dimensions are resolved inside the (unit, period) GROUP BY,
  // so each value is the user's first exposure within a period.
  const switchbackDimBroadcast = experimentDimensions.length > 0;
  const preBroadcastCoreCteName = switchbackDimBroadcast
    ? `${coreCteName}Predim`
    : coreCteName;

  const wholePhaseClusterColumn = clusterIdColumn;

  // Single source of truth for the per-unit columns: the core SELECT and the
  // timed-dimension wrapper both derive from it
  const coreColumns: { alias: string; expr: string }[] = [
    { alias: baseIdType, expr: `e.${baseIdType}` },
    { alias: "variation", expr: variationValuePerUnit },
    {
      alias: "first_exposure_timestamp",
      expr: `MIN(${timestampColumn})`,
    },
    { alias: "period_index", expr: switchbackPeriodIndexExpr },
    ...(clusterIdColumn
      ? [
          {
            alias: clusterIdColumn,
            expr: `MAX(uc.${clusterIdColumn})`,
          },
        ]
      : []),
    ...staticUnitDimensions.map((d) => ({
      alias: `dim_unit_${d.dimension.id}`,
      expr: getDimensionValuePerUnit(dialect, d),
    })),
    ...experimentDimensions.map((d) => ({
      alias: `dim_exp_${d.id}`,
      expr: getDimensionValuePerUnit(dialect, d),
    })),
  ];

  // Wrapper CTE that broadcasts each exposure-query dimension to the unit's
  // global first exposure (see switchbackDimBroadcast).
  const switchbackDimBroadcastCte = switchbackDimBroadcast
    ? `
    , ${coreCteName} AS (
      -- Switchback: broadcast exposure-query dimensions to the unit's global
      -- first-exposure value so each unit is single-valued across its periods.
      SELECT
        ${coreColumns
          .map((c) =>
            c.alias.startsWith("dim_exp_")
              ? `${broadcastDimensionToGlobalFirstExposure(
                  c.alias,
                  baseIdType,
                  "first_exposure_timestamp",
                )} AS ${c.alias}`
              : c.alias,
          )
          .join("\n        , ")}
      FROM ${preBroadcastCoreCteName}
    )`
    : "";
  const timedUnitsCte = getUnitDimensionChain(dialect, {
    dimensions: timedUnitDimensions,
    getJoinIdType: getUnitDimensionJoinIdType,
    sourceCte: coreCteName,
    cteName: unitsCteName,
    stepPrefix: "__experimentUnitsTimed",
    rowIdType: baseIdType,
    carriedColumns: coreColumns.map((c) => c.alias),
    stringIds: false,
    castExposure: false,
    switchback: true,
  }).sql;

  const segmentJoinSql = segment
    ? `JOIN __segment s ON (s.${segmentJoinIdType} = e.${segmentJoinIdType})`
    : "";
  const staticUnitDimensionJoinSql = staticUnitDimensions
    .map((d) => {
      const joinIdType = getUnitDimensionJoinIdType(d);
      return `
            LEFT JOIN __dim_unit_${d.dimension.id} __dim_unit_${d.dimension.id} ON (
              __dim_unit_${d.dimension.id}.${joinIdType} = e.${joinIdType}
            )
          `;
    })
    .join("\n");
  const segmentWhereSql = segment ? `WHERE s.date <= e.timestamp` : "";
  const switchbackUnitClusterJoinSql = wholePhaseClusterColumn
    ? `\n        JOIN __switchbackUnitCluster uc ON (uc.${baseIdType} = e.${baseIdType})`
    : "";
  // Same exposure rows as the period aggregate, collapsed to one cluster per
  // user. The period query then copies that cluster onto every period row.
  const switchbackUnitClusterCte = wholePhaseClusterColumn
    ? `
    , __switchbackUnitCluster AS (
      SELECT
        e.${baseIdType} AS ${baseIdType}
        , ${dialect.ifElse(
          `count(distinct e.${wholePhaseClusterColumn}) > 1`,
          `'${MULTIPLE_CLUSTER_SENTINEL}'`,
          dialect.castToString(`max(e.${wholePhaseClusterColumn})`),
        )} AS ${wholePhaseClusterColumn}
      FROM
        __experimentExposures e
        ${segmentJoinSql}
        ${staticUnitDimensionJoinSql}
      ${segmentWhereSql}
      GROUP BY
        e.${baseIdType}
    )`
    : "";

  return `
    ${params.includeIdJoins ? idJoinSQL : ""}
    __rawExperiment AS (
      ${compileSqlTemplate(
        exposureQuery.query,
        {
          startDate: unitsSettings.startDate,
          endDate: unitsSettings.endDate,
          experimentId: unitsSettings.experimentId,
          phase: unitsSettings.phase,
          customFields: unitsSettings.customFields,
        },
        dialect,
      )}
    ),
    __experimentExposures AS (
      -- Viewed Experiment
      SELECT
        e.${getExposureQueryIdentifierColumn(exposureQuery, baseIdType)} as ${baseIdType}
        , ${dialect.castToString(
          `e.${getExposureQueryVariationIdColumn(exposureQuery)}`,
        )} as variation
        , ${dialect.castUserDateCol(rawTimestampColumn)} as timestamp
        ${
          clusterIdColumn
            ? `, e.${getExposureQueryIdentifierColumn(
                exposureQuery,
                clusterIdColumn,
              )} as ${clusterIdColumn}`
            : ""
        }
        ${experimentDimensions
          .map((d) => {
            if (d.specifiedSlices?.length) {
              return `, ${getDimensionInStatement(
                dialect,
                d.id,
                d.specifiedSlices,
              )} AS dim_${d.id}`;
            }
            return `, e.${d.id} AS dim_${d.id}`;
          })
          .join("\n")}
      FROM
          __rawExperiment e
      WHERE
          e.${getExposureQueryExperimentIdColumn(
            exposureQuery,
          )} = '${unitsSettings.experimentId}'
          AND ${rawTimestampColumn} >= ${dialect.toTimestamp(startDate)}
          ${
            endDate
              ? `AND ${rawTimestampColumn} <= ${dialect.toTimestamp(endDate)}`
              : ""
          }
          ${
            unitsSettings.queryFilter
              ? `AND (\n${unitsSettings.queryFilter}\n)`
              : ""
          }
    )
    ${
      segment
        ? `, __segment as (${getSegmentCTE(
            dialect,
            segment,
            segmentJoinIdType,
            idJoinMap,
            factTableMap,
            {
              startDate: unitsSettings.startDate,
              endDate: unitsSettings.endDate,
              experimentId: unitsSettings.experimentId,
              phase: unitsSettings.phase,
              customFields: unitsSettings.customFields,
            },
          )})`
        : ""
    }
    ${unitDimensions
      .map(
        (d) =>
          `, __dim_unit_${d.dimension.id} as (${getDimensionCTE(
            d.dimension,
            getUnitDimensionJoinIdType(d),
            idJoinMap,
            dialect,
          )})`,
      )
      .join("\n")}${switchbackUnitClusterCte}
    , ${preBroadcastCoreCteName} AS (
      -- One row per user
      SELECT
        ${coreColumns.map((c) => `${c.expr} AS ${c.alias}`).join("\n        , ")}
      FROM
        __experimentExposures e
        ${segmentJoinSql}
        ${staticUnitDimensionJoinSql}${switchbackUnitClusterJoinSql}
      ${segmentWhereSql}
      GROUP BY
        e.${baseIdType}
        , ${switchbackPeriodIndexExpr}
    )${switchbackDimBroadcastCte}${timedUnitsCte}`;
}
