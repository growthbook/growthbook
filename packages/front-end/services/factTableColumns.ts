import {
  ColumnInterface,
  FactTableInterface,
  TopValuesSnapshot,
} from "shared/types/fact-table";
import { ProductAnalyticsExploration } from "shared/validators";
import { searchTexts, tokenizeQuery } from "@/services/search";

// The one read of a column's top values for both page views: counts from a
// refresh this session, unless the stored ones are newer (a later column
// refresh or SQL edit), then stored counts, then the plain list saved before
// counts existed
// Warehouses that can only rank values return them without counts
function hasAnyCount(values: { count?: number }[]): boolean {
  return values.some((v) => v.count !== undefined);
}

export function getColumnTopValues(
  column: Pick<
    ColumnInterface,
    "topValues" | "topValueCounts" | "topValuesDate"
  >,
  fresh?: { values: TopValuesSnapshot["values"]; refreshedAt: Date },
): {
  values: TopValuesSnapshot["values"];
  hasCounts: boolean;
  // A refresh this session returned no counts, so the Data Source can only
  // rank values. Stored lists can't tell: older columns also lack counts.
  countsUnavailable: boolean;
  refreshedAt: Date | null;
} {
  // Dates arrive from JSON as strings, so normalize before comparing
  const storedAt = column.topValuesDate ? new Date(column.topValuesDate) : null;
  if (fresh && (!storedAt || storedAt <= fresh.refreshedAt)) {
    return {
      values: fresh.values,
      hasCounts: hasAnyCount(fresh.values),
      countsUnavailable: !hasAnyCount(fresh.values),
      refreshedAt: fresh.refreshedAt,
    };
  }
  const counts = column.topValueCounts?.length
    ? column.topValueCounts
    : undefined;
  return {
    values: counts ?? (column.topValues || []).map((value) => ({ value })),
    hasCounts: !!counts && hasAnyCount(counts),
    countsUnavailable: false,
    refreshedAt: storedAt,
  };
}

// Joins a JSON column to its sub-field in SQL and on the page
const JSON_FIELD_SEPARATOR = ".";

// How a JSON sub-field is named in SQL and on the page, e.g. "properties.path"
export function jsonFieldPath(column: string, field: string): string {
  return `${column}${JSON_FIELD_SEPARATOR}${field}`;
}

// The JSON sub-fields a search names, by the rules that found the column, so a
// column found through one can list it. A word may lead with the end of the
// column's name in any punctuation ("event_props-page", "props.page"); the
// column's own name alone names none of them.
export function getMatchingJsonFields(
  column: Pick<ColumnInterface, "column" | "jsonFields">,
  search: string,
): string[] {
  const fields = Object.keys(column.jsonFields || {});
  if (!fields.length) return [];
  const columnParts = tokenizeQuery(column.column.toLowerCase()).flatMap((t) =>
    t.split("_"),
  );
  const terms = tokenizeQuery(search.toLowerCase())
    .map((term) => {
      const parts = term.split("_");
      // The longest run of leading words that ends the column's name, which
      // the column search matches as a word start
      for (let n = Math.min(parts.length, columnParts.length); n > 0; n--) {
        if (parts.slice(0, n).join("_") === columnParts.slice(-n).join("_")) {
          return parts.slice(n).join("_");
        }
      }
      return term;
    })
    .filter(Boolean);
  if (!terms.length) return [];
  return searchTexts(fields, terms.join(" "));
}

// "1 event", "2 events"; nouns here are regular, so "s" is enough
export function pluralize(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

// The note under a top values table, shared by the Values panel and the
// Events tab so the two can't drift
export function getTopValuesNote({
  count,
  noun,
  lookbackDays,
  hasCounts,
  countsUnavailable,
  canRefresh,
}: {
  count: number;
  // Singular, for example "value" or "event"
  noun: string;
  lookbackDays: number;
  hasCounts: boolean;
  countsUnavailable: boolean;
  canRefresh: boolean;
}): string {
  const base = `Top ${pluralize(count, noun)}${hasCounts ? " by row count" : ""} over the last ${lookbackDays} days.`;
  if (hasCounts)
    return `${base} Counts may be approximate on some Data Sources.`;
  if (countsUnavailable)
    return `${base} This Data Source can only rank ${noun}s, so row counts aren't shown.`;
  return canRefresh ? `${base} Refresh to load row counts.` : base;
}

// Cached counts are stale when the SQL changed after their run read it. The
// run reads the SQL when it starts, so compare to runStarted; dateUpdated
// (when it finished) would hide an edit made mid-run. Dates may arrive as
// JSON strings.
export function isRowCountStale(
  sqlUpdated: FactTableInterface["sqlUpdated"] | string,
  exploration:
    | Pick<ProductAnalyticsExploration, "runStarted" | "dateUpdated">
    | null
    | undefined,
): boolean {
  if (!exploration || !sqlUpdated) return false;
  return (
    new Date(sqlUpdated) >
    new Date(exploration.runStarted ?? exploration.dateUpdated)
  );
}
