import {
  getFactTableIdColumnExpression,
  getFactTableTimestampColumn,
  getRowFilterSQL,
  getRowFilterViolations,
} from "shared/experiments";
import {
  getExposureQueryExperimentIdColumn,
  getExposureQueryIdentifierColumn,
  getExposureQueryIdentifierTypes,
  getExposureQueryTimestampColumn,
} from "shared/util";
import type { ExposureQuery } from "shared/types/datasource";
import type { FactTableInterface, RowFilter } from "shared/types/fact-table";
import type { PopulationDataQuerySettings } from "shared/types/query";
import { SegmentInterface } from "shared/types/segment";
import type { SqlDialect } from "shared/types/sql";
import {
  compileSqlTemplate,
  compileSqlTemplateEscapingValues,
} from "back-end/src/util/sql";
import { FactTableMap } from "back-end/src/models/FactTableModel";

import { getSegmentCTE } from "back-end/src/integrations/sql/ctes/segment-cte";

export function getPowerPopulationSourceCTE(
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
  switch (settings.sourceType) {
    case "segment": {
      if (segment) {
        const factTable = segment.factTableId
          ? factTableMap.get(segment.factTableId)
          : undefined;
        return `
          __source AS (${getSegmentCTE(
            dialect,
            segment,
            settings.userIdType,
            {}, // no id join map needed as id type is segment id type
            factTableMap,
            {
              startDate: settings.startDate,
              endDate: settings.endDate ?? undefined,
              templateVariables: { eventName: factTable?.eventName },
            },
          )})`;
      } else {
        throw new Error("Segment not found");
      }
    }
    case "factTable": {
      const factTable = factTableMap.get(settings.sourceId);
      if (factTable) {
        const compile = (sql: string) =>
          compileSqlTemplate(
            sql,
            {
              startDate: settings.startDate,
              endDate: settings.endDate ?? undefined,
              templateVariables: { eventName: factTable.eventName },
            },
            dialect,
          );
        const idColumn = getFactTableIdColumnExpression(
          factTable,
          settings.userIdType,
          dialect,
        );
        const filters = getPopulationRowFilterSQL(
          dialect,
          factTable,
          settings.rowFilters ?? [],
          { allowSql: settings.rowFiltersMayUseSql === true, compile },
        );
        return `
          __source AS (
            SELECT
              ${idColumn} AS ${settings.userIdType}
              , ${getFactTableTimestampColumn(factTable)} AS timestamp
            FROM (
              ${compile(factTable.sql)}
            ) ft${
              filters.length
                ? `
            WHERE ${filters.join("\n              AND ")}`
                : ""
            }
          )`;
      } else {
        throw new Error("Fact Table not found");
      }
    }
    case "exposureQuery": {
      if (!exposureQuery) {
        throw new Error(
          `Unknown experiment assignment query: ${settings.sourceId}`,
        );
      }
      if (
        !getExposureQueryIdentifierTypes(exposureQuery).includes(
          settings.userIdType,
        )
      ) {
        throw new Error(
          `Experiment assignment query "${exposureQuery.id}" does not declare identifier type "${settings.userIdType}"`,
        );
      }
      // Qualified, so a column named like a function (`user`) stays a column
      const idColumn = `e.${getExposureQueryIdentifierColumn(
        exposureQuery,
        settings.userIdType,
      )}`;
      const timestampColumn = `e.${getExposureQueryTimestampColumn(exposureQuery)}`;
      const experimentIdColumn = `e.${getExposureQueryExperimentIdColumn(exposureQuery)}`;
      return `
          __source AS (
            SELECT
              ${idColumn} AS ${settings.userIdType}
              , ${timestampColumn} AS timestamp
            FROM (
              ${compileSqlTemplateEscapingValues(
                exposureQuery.query,
                {
                  startDate: settings.startDate,
                  endDate: settings.endDate ?? undefined,
                  experimentId: settings.trackingKey,
                },
                dialect,
              )}
            ) e${
              settings.trackingKey
                ? `
            WHERE ${experimentIdColumn} = '${dialect.escapeStringLiteral(settings.trackingKey)}'`
                : ""
            }
          )`;
    }
  }
}

const SQL_FILTER_OPERATORS = new Set<RowFilter["operator"]>([
  "sql_expr",
  "saved_filter",
]);

// An invalid filter fails the run: dropping it would measure a larger population.
function getPopulationRowFilterSQL(
  dialect: SqlDialect,
  factTable: FactTableInterface,
  rowFilters: RowFilter[],
  options: { allowSql: boolean; compile: (sql: string) => string },
): string[] {
  const violations = getRowFilterViolations(factTable, rowFilters, options);
  if (violations.length) {
    throw new Error(
      `This population's filters can no longer be applied. ${violations.join(". ")}. Update the filters, then run the analysis again.`,
    );
  }
  return rowFilters.map((rowFilter, i) => {
    const sql = getRowFilterSQL({
      rowFilter,
      factTable,
      escapeStringLiteral: dialect.escapeStringLiteral,
      stringMatch: dialect.stringMatch,
      jsonExtract: dialect.jsonExtract,
      evalBoolean: dialect.evalBoolean,
      castToTimestamp: dialect.castToTimestamp,
      identifierQuote: dialect.identifierQuote,
    });
    if (sql === null) {
      throw new Error(
        `This population's filters can no longer be applied. Filter ${i + 1} is incomplete. Update the filters, then run the analysis again.`,
      );
    }
    // Values a user typed must never reach the template engine; only SQL an admin wrote may use template variables.
    return SQL_FILTER_OPERATORS.has(rowFilter.operator)
      ? options.compile(sql)
      : sql;
  });
}
