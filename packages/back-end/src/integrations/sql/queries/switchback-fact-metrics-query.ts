import cloneDeep from "lodash/cloneDeep";
import {
  getSwitchbackMetricEligibility,
  isFactCompoundMetric,
} from "shared/experiments";
import { format } from "shared/sql";
import type { DataSourceInterface } from "shared/types/datasource";
import type {
  Dimension,
  DimensionColumnData,
  ExperimentFactMetricsQueryParams,
} from "shared/types/integrations";
import type { SqlDialect } from "shared/types/sql";
import { applyMetricOverrides } from "back-end/src/util/integration";

import { getSwitchbackStatisticsFactMetricCTE } from "back-end/src/integrations/sql/ctes/switchback-statistics-fact-metric-cte";
import {
  getConsistentClusterJoin,
  getSingleClusterPerUnitCondition,
} from "back-end/src/integrations/sql/clauses/cluster-assignment-filter";
import { getSwitchbackPeriodClauses } from "back-end/src/integrations/sql/clauses/switchback-period";
import { resolveClusterMetricGrain } from "back-end/src/integrations/sql/fact-metrics/cluster-metric-grain";
import { getDimensionCol } from "back-end/src/integrations/sql/columns/dimension-col";
import { getDimensionCTE } from "back-end/src/integrations/sql/ctes/dimension-cte";
import { getUnitDimensionChain } from "back-end/src/integrations/sql/fact-metrics/timed-unit-dimension-value";
import { getExperimentEndDate } from "back-end/src/integrations/sql/dates/experiment-end-date";
import { getSwitchbackUnitsQuery } from "back-end/src/integrations/sql/queries/switchback-units-query";
import { getFactMetricCTE } from "back-end/src/integrations/sql/ctes/fact-metric-cte";
import {
  AggColumn,
  renderAggColumns,
} from "back-end/src/integrations/sql/columns/agg-column";
import { compoundComponentColumn } from "back-end/src/integrations/sql/fact-metrics/compound-columns";
import { getFactMetricPercentileData } from "back-end/src/integrations/sql/columns/fact-metric-percentile-data";
import { getFactTablesForMetrics } from "back-end/src/integrations/sql/fact-metrics/fact-tables-for-metrics";
import { getIdentitiesCTE } from "back-end/src/integrations/sql/ctes/identities-cte";
import { getMetricData } from "back-end/src/integrations/sql/fact-metrics/metric-data";
import { processDimensions } from "back-end/src/integrations/sql/processing/process-dimensions";

