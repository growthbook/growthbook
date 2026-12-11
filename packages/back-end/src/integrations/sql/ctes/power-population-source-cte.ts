import {
  getFactTableIdColumnExpression,
  getFactTableTimestampColumn,
  getRowFilterSQL,
  getRowFilterViolations,
  MATCH_NO_ROWS_SQL,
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
import { compileSqlTemplate } from "back-end/src/util/sql";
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
        const sql = factTable.sql;
        const idColumn = getFactTableIdColumnExpression(
          factTable,
          settings.userIdType,
          dialect,
        );
        const filters = getPopulationRowFilterSQL(
          dialect,
          factTable,
          settings.rowFilters ?? [],
          // A saved Population's filters were written by someone allowed to
          // write SQL; a request's were not.
          { allowSql: !!settings.populationId },
        );
        return compileSqlTemplate(
          `
          __source AS (
            SELECT
              ${idColumn} AS ${settings.userIdType}
              , ${getFactTableTimestampColumn(factTable)} AS timestamp
            FROM (
              ${sql}
            ) ft${
              filters.length
                ? `
            WHERE ${filters.join("\n              AND ")}`
                : ""
            }
          )`,
          {
            startDate: settings.startDate,
            endDate: settings.endDate ?? undefined,
            templateVariables: { eventName: factTable.eventName },
          },
          dialect,
        );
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
              ${compileSqlTemplate(
                exposureQuery.query,
                {
                  startDate: settings.startDate,
                  endDate: settings.endDate ?? undefined,
                  // Without it the template's {{experimentId}} becomes a
                  // match-all, and a query that filters on it returns nothing.
                  // Escaped because the template interpolates it verbatim,
                  // normally inside a string literal; the key was also
                  // resolved to a real experiment before the run was stored.
                  experimentId: settings.trackingKey
                    ? dialect.escapeStringLiteral(settings.trackingKey)
                    : undefined,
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

/**
 * A filter that cannot be compiled, or that names something not on the fact
 * table, must narrow the population to nothing rather than be dropped:
 * dropping it would silently measure a larger population than the one asked
 * for. A saved Population's filters can go stale this way after a column is
 * deleted; a request's filters are checked before they get here.
 */
function getPopulationRowFilterSQL(
  dialect: SqlDialect,
  factTable: FactTableInterface,
  rowFilters: RowFilter[],
  options: { allowSql: boolean },
): string[] {
  if (!rowFilters.length) return [];
  if (getRowFilterViolations(factTable, rowFilters, options).length) {
    return [MATCH_NO_ROWS_SQL];
  }
  const compiled = rowFilters.map((rowFilter) =>
    getRowFilterSQL({
      rowFilter,
      factTable,
      escapeStringLiteral: dialect.escapeStringLiteral,
      stringMatch: dialect.stringMatch,
      jsonExtract: dialect.jsonExtract,
      evalBoolean: dialect.evalBoolean,
      castToTimestamp: dialect.castToTimestamp,
      identifierQuote: dialect.identifierQuote,
    }),
  );
  return compiled.every((sql): sql is string => sql !== null)
    ? compiled
    : [MATCH_NO_ROWS_SQL];
}
