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
export const MAX_NUMERIC_COLUMNS = 5;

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

type Shape = {
  metricType: "proportion" | "mean";
  column?: ColumnInterface;
  filter?: { column: ColumnInterface; value: string };
};

type OrgPattern = Shape & { count: number };

function buildNumerator(
  factTableId: string,
  { metricType, column, filter }: Shape,
) {
  return {
    factTableId,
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
}

// Counts same-datasource metrics on other Fact Tables by the shape they would
// have on this table: type, numerator column and at most one `column = value`
// filter, with columns matched by name and datatype. Skips shapes a
// suggestion can't carry, such as an aggregate filter.
function getOrgPatterns(
  factTable: FactTableInterface,
  org: OrgDefinitions,
  isSummable: (column: ColumnInterface) => boolean,
): OrgPattern[] {
  const tablesById = new Map(org.factTables.map((t) => [t.id, t]));
  const columnKey = (c: ColumnInterface) =>
    JSON.stringify([c.column.toLowerCase(), c.datatype]);
  const targetColumns = new Map<string, ColumnInterface>();
  factTable.columns.forEach((c) => {
    if (!c.deleted && !targetColumns.has(columnKey(c))) {
      targetColumns.set(columnKey(c), c);
    }
  });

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
    const source = tablesById.get(numerator.factTableId);
    if (!source) continue;
    // This table's column matching a live column of the source table
    const targetColumn = (name?: string) => {
      const c = source.columns.find((c) => c.column === name && !c.deleted);
      return c ? targetColumns.get(columnKey(c)) : undefined;
    };

    const shape: Shape = { metricType: m.metricType };
    if (m.metricType === "mean" && numerator.column !== "$$count") {
      shape.column = targetColumn(numerator.column);
      if (!shape.column || !isSummable(shape.column)) continue;
    }

    const rowFilters = numerator.rowFilters ?? [];
    if (rowFilters.length > 1) continue;
    if (rowFilters.length === 1) {
      const f = rowFilters[0];
      const filterColumn = targetColumn(f.column);
      if (f.operator !== "=" || f.values?.length !== 1 || !filterColumn) {
        continue;
      }
      shape.filter = { column: filterColumn, value: f.values[0] };
    }

    const key = equivalenceKey(
      m.metricType,
      buildNumerator(factTable.id, shape),
    );
    const pattern = patterns.get(key);
    if (pattern) {
      pattern.count++;
    } else {
      patterns.set(key, { ...shape, count: 1 });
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
      values: (column.topValues ?? [])
        // Values differing only in whitespace would share a name, so keep the first
        .filter(
          (v, i, all) =>
            v.trim() && all.findIndex((o) => o.trim() === v.trim()) === i,
        )
        .slice(0, MAX_TOP_VALUES_PER_COLUMN),
    }));
  // Named once all are in, since a name depends on its listed siblings
  const candidates = new Map<
    string,
    Omit<RecommendedMetric, "name"> & { shape: Shape }
  >();

  function add(reason: SuggestionReason, shape: Shape) {
    const { metricType, column, filter } = shape;
    const numerator = buildNumerator(factTable.id, shape);
    const key = equivalenceKey(metricType, numerator);
    if (existing.has(key)) return;
    const duplicate = candidates.get(key);
    if (duplicate) {
      duplicate.reason = mergeReasons(duplicate.reason, reason);
      return;
    }

    const match = filter
      ? ` matching (${columnLabel(filter.column)} = ${filter.value})`
      : "";
    candidates.set(key, {
      key,
      metricType,
      numerator,
      reason,
      shape,
      description:
        (metricType === "proportion"
          ? "Proportion of experiment users with at least one row in this table"
          : column
            ? `Average total ${columnLabel(column)} per experiment user`
            : "Average number of rows per experiment user") + match,
    });
  }

  add({ kind: "base" }, { metricType: "proportion" });
  add({ kind: "base" }, { metricType: "mean" });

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
      { kind: column.numberFormat === "currency" ? "currency" : "numeric" },
      { metricType: "mean", column },
    );
  });

  inlineColumns.forEach(({ column, values }) => {
    values.forEach((value) => {
      const reason = { kind: "topValue" as const, column: columnLabel(column) };
      add(reason, { metricType: "proportion", filter: { column, value } });
      add(reason, { metricType: "mean", filter: { column, value } });
    });
  });

  getOrgPatterns(factTable, org, isSummable).forEach(({ count, ...shape }) =>
    add({ kind: "orgPattern", count }, shape),
  );

  // Org Patterns rank by usage
  const usage = (reason: SuggestionReason) =>
    reason.kind === "orgPattern" ? reason.count : 0;
  // Numeric columns sort currency first, and a column an Org Pattern matched
  // is an Org Pattern row, so it doesn't count against the cap
  let numericColumns = 0;
  const listed = [...candidates.values()]
    .sort(
      (a, b) =>
        RANKS[a.reason.kind] - RANKS[b.reason.kind] ||
        usage(b.reason) - usage(a.reason),
    )
    .filter(
      ({ reason: { kind } }) =>
        (kind !== "currency" && kind !== "numeric") ||
        numericColumns++ < MAX_NUMERIC_COLUMNS,
    )
    .slice(0, MAX_SUGGESTIONS);

  // Values filtered on in more than one listed column get the column in their name
  const valueColumns = new Map<string, Set<string>>();
  listed.forEach(({ shape: { filter } }) => {
    if (!filter) return;
    const columns = valueColumns.get(filter.value.trim()) ?? new Set();
    valueColumns.set(filter.value.trim(), columns.add(filter.column.column));
  });

  const nameOf = (
    { metricType, column, filter }: Shape,
    label: (column: ColumnInterface) => string,
  ) => {
    const name =
      metricType === "proportion"
        ? "Proportion of Users"
        : column
          ? `${label(column)} per User`
          : "Count per User";
    if (!filter) return name;
    const value = filter.value.trim();
    const shared = (valueColumns.get(value)?.size ?? 0) > 1;
    return `${shared ? `${label(filter.column)} = ` : ""}${value} - ${name}`;
  };
  // Display names can repeat across columns, so a taken name uses column names
  const names = new Set<string>();
  return listed.map(({ shape, ...metric }) => {
    let name = nameOf(shape, columnLabel);
    if (names.has(name)) name = nameOf(shape, (c) => c.column);
    names.add(name);
    return { ...metric, name };
  });
}