export function getSwitchbackFactMetricsQuery(
  dialect: SqlDialect,
  datasource: DataSourceInterface,
  params: ExperimentFactMetricsQueryParams,
): string {
  const { settings, segment } = params;
  const metricsWithIndices = cloneDeep(params.metrics).map((m, i) => ({
    metric: m,
    index: i,
  }));

  metricsWithIndices.forEach((m) => {
    applyMetricOverrides(m.metric, settings);
    const eligibility = getSwitchbackMetricEligibility(m.metric);
    if (!eligibility.allowed) {
      throw new Error(eligibility.reason);
    }
  });
  // Replace any placeholders in the user defined dimension SQL
  const { unitDimensions, comboDimension } = processDimensions(
    dialect,
    params.dimensions,
    settings,
    null,
  );

  const factTableMap = params.factTableMap;

  const factTablesWithIndices = getFactTablesForMetrics(
    metricsWithIndices,
    factTableMap,
  );

  const factTableLabel = `${
    factTablesWithIndices.length === 1
      ? `Fact Table`
      : `Cross-Fact Table Metrics`
  }: ${factTablesWithIndices.map((f) => f.factTable.name).join(" & ")}`;
  const dimensionLabel = unitDimensions.length
    ? `Dimension: ${unitDimensions.map((d) => d.dimension.name).join(", ")}; `
    : "";
  const queryName = `${dimensionLabel}${factTableLabel}`;

  // Cluster-level metrics join on the cluster id, with one unit row per
  // cluster, so they skip the sub-unit rollup entirely. resolveClusterMetricGrain
  // also enforces that a single query is entirely one grain.
  const {
    clusterSubUnit,
    isClusterLevelGroup: isClusterLevelQuery,
    baseIdType: userIdType,
  } = resolveClusterMetricGrain({
    settings: {
      isClusterExperiment: params.unitsSettings.isClusterExperiment,
      clusterSubUnitIdentifier: params.unitsSettings.clusterSubUnitIdentifier,
      clusterLevelMetricIds: settings.clusterLevelMetricIds,
    },
    metrics: metricsWithIndices.map((m) => m.metric),
    exposureIdentifierType: params.unitsSettings.exposureQuery.identifierType,
  });
  if (!userIdType) {
    throw new Error("Unable to determine user id type from exposureQuery");
  }
  const clusterIdColumn =
    clusterSubUnit && !isClusterLevelQuery
      ? params.unitsSettings.exposureQuery.identifierType
      : null;

  const switchbackSettings = settings.switchbackSettings;
  if (!switchbackSettings) {
    throw new Error(
      "Switchback fact metrics query requires switchback settings.",
    );
  }
  const {
    periodIndexExpr: switchbackPeriodIndexExpr,
    activeWindowClause: switchbackActiveWindowClause,
  } = getSwitchbackPeriodClauses(dialect, {
    analysisStartDate: settings.startDate,
    scheduleAnchorDate: switchbackSettings.periodAnchorDate,
    periodHours: switchbackSettings.periodHours,
    burnInHours: switchbackSettings.burnInHours,
    burnOutHours: switchbackSettings.burnOutHours,
  });

  const metricData = metricsWithIndices.map((metric) =>
    getMetricData(
      dialect,
      metric,
      settings,
      null,
      factTablesWithIndices,
      "m",
      `m${metric.index}`,
    ),
  );

  const includeClusterSubCount = isClusterLevelQuery && !!clusterSubUnit;

  // TODO(sql): Separate metric start by fact table
  const maxHoursToConvert = Math.max(
    ...metricData.map((m) => m.maxHoursToConvert),
  );
  const metricStart = metricData.reduce(
    (min, d) => (d.metricStart < min ? d.metricStart : min),
    settings.startDate,
  );
  const metricEnd = metricData.reduce(
    (max, d) => (d.metricEnd && d.metricEnd > max ? d.metricEnd : max),
    settings.endDate,
  );

  // Get any required identity join queries
  const idTypeObjects = [
    [userIdType],
    ...factTablesWithIndices.map((f) => f.factTable.userIdTypes || []),
  ];
  // add idTypes usually handled in units query here in the case where
  // we don't have a separate table for the units query
  // A cluster-level query's units CTE stays keyed on the sub-unit, so it emits
  // its own identity joins against that base.
  if (params.unitsSource === "exposureQuery" && !isClusterLevelQuery) {
    // Cluster-keyed dimensions and segments join through the exposure rows instead.
    const segmentIdType = segment ? segment.userIdType || "user_id" : null;
    idTypeObjects.push(
      ...unitDimensions
        .map((d) => d.dimension.userIdType || "user_id")
        .filter((idType) => idType !== clusterIdColumn)
        .map((idType) => [idType]),
      segmentIdType && segmentIdType !== clusterIdColumn ? [segmentIdType] : [],
    );
  }
  const { baseIdType, idJoinMap, idJoinSQL } = getIdentitiesCTE(
    dialect,
    datasource.settings,
    {
      objects: idTypeObjects,
      from: settings.startDate,
      to: settings.endDate,
      forcedBaseIdType: userIdType,
      experimentId: settings.experimentId,
      tableNamePrefix: isClusterLevelQuery
        ? "__cluster_identities_"
        : undefined,
    },
  );

  // Get date range for experiment and analysis
  const endDate: Date = getExperimentEndDate(settings, maxHoursToConvert);

  const dimensionCols: DimensionColumnData[] = params.dimensions.map((d) =>
    getDimensionCol(dialect, d),
  );

  // A cluster-level query joins a dimension keyed on the cluster once per
  // cluster, after the sub-unit collapse, rather than once per sub-unit
  const clusterDimensions = (
    isClusterLevelQuery && params.unitsSource === "exposureQuery"
      ? unitDimensions
      : []
  ).filter((d) => (d.dimension.userIdType || "user_id") === baseIdType);
  const clusterDimensionAliases = new Set(
    clusterDimensions.map((d) => getDimensionCol(dialect, d).alias),
  );
  const isClusterDimension = (d: Dimension) =>
    clusterDimensionAliases.has(getDimensionCol(dialect, d).alias);
  // A cluster's combo is built after the collapse too, so each constituent
  // collapses to the cluster on its own
  const clusterComboDimension = isClusterLevelQuery ? comboDimension : null;
  const clusterComboCol = clusterComboDimension
    ? getDimensionCol(dialect, clusterComboDimension)
    : null;
  const subUnitDimensionCols = [
    ...dimensionCols.filter(
      (c) =>
        !clusterDimensionAliases.has(c.alias) &&
        c.alias !== clusterComboCol?.alias,
    ),
    ...(clusterComboDimension?.dimensions ?? [])
      .filter((d) => !isClusterDimension(d))
      .map((d) => getDimensionCol(dialect, d)),
  ].filter((c, i, all) => all.findIndex((o) => o.alias === c.alias) === i);
  const clusterDimensionChain = getUnitDimensionChain(dialect, {
    dimensions: clusterDimensions,
    getJoinIdType: () => baseIdType,
    sourceCte: "__clusterUnits",
    cteName: clusterComboCol
      ? `__clusterUnitsDims${clusterDimensions.length}`
      : "__distinctUsers",
    stepPrefix: "__clusterUnitsDims",
    rowIdType: baseIdType,
    // Must list every column of the cluster collapse (__clusterUnits) below
    carriedColumns: [
      baseIdType,
      "period_index",
      ...(includeClusterSubCount ? ["sub_count"] : []),
      ...subUnitDimensionCols.map((c) => c.alias),
      "variation",
      "timestamp",
      "first_exposure_date",
      "first_exposure_timestamp",
    ],
    // the units query stores the cluster key as a string
    stringIds: true,
    castExposure: false,
    switchback: true,
  });

  const distinctUsersWhere: string[] = [];

  if (settings.skipPartialData) {
    distinctUsersWhere.push(
      `first_exposure_timestamp <= ${dialect.toTimestamp(endDate)}`,
    );
  }
  const factMetricsUnitsSource =
    params.unitsSource === "exposureTable"
      ? `${params.unitsTableFullName}`
      : "__experimentUnits";
  const clusterConsistencyKey = clusterSubUnit
    ? (clusterIdColumn ?? baseIdType)
    : null;
  const clusterConsistencyJoin = clusterConsistencyKey
    ? getConsistentClusterJoin({
        sourceTable: factMetricsUnitsSource,
        clusterIdColumn: clusterConsistencyKey,
        tableAlias: "u",
        partitionColumns: ["period_index"],
      })
    : "";
  if (clusterConsistencyKey) {
    distinctUsersWhere.push(
      getSingleClusterPerUnitCondition({
        clusterIdColumn: clusterConsistencyKey,
        tableAlias: "u",
      }),
    );
  }

  // TODO(sql): refactor so this is a property of the source table itself
  const percentileData = metricData.flatMap((m) =>
    getFactMetricPercentileData(m),
  );
  const percentileTableIndices = new Set(
    percentileData.map((p) => p.sourceIndex),
  );

  // Compound metrics have no `_value` column of their own.
  const hasValueColumn = (data: (typeof metricData)[number]) =>
    !isFactCompoundMetric(data.metric);
  const compoundComponentsForSource = (
    data: (typeof metricData)[number],
    sourceIndex: number,
  ): number[] =>
    data.compoundComponentSourceIndices.flatMap((componentSourceIndex, k) =>
      componentSourceIndex === sourceIndex ? [k] : [],
    );

  // Metric columns a source's per-user aggregate emits.
  const getSourceAggMetricColumns = (sourceIndex: number): AggColumn[] => {
    const columns: AggColumn[] = [];

    metricData.forEach((data) => {
      if (data.numeratorSourceIndex === sourceIndex && hasValueColumn(data)) {
        columns.push({
          name: `${data.alias}_value`,
          expr: data.aggregatedValueTransformation({
            column: data.numeratorAggFns.fullAggregationFunction(
              `umj.${data.alias}_value`,
            ),
            initialTimestampColumn: "MIN(umj.timestamp)",
            analysisEndDate: params.settings.endDate,
          }),
        });
      }

      compoundComponentsForSource(data, sourceIndex).forEach((k) => {
        const col = compoundComponentColumn(data.alias, k);
        columns.push({ name: col, expr: `SUM(umj.${col})` });
      });

      if (data.ratioMetric && data.denominatorSourceIndex === sourceIndex) {
        columns.push({
          name: `${data.alias}_denominator`,
          expr: data.aggregatedValueTransformation({
            column: data.denominatorAggFns.fullAggregationFunction(
              `umj.${data.alias}_denominator`,
            ),
            initialTimestampColumn: "MIN(umj.timestamp)",
            analysisEndDate: params.settings.endDate,
          }),
        });
      }
    });

    return columns;
  };

  const sourceColumnsByIndex = new Map(
    factTablesWithIndices.map((f) => [
      f.index,
      getSourceAggMetricColumns(f.index),
    ]),
  );
  const columnsForSource = (sourceIndex: number) =>
    sourceColumnsByIndex.get(sourceIndex) ?? [];

  return format(
    `-- ${queryName}
  WITH
    ${idJoinSQL}
    ${
      params.unitsSource === "exposureQuery"
        ? `${getSwitchbackUnitsQuery(dialect, datasource, {
            ...params,
            dimensions: params.dimensions
              .filter((d) => !isClusterDimension(d))
              .map((d) =>
                d.type === "combo"
                  ? {
                      ...d,
                      dimensions: d.dimensions.filter(
                        (c) => !isClusterDimension(c),
                      ),
                    }
                  : d,
              ),
            includeIdJoins: isClusterLevelQuery,
          })},`
        : params.unitsSource === "otherQuery"
          ? params.unitsSql
          : ""
    }
    ${isClusterLevelQuery ? "__clusterSubUnitRows" : "__distinctUsers"} AS (
      SELECT
        ${baseIdType}
        ${clusterIdColumn ? `, ${clusterIdColumn}` : ""}
        ${includeClusterSubCount ? `, ${clusterSubUnit}` : ""}
        ${subUnitDimensionCols.map((c) => `, ${c.value} AS ${c.alias}`).join("")}
        , variation
        , period_index
        , first_exposure_timestamp AS timestamp
        ${clusterDimensions.length ? ", first_exposure_timestamp" : ""}
        , ${dialect.dateTrunc("first_exposure_timestamp", "day")} AS first_exposure_date
      FROM ${
        params.unitsSource === "exposureTable"
          ? `${params.unitsTableFullName}`
          : "__experimentUnits"
      }${clusterConsistencyKey ? " u" : ""}
      ${clusterConsistencyJoin}
      ${
        distinctUsersWhere.length
          ? `WHERE ${distinctUsersWhere.join(" AND ")}`
          : ""
      }
    )
    ${
      isClusterLevelQuery
        ? `, ${clusterDimensions.length || clusterComboCol ? "__clusterUnits" : "__distinctUsers"} AS (
      SELECT
        ${baseIdType}
        , period_index
        ${subUnitDimensionCols
          .map(
            (c) =>
              `, ${dialect.ifElse(
                `COUNT(DISTINCT ${c.alias}) > 1`,
                "'__multiple__'",
                dialect.castToString(`MAX(${c.alias})`),
              )} AS ${c.alias}`,
          )
          .join("")}
        , ${dialect.ifElse(
          "COUNT(DISTINCT variation) > 1",
          "'__multiple__'",
          "MAX(variation)",
        )} AS variation
        ${
          includeClusterSubCount
            ? `, COUNT(DISTINCT ${clusterSubUnit}) AS sub_count`
            : ""
        }
        , MIN(timestamp) AS timestamp
        , MIN(first_exposure_date) AS first_exposure_date
        ${
          clusterDimensions.length
            ? ", MIN(first_exposure_timestamp) AS first_exposure_timestamp"
            : ""
        }
      FROM __clusterSubUnitRows
      GROUP BY
        ${baseIdType}
        , period_index
    )
    ${clusterDimensions
      .map(
        (d) =>
          `, __dim_unit_${d.dimension.id} AS (${getDimensionCTE(
            d.dimension,
            baseIdType,
            idJoinMap,
            dialect,
          )})`,
      )
      .join("\n")}
    ${clusterDimensionChain.sql}
    ${
      clusterComboCol
        ? `, __distinctUsers AS (
      SELECT
        u.*
        , ${clusterComboCol.value} AS ${clusterComboCol.alias}
      FROM ${clusterDimensionChain.cteName} u
    )`
        : ""
    }`
        : ""
    }
    ${factTablesWithIndices
      .map((f) => {
        const suffix = f.index === 0 ? "" : f.index;
        const userMetricJoinTable = `__userMetricJoin${suffix}`;
        const userMetricAggTable = `__userMetricAgg${suffix}`;

        const perUserAggSelect = `
          -- Add in the aggregate metric value for each user
          SELECT
            umj.variation
            ${dimensionCols
              .map((c) => `, umj.${c.alias} AS ${c.alias}`)
              .join("")}
            , umj.period_index
            ${
              // sub_count is constant per (region, period) cell, so MAX just
              // reads it through the per-cell GROUP BY.
              includeClusterSubCount && f.index === 0
                ? `, MAX(umj.sub_count) AS sub_count`
                : ""
            }
            , umj.${baseIdType}
            ${
              clusterIdColumn && f.index === 0
                ? `, umj.${clusterIdColumn} AS ${clusterIdColumn}`
                : ""
            }
            ${renderAggColumns(columnsForSource(f.index))}
          FROM
            ${userMetricJoinTable} umj
          GROUP BY
            umj.variation
            ${dimensionCols.map((c) => `, umj.${c.alias}`).join("")}
            , umj.period_index
            , umj.${baseIdType}
            ${
              clusterIdColumn && f.index === 0 ? `, umj.${clusterIdColumn}` : ""
            }
        `;

        return `, __factTable${suffix} as (
        ${getFactMetricCTE(dialect, {
          baseIdType,
          idJoinMap,
          factTable: f.factTable,
          metricsWithIndices,
          endDate: metricEnd,
          startDate: metricStart,
          experimentId: settings.experimentId,
          addFiltersToWhere: true,
          phase: settings.phase,
          customFields: settings.customFields,
          // The units query outputs the cluster id as a string (it shares a
          // column with the multiple-cluster sentinel), so cluster-level
          // metrics cast theirs to match.
          castIdToString: isClusterLevelQuery,
        })}
      )
      , __factTable${suffix}Active as (
        SELECT
          *
        FROM __factTable${suffix}
        WHERE ${switchbackActiveWindowClause("timestamp")}
      )
      , ${userMetricJoinTable} as (
        SELECT
          d.variation AS variation
          , d.timestamp AS timestamp
          ${dimensionCols.map((c) => `, d.${c.alias} AS ${c.alias}`).join("")}
          , d.period_index AS period_index
          ${
            includeClusterSubCount && f.index === 0
              ? `, d.sub_count AS sub_count`
              : ""
          }
          , d.${baseIdType} AS ${baseIdType}
          ${
            clusterIdColumn && f.index === 0
              ? `, d.${clusterIdColumn} AS ${clusterIdColumn}`
              : ""
          }
          ${metricData
            .map(
              (data) =>
                `${
                  data.numeratorSourceIndex === f.index && hasValueColumn(data)
                    ? `, m.${data.alias}_value as ${data.alias}_value`
                    : ""
                }
                ${
                  data.ratioMetric && data.denominatorSourceIndex === f.index
                    ? `, m.${data.alias}_denominator as ${data.alias}_denominator`
                    : ""
                }
                ${compoundComponentsForSource(data, f.index)
                  .map((k) => {
                    const col = compoundComponentColumn(data.alias, k);
                    return `, m.${col} as ${col}`;
                  })
                  .join("\n")}
                `,
            )
            .join("\n")}
        FROM
          __distinctUsers d
        LEFT JOIN __factTable${suffix}Active m ON (
          m.${baseIdType} = d.${baseIdType}
          AND ${switchbackPeriodIndexExpr("m.timestamp")} = d.period_index
        )
      )
      , ${userMetricAggTable} as (${perUserAggSelect})
    ${
      percentileTableIndices.has(f.index)
        ? `
      , __capValue${suffix} AS (
          ${dialect.percentileCapSelectClause(
            percentileData.filter((p) => p.sourceIndex === f.index),
            userMetricAggTable,
          )}
      )
      `
        : ""
    }
    `;
      })
      .join("\n")}
    ${getSwitchbackStatisticsFactMetricCTE(dialect, {
      baseIdType,
      metricData,
      dimensionCols,
      factTablesWithIndices,
      percentileTableIndices,
      controlVariationId: settings.variations[0]?.id ?? "0",
      treatmentVariationId: settings.variations[1]?.id ?? "1",
      scoreClusterColumn: clusterIdColumn,
      includeSubCount: includeClusterSubCount,
    })}`,
    dialect.formatDialect,
  );
}
