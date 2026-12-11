import {
  ColumnInterface,
  ColumnRef,
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import {
  canInlineFilterColumn,
  getFactTableIdColumn,
} from "shared/experiments";
import type { CreateStandardFactMetricProps } from "@/services/metrics";

export const MAX_SUGGESTIONS = 20;
export const ORG_PATTERN_THRESHOLD = 2;
export const MAX_TOP_VALUES_PER_COLUMN = 5;

export type SuggestionReason =
  // A base row that an Org Pattern also matches carries the pattern's count
  | { kind: "base"; count?: number }
  | { kind: "currency" | "numeric" }
  | { kind: "orgPattern"; count: number }
  | { kind: "topValue"; column: string };

export type SuggestionKind = SuggestionReason["kind"];

export type RecommendedMetric = Pick<
  CreateStandardFactMetricProps,
  "description" | "numerator"
> & {
  metricType: "proportion" | "mean";
  name: string;
  reason: SuggestionReason;
  // Stable across re-renders, so selection survives a definitions refresh
  key: string;
};

export type OrgDefinitions = {
  factTables: Pick<FactTableInterface, "id" | "columns">[];
  factMetrics: FactMetricInterface[];
};

type PatternColumn = { name: string; datatype: string };

type OrgPattern = {
  count: number;
  metricType: "proportion" | "mean";
  numerator: PatternColumn | null;
  filter: (PatternColumn & { value: string }) | null;
};

// Counts same-datasource metrics on other Fact Tables by the shape they share:
// type, numerator column and at most one `column = value` filter. Skips
// shapes a suggestion can't carry, such as an aggregate filter.
function getOrgPatterns(
  factTable: FactTableInterface,
  org: OrgDefinitions,
): OrgPattern[] {
  const patterns = new Map<string, OrgPattern>();
  for (const m of org.factMetrics) {
    const numerator = m.numerator;
    if (
      m.archived ||
      (m.metricType !== "proportion" && m.metricType !== "mean") ||
      !numerator ||
      m.denominator ||
      (numerator.aggregation ?? "sum") !== "sum" ||
      numerator.aggregateFilterColumn ||
      m.datasource !== factTable.datasource ||
      numerator.factTableId === factTable.id
    ) {
      continue;
    }
    const source = org.factTables.find((t) => t.id === numerator.factTableId);
    if (!source) continue;
    const sourceColumn = (name?: string) => {
      const c = source.columns.find((c) => c.column === name && !c.deleted);
      return c ? { name: c.column, datatype: c.datatype } : null;
    };

    let patternNumerator: PatternColumn | null = null;
    if (m.metricType === "mean" && numerator.column !== "$$count") {
      patternNumerator = sourceColumn(numerator.column);
      if (!patternNumerator) continue;
    }

    const rowFilters = numerator.rowFilters ?? [];
    let filter: OrgPattern["filter"] = null;
    if (rowFilters.length > 1) continue;
    if (rowFilters.length === 1) {
      const f = rowFilters[0];
      const filterColumn = sourceColumn(f.column);
      if (f.operator !== "=" || f.values?.length !== 1 || !filterColumn) {
        continue;
      }
      filter = { ...filterColumn, value: f.values[0] };
    }

    const key = JSON.stringify([
      m.metricType,
      patternNumerator?.name.toLowerCase(),
      patternNumerator?.datatype,
      filter?.name.toLowerCase(),
      filter?.datatype,
      filter?.value,
    ]);
    const pattern = patterns.get(key);
    if (pattern) {
      pattern.count++;
    } else {
      patterns.set(key, {
        count: 1,
        metricType: m.metricType,
        numerator: patternNumerator,
        filter,
      });
    }
  }
  return [...patterns.values()].filter((p) => p.count >= ORG_PATTERN_THRESHOLD);
}

const RANKS: Record<SuggestionKind, number> = {
  base: 0,
  orgPattern: 1,
  currency: 2,
  numeric: 3,
  topValue: 4,
};

// Keeps the higher-ranked reason. A base row keeps its kind and takes an Org
// Pattern's count, so it still ranks and reads as a standard metric.
function mergeReasons(
  a: SuggestionReason,
  b: SuggestionReason,
): SuggestionReason {
  const [first, second] = RANKS[a.kind] <= RANKS[b.kind] ? [a, b] : [b, a];
  if (first.kind === "base" && second.kind === "orgPattern") {
    return { kind: "base", count: second.count };
  }
  return first;
}

// Recommended suggestions start selected and list first
export function isRecommended(metric: RecommendedMetric) {
  return metric.reason.kind === "base" || metric.reason.kind === "orgPattern";
}

export function getReasonLabel(reason: SuggestionReason): string {
  switch (reason.kind) {
    case "base":
      return reason.count === undefined
        ? "Standard metric"
        : `Used by ${reason.count} other Fact Metrics`;
    case "orgPattern":
      return `Used by ${reason.count} other Fact Metrics`;
    case "currency":
      return "Currency column";
    case "numeric":
      return "Numeric column";
    case "topValue":
      return `Top value of ${reason.column}`;
  }
}

function columnLabel(column: ColumnInterface) {
  return column.name || column.column;
}

// Proportions count users whatever the numerator column, so all compare equal.
// Aggregation only changes a mean over a real column.
function equivalenceKey(
  metricType: string,
  numerator: Omit<ColumnRef, "factTableId">,
) {
  const filters = (numerator.rowFilters ?? [])
    .map((f) =>
      JSON.stringify([
        f.column ?? "",
        f.operator,
        [...(f.values ?? [])].sort(),
      ]),
    )
    .sort();
  const column =
    metricType === "proportion" ? "$$distinctUsers" : numerator.column;
  const aggregation =
    metricType === "mean" && !column.startsWith("$$")
      ? (numerator.aggregation ?? "sum")
      : "sum";
  const aggregateFilterColumn = numerator.aggregateFilterColumn ?? "";
  const aggregateFilter = aggregateFilterColumn
    ? (numerator.aggregateFilter ?? "")
    : "";
  return JSON.stringify([
    metricType,
    column,
    aggregation,
    aggregateFilterColumn,
    aggregateFilter,
    filters,
  ]);
}

// "id" as its own word or an `Id` suffix, so `user_id` and `orderId` match
// but `amount_paid` and `valid` don't.
function isIdLike(column: string) {
  return /(^|[_\-\s.])id$/i.test(column) || /[a-z]I[dD]$/.test(column);
}

export function getRecommendedFactMetrics(
  factTable: FactTableInterface,
  existingMetrics: FactMetricInterface[],
  org: OrgDefinitions,
): RecommendedMetric[] {
  const existing = new Set(
    existingMetrics.flatMap((m) =>
      m.numerator ? [equivalenceKey(m.metricType, m.numerator)] : [],
    ),
  );
  const inlineColumns = factTable.columns
    .filter(
      (c) =>
        c.alwaysInlineFilter &&
        c.datatype === "string" &&
        canInlineFilterColumn(factTable, c.column),
    )
    .map((column) => ({
      column,
      values: (column.topValues ?? []).slice(0, MAX_TOP_VALUES_PER_COLUMN),
    }));
  // Values in more than one inline filter column get the column in their name
  const valueCounts = new Map<string, number>();
  inlineColumns.forEach(({ values }) =>
    new Set(values.map((v) => v.trim())).forEach((v) =>
      valueCounts.set(v, (valueCounts.get(v) ?? 0) + 1),
    ),
  );

  const candidates = new Map<string, RecommendedMetric>();

  function add(
    metricType: "proportion" | "mean",
    reason: SuggestionReason,
    {
      column,
      filter,
    }: {
      column?: ColumnInterface;
      filter?: { column: ColumnInterface; value: string };
    } = {},
  ) {
    const numerator = {
      factTableId: factTable.id,
      column:
        metricType === "proportion"
          ? "$$distinctUsers"
          : (column?.column ?? "$$count"),
      rowFilters: filter
        ? [
            {
              column: filter.column.column,
              operator: "=" as const,
              values: [filter.value],
            },
          ]
        : [],
    };
    const key = equivalenceKey(metricType, numerator);
    if (existing.has(key)) return;
    const duplicate = candidates.get(key);
    if (duplicate) {
      duplicate.reason = mergeReasons(duplicate.reason, reason);
      return;
    }

    let prefix = "";
    if (filter) {
      const value = filter.value.trim();
      const shared = (valueCounts.get(value) ?? 0) > 1;
      prefix = `${shared ? `${columnLabel(filter.column)} = ` : ""}${value} - `;
    }
    const match = filter
      ? ` matching (${columnLabel(filter.column)} = ${filter.value})`
      : "";
    candidates.set(key, {
      key,
      metricType,
      numerator,
      reason,
      name:
        prefix +
        (metricType === "proportion"
          ? "Proportion of Users"
          : column
            ? `${columnLabel(column)} per User`
            : "Count per User"),
      description:
        (metricType === "proportion"
          ? "Proportion of experiment users with at least one row in this table"
          : column
            ? `Average total ${columnLabel(column)} per experiment user`
            : "Average number of rows per experiment user") + match,
    });
  }

  add("proportion", { kind: "base" });
  add("mean", { kind: "base" });

  const idColumns = factTable.userIdTypes.map((t) =>
    getFactTableIdColumn(factTable, t),
  );
  const isSummable = (c: ColumnInterface) =>
    c.datatype === "number" &&
    !c.deleted &&
    !isIdLike(c.column) &&
    !idColumns.includes(c.column);
  factTable.columns.filter(isSummable).forEach((column) => {
    add(
      "mean",
      { kind: column.numberFormat === "currency" ? "currency" : "numeric" },
      { column },
    );
  });

  inlineColumns.forEach(({ column, values }) => {
    values.forEach((value) => {
      const reason = { kind: "topValue" as const, column: columnLabel(column) };
      add("proportion", reason, { filter: { column, value } });
      add("mean", reason, { filter: { column, value } });
    });
  });

  const targetColumn = (pattern: PatternColumn) =>
    factTable.columns.find(
      (c) =>
        !c.deleted &&
        c.column.toLowerCase() === pattern.name.toLowerCase() &&
        c.datatype === pattern.datatype,
    );
  getOrgPatterns(factTable, org).forEach((pattern) => {
    const column = pattern.numerator ? targetColumn(pattern.numerator) : null;
    const filterColumn = pattern.filter ? targetColumn(pattern.filter) : null;
    if (
      (pattern.numerator && !(column && isSummable(column))) ||
      (pattern.filter && !filterColumn)
    ) {
      return;
    }
    add(
      pattern.metricType,
      { kind: "orgPattern", count: pattern.count },
      {
        column: column ?? undefined,
        filter:
          pattern.filter && filterColumn
            ? { column: filterColumn, value: pattern.filter.value }
            : undefined,
      },
    );
  });

  // Org Patterns rank by usage
  const usage = (reason: SuggestionReason) =>
    reason.kind === "orgPattern" ? reason.count : 0;
  return [...candidates.values()]
    .sort(
      (a, b) =>
        RANKS[a.reason.kind] - RANKS[b.reason.kind] ||
        usage(b.reason) - usage(a.reason),
    )
    .slice(0, MAX_SUGGESTIONS);
}
