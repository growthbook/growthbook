import {
  getColumnRefWhereClause,
  getFactTableIdColumnExpression,
  getFactTableTemplateVariables,
  getFactTableTimestampColumn,
  isFactCompoundMetric,
  isFactFunnelMetric,
  isRatioMetric,
  parseSliceMetricId,
} from "shared/experiments";
import { buildMinimalOrCondition } from "shared/sql";
import type { PhaseSQLVar, SqlDialect } from "shared/types/sql";
import type {
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import {
  compileSqlTemplate,
  escapeTemplateSyntax,
  toTemplateCommentText,
} from "back-end/src/util/sql";

import { getFactMetricColumn } from "back-end/src/integrations/sql/columns/fact-metric-column";
import { funnelStepTimestampColumn } from "back-end/src/integrations/sql/fact-metrics/funnel-columns";
import { compoundComponentColumn } from "back-end/src/integrations/sql/fact-metrics/compound-columns";
import { toTimestampWithMs } from "back-end/src/integrations/sql/primitives/to-timestamp-with-ms";
import { afterWatermark } from "back-end/src/integrations/sql/primitives/watermark";
import { getKllEventCountSourceColumn } from "back-end/src/services/factMetrics";

/** Fact Table CTE for multiple fact metrics that share the same fact table */
export function getFactMetricCTE(
  dialect: SqlDialect,
  {
    metricsWithIndices,
    factTable,
    baseIdType,
    castIdToString,
    idJoinMap,
    startDate,
    startDateRaw,
    endDate,
    experimentId,
    addFiltersToWhere,
    exclusiveStartDateFilter,
    exclusiveEndDateFilter,
    phase,
    customFields,
  }: {
    metricsWithIndices: { metric: FactMetricInterface; index: number }[];
    factTable: FactTableInterface;
    baseIdType: string;
    idJoinMap: Record<string, string>;
    startDate: Date;
    // Exact watermark literal body for exclusiveStartDateFilter, if known.
    startDateRaw?: string | null;
    endDate: Date | null;
    experimentId?: string;
    addFiltersToWhere?: boolean;
    phase?: PhaseSQLVar;
    customFields?: Record<string, unknown>;
    exclusiveStartDateFilter?: boolean;
    exclusiveEndDateFilter?: boolean;
    castIdToString?: boolean;
  },
): string {
  const escapeSliceValue = (value: string) =>
    escapeTemplateSyntax(dialect.escapeStringLiteral(value));
  // Determine if a join is required to match up id types
  let join = "";
  let userIdCol = "";
  const userIdTypes = factTable.userIdTypes;
  if (userIdTypes.includes(baseIdType)) {
    userIdCol = getFactTableIdColumnExpression(factTable, baseIdType, dialect);
  } else if (userIdTypes.length > 0) {
    for (let i = 0; i < userIdTypes.length; i++) {
      const userIdType: string = userIdTypes[i];
      if (userIdType in idJoinMap) {
        const metricUserIdCol = getFactTableIdColumnExpression(
          factTable,
          userIdType,
          dialect,
          "m",
        );
        join = `JOIN ${idJoinMap[userIdType]} i ON (i.${userIdType} = ${metricUserIdCol})`;
        userIdCol = `i.${baseIdType}`;
        break;
      }
    }
  }

  const timestampColumn = `m.${getFactTableTimestampColumn(factTable)}`;

  // BQ datetime cast for SELECT statements (do not use for where)
  const timestampDateTimeColumn = dialect.castUserDateCol(timestampColumn);

  const sql = factTable.sql;
  const where: string[] = [];

  // Add a rough date filter to improve query performance
  if (startDate) {
    // If exclusive, startDate is a persisted watermark and the filter has to
    // be precise about which rows were already loaded
    where.push(
      exclusiveStartDateFilter
        ? afterWatermark(dialect, timestampColumn, startDate, startDateRaw)
        : `${timestampColumn} >= ${dialect.toTimestamp(startDate)}`,
    );
  }
  if (endDate) {
    // If exclusive, we need to be more precise with the timestamp
    const operator = exclusiveEndDateFilter ? "<" : "<=";
    const timestampFn = exclusiveEndDateFilter
      ? toTimestampWithMs
      : dialect.toTimestamp.bind(dialect);
    where.push(`${timestampColumn} ${operator} ${timestampFn(endDate)}`);
  }

  const metricCols: string[] = [];
  const allMetricFilters: string[][] = [];

  metricsWithIndices.forEach((metricWithIndex) => {
    const m = metricWithIndex.metric;
    const index = metricWithIndex.index;
    const metricName = toTemplateCommentText(m.name);

    if (isFactFunnelMetric(m)) {
      // A funnel has no value column. Each step instead projects the row's
      // timestamp when the row matches that step's filters, so the resolution
      // CTEs downstream can collect per-step timestamps per user.
      const sliceInfo = parseSliceMetricId(m.id, {
        [factTable.id]: factTable,
      });
      m.funnelSettings.steps.forEach((step, stepIndex) => {
        if (step.factTableId !== factTable.id) return;

        const filters = getColumnRefWhereClause({
          factTable,
          columnRef: {
            factTableId: step.factTableId,
            column: "",
            rowFilters: step.rowFilters,
          },
          escapeStringLiteral: dialect.escapeStringLiteral,
          escapeSliceValue,
          stringMatch: dialect.stringMatch,
          jsonExtract: dialect.jsonExtract,
          evalBoolean: dialect.evalBoolean,
          castToTimestamp: dialect.castToTimestamp,
          sliceInfo,
          identifierQuote: dialect.identifierQuote,
        });

        const column = filters.length
          ? `CASE WHEN (${filters.join("\n AND ")}) THEN ${timestampDateTimeColumn} ELSE NULL END`
          : timestampDateTimeColumn;

        metricCols.push(`-- ${metricName} (step ${stepIndex + 1}: ${step.name})
        ${column} AS ${funnelStepTimestampColumn(`m${index}`, stepIndex)}`);

        allMetricFilters.push(filters);
      });
      return;
    }

    if (isFactCompoundMetric(m)) {
      // One 0/1 column per component this table hosts, summed per unit later.
      const sliceInfo = parseSliceMetricId(m.id, {
        [factTable.id]: factTable,
      });
      m.compoundSettings.components.forEach((component, componentIndex) => {
        if (component.factTableId !== factTable.id) return;

        const filters = getColumnRefWhereClause({
          factTable,
          columnRef: {
            factTableId: component.factTableId,
            column: "",
            rowFilters: component.rowFilters,
          },
          escapeStringLiteral: dialect.escapeStringLiteral,
          escapeSliceValue,
          stringMatch: dialect.stringMatch,
          jsonExtract: dialect.jsonExtract,
          evalBoolean: dialect.evalBoolean,
          castToTimestamp: dialect.castToTimestamp,
          sliceInfo,
          identifierQuote: dialect.identifierQuote,
        });

        const column = filters.length
          ? `CASE WHEN (${filters.join("\n AND ")}) THEN 1 ELSE 0 END`
          : "1";

        metricCols.push(`-- ${metricName} (component ${componentIndex + 1})
        ${column} AS ${compoundComponentColumn(`m${index}`, componentIndex)}`);

        allMetricFilters.push(filters);
      });
      return;
    }

    if (m.numerator?.factTableId === factTable.id) {
      const value = getFactMetricColumn(
        dialect,
        m,
        m.numerator,
        factTable,
        "m",
      ).value;

      const sliceInfo = parseSliceMetricId(m.id, {
        [factTable.id]: factTable,
      });
      const filters = getColumnRefWhereClause({
        factTable,
        columnRef: m.numerator,
        escapeStringLiteral: dialect.escapeStringLiteral,
        escapeSliceValue,
        stringMatch: dialect.stringMatch,
        jsonExtract: dialect.jsonExtract,
        evalBoolean: dialect.evalBoolean,
        castToTimestamp: dialect.castToTimestamp,
        sliceInfo,
        identifierQuote: dialect.identifierQuote,
      });

      const column =
        filters.length > 0
          ? `CASE WHEN (${filters.join("\n AND ")}) THEN ${value} ELSE NULL END`
          : value;

      metricCols.push(`-- ${metricName}
        ${column} as m${index}_value`);

      // For 'kll merge' metrics, also project the paired event-count
      // column. KLL sketches do not retain an accessible item count, so
      // the user must materialize this alongside the sketch. Source-column
      // resolution: the metric author may override the default convention
      // (`<sketch>_n_events`) via quantileSettings.quantileEventCountColumn;
      // the create-time validator guarantees the resolved column exists
      // and has a numeric datatype on the same fact table.
      if (m.numerator.aggregation === "kll merge") {
        const nEventsSourceCol = getKllEventCountSourceColumn({
          column: m.numerator,
          quantileEventCountColumn:
            m.quantileSettings?.quantileEventCountColumn,
        });
        const nEventsCol =
          filters.length > 0
            ? `CASE WHEN (${filters.join("\n AND ")}) THEN m.${nEventsSourceCol} ELSE NULL END`
            : `m.${nEventsSourceCol}`;
        metricCols.push(`-- ${metricName} (paired n_events for kll merge)
        ${nEventsCol} as m${index}_n_events`);
      }

      allMetricFilters.push(filters);
    }

    if (isRatioMetric(m) && m.denominator) {
      if (m.denominator.factTableId !== factTable.id) {
        return;
      }

      const value = getFactMetricColumn(
        dialect,
        m,
        m.denominator,
        factTable,
        "m",
      ).value;

      const sliceInfo = parseSliceMetricId(m.id, {
        [factTable.id]: factTable,
      });
      const filters = getColumnRefWhereClause({
        factTable,
        columnRef: m.denominator,
        escapeStringLiteral: dialect.escapeStringLiteral,
        escapeSliceValue,
        stringMatch: dialect.stringMatch,
        jsonExtract: dialect.jsonExtract,
        evalBoolean: dialect.evalBoolean,
        castToTimestamp: dialect.castToTimestamp,
        sliceInfo,
        identifierQuote: dialect.identifierQuote,
      });
      const column =
        filters.length > 0
          ? `CASE WHEN (${filters.join(" AND ")}) THEN ${value} ELSE NULL END`
          : value;
      metricCols.push(`-- ${metricName} (denominator)
        ${column} as m${index}_denominator`);

      allMetricFilters.push(filters);
    }
  });

  if (addFiltersToWhere) {
    const filters = buildMinimalOrCondition(allMetricFilters);
    if (filters) {
      where.push(filters);
    }
  }

  return compileSqlTemplate(
    `-- Fact Table (${factTable.name})
      SELECT
        ${castIdToString ? dialect.castToString(userIdCol) : userIdCol} as ${baseIdType},
        ${timestampDateTimeColumn} as timestamp,
        ${metricCols.join(",\n")}
      FROM(
          ${sql}
        ) m
        ${join}
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    `,
    {
      startDate,
      endDate: endDate || undefined,
      experimentId,
      templateVariables: getFactTableTemplateVariables(factTable),
      phase,
      customFields,
    },
    dialect,
  );
}
