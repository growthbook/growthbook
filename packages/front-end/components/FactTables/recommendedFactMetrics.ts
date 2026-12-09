import {
  ColumnInterface,
  FactMetricInterface,
  FactTableInterface,
  RowFilter,
} from "shared/types/fact-table";
import {
  canInlineFilterColumn,
  getFactTableIdColumn,
} from "shared/experiments";
import type { CreateStandardFactMetricProps } from "@/services/metrics";

export const MAX_SUGGESTIONS = 20;
export const MAX_TOP_VALUES_PER_COLUMN = 5;

export type SuggestionKind =
  | "base"
  | "orgPattern"
  | "currency"
  | "numeric"
  | "topValue";

export type SuggestionReason = {
  kind: SuggestionKind;
  count?: number;
  column?: string;
};

export type RecommendedMetric = Pick<
  CreateStandardFactMetricProps,
  "description" | "numerator"
> & {
  metricType: "proportion" | "mean";
  name: string;
  reason: SuggestionReason;
};

const TIERS: Record<SuggestionKind, number> = {
  base: 0,
  orgPattern: 1,
  currency: 2,
  numeric: 3,
  topValue: 4,
};

export function getReasonLabel(reason: SuggestionReason): string {
  switch (reason.kind) {
    case "base":
      return "Basic metric for every Fact Table";
    case "orgPattern":
      return `Used by ${reason.count} Fact Metrics on other Fact Tables`;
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
function equivalenceKey(
  metricType: string,
  numerator: { column: string; rowFilters?: RowFilter[] },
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
  return JSON.stringify([metricType, column, filters]);
}

export function getRecommendedFactMetrics(
  factTable: FactTableInterface,
  existingMetrics: FactMetricInterface[],
): RecommendedMetric[] {
  const existing = new Set(
    existingMetrics.flatMap((m) =>
      m.numerator ? [equivalenceKey(m.metricType, m.numerator)] : [],
    ),
  );
  const candidates = new Map<
    string,
    { metric: RecommendedMetric; tier: number }
  >();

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
    if (existing.has(key) || candidates.has(key)) return;

    const prefix = filter ? `${filter.value.trim()} - ` : "";
    const match = filter
      ? ` matching (${columnLabel(filter.column)} = ${filter.value})`
      : "";
    candidates.set(key, {
      tier: TIERS[reason.kind],
      metric: {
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
      },
    });
  }

  add("proportion", { kind: "base" });
  add("mean", { kind: "base" });

  const idColumns = factTable.userIdTypes.map((t) =>
    getFactTableIdColumn(factTable, t),
  );
  factTable.columns
    .filter(
      (c) =>
        c.datatype === "number" &&
        !c.deleted &&
        !/id$/i.test(c.column) &&
        !idColumns.includes(c.column),
    )
    .forEach((column) => {
      add(
        "mean",
        { kind: column.numberFormat === "currency" ? "currency" : "numeric" },
        { column },
      );
    });

  factTable.columns
    .filter(
      (c) =>
        c.alwaysInlineFilter &&
        c.datatype === "string" &&
        canInlineFilterColumn(factTable, c.column),
    )
    .forEach((column) => {
      (column.topValues ?? [])
        .slice(0, MAX_TOP_VALUES_PER_COLUMN)
        .forEach((value) => {
          const reason = {
            kind: "topValue" as const,
            column: columnLabel(column),
          };
          add("proportion", reason, { filter: { column, value } });
          add("mean", reason, { filter: { column, value } });
        });
    });

  return [...candidates.values()]
    .sort((a, b) => a.tier - b.tier)
    .slice(0, MAX_SUGGESTIONS)
    .map((c) => c.metric);
}
