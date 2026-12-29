import meanBy from "lodash/meanBy";
import sumBy from "lodash/sumBy";
import type {
  ApiPopulation,
  ExplorationConfig,
  PopulationExplorationConfig,
  FactTablePopulationStep,
  ProductAnalyticsExploration,
} from "shared/validators";
import type { FactTableDefinition, RowFilter } from "shared/types/fact-table";
import { hasPopulationSourceType } from "shared/populations";
import { getRowFilterDescription } from "@/components/FactTables/rowFilterUtils";
import {
  getDailyBuckets,
  wasDayComplete,
} from "@/components/QueryPreview/activityChart";

export type PopulationStepDescriptionSegment =
  | string
  | { label: string; href: string };

function getColumnDisplayName(
  columnKey: string,
  factTable: FactTableDefinition | null,
): string {
  return (
    factTable?.columns.find((c) => c.column === columnKey)?.name || columnKey
  );
}

// Returns text and link segments, e.g. "Has Events matching country = US".
export function describePopulationStep({
  step,
  identifierTypes,
  factTable,
}: {
  step: FactTablePopulationStep;
  identifierTypes: string[];
  factTable: FactTableDefinition | null;
}): PopulationStepDescriptionSegment[] {
  const { rowFilters, aggregateFilter, aggregateFilterColumn } = step;

  const filtersDescriptions: string[] = [];

  if (rowFilters?.length) {
    filtersDescriptions.push(
      rowFilters.map((rf) => getRowFilterDescription(rf, factTable)).join(", "),
    );
  }

  if (aggregateFilter && aggregateFilterColumn) {
    const isCount = aggregateFilterColumn === "$$count";
    const aggregateFilterDescription = isCount
      ? `count ${aggregateFilter} per ${identifierTypes.join(", ")}`
      : `total ${getColumnDisplayName(aggregateFilterColumn, factTable)} ${aggregateFilter} per ${identifierTypes.join(", ")}`;
    filtersDescriptions.push(aggregateFilterDescription);
  }

  const conditionsDescriptions = filtersDescriptions.length
    ? ` matching ${filtersDescriptions.join(" and ")}`
    : "";

  const { factTableId } = step.source;
  const factTableSegment: PopulationStepDescriptionSegment = factTable
    ? {
        label: factTable.name || factTableId,
        href: `/fact-tables/${factTableId}`,
      }
    : factTableId;

  return ["Has ", factTableSegment, conditionsDescriptions].filter(
    (segment) => segment !== "",
  );
}

// The preview query for a Population
export function getPopulationPreviewConfig(
  population: Pick<ApiPopulation, "datasource" | "steps">,
  unit: string,
  dateRange: ExplorationConfig["dateRange"],
): PopulationExplorationConfig {
  return {
    type: "population",
    datasource: population.datasource,
    chartType: "bar",
    dateRange,
    dimensions: [
      { dimensionType: "date", column: "date", dateGranularity: "day" },
    ],
    dataset: { type: "population", unit, steps: population.steps },
  };
}

export function getPopulationMemberCounts(
  exploration: Pick<
    ProductAnalyticsExploration,
    "dateCreated" | "dateStart" | "dateEnd" | "result"
  >,
) {
  const byDay = new Map(
    (exploration.result?.rows ?? []).map((row) => [
      row.dimensions[0]?.slice(0, 10),
      row.values?.[0]?.numerator ?? 0,
    ]),
  );
  const dailyValues = getDailyBuckets(exploration).map((day) => ({
    day,
    value: byDay.get(day) ?? 0,
  }));
  const completeDays = dailyValues.filter(({ day }) =>
    wasDayComplete(day, exploration.dateCreated),
  );
  return {
    dailyValues,
    total: sumBy(dailyValues, "value"),
    dailyAverage: completeDays.length ? meanBy(completeDays, "value") : null,
  };
}

export type PopulationFormValues = {
  name: string;
  description: string;
  datasource: string;
  userIdTypes: string[];
  factTableId: string;
  rowFilters: RowFilter[];
  aggregateFilterColumn: string;
  aggregateFilter: string;
};

// The MVP edits a single step, so the form flattens it into top-level fields.
export function toFormValues(
  existing: ApiPopulation | null,
  defaultDatasource: string,
): PopulationFormValues {
  const firstStep = existing?.steps[0];
  const step =
    firstStep && hasPopulationSourceType(firstStep, "factTable")
      ? firstStep
      : undefined;
  return {
    name: existing?.name ?? "",
    description: existing?.description ?? "",
    datasource: existing?.datasource ?? defaultDatasource,
    userIdTypes: existing?.userIdTypes ?? [],
    factTableId: step?.source.factTableId ?? "",
    rowFilters: step?.rowFilters ?? [],
    aggregateFilterColumn: step?.aggregateFilterColumn ?? "",
    aggregateFilter: step?.aggregateFilter ?? "",
  };
}

export function toStep(values: PopulationFormValues): FactTablePopulationStep {
  const hasThreshold = values.aggregateFilter.trim() !== "";
  return {
    source: { type: "factTable", factTableId: values.factTableId },
    rowFilters: values.rowFilters,
    ...(hasThreshold && {
      aggregateFilter: values.aggregateFilter.trim(),
      aggregateFilterColumn: values.aggregateFilterColumn || "$$count",
    }),
  };
}

// Keeps the selected option listed when the options leave it out, or the
// select shows nothing.
export function withSelected<T extends { id: string }>(
  options: T[],
  selected: T | null,
): T[] {
  return selected && !options.some((o) => o.id === selected.id)
    ? [...options, selected]
    : options;
}
