import type {
  ApiPopulation,
  ExplorationConfig,
  PopulationExplorationConfig,
  PopulationStep,
  ProductAnalyticsExploration,
} from "shared/validators";
import type { FactTableDefinition, RowFilter } from "shared/types/fact-table";
import { isSavedGroupAvailableForProjects } from "shared/util";
import { getRowFilterDescription } from "@/components/FactTables/rowFilterUtils";
import { getDailyBuckets } from "@/components/QueryPreview/activityChart";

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
  step: PopulationStep;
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
    dataset: {
      type: "population",
      values: population.steps.map((step) => ({
        type: "population",
        name: "Members",
        unit,
        source: step.source,
        rowFilters: step.rowFilters,
        aggregateFilter: step.aggregateFilter,
        aggregateFilterColumn: step.aggregateFilterColumn,
      })),
    },
  };
}

export function getPopulationMemberCounts(
  exploration: Pick<
    ProductAnalyticsExploration,
    "dateStart" | "dateEnd" | "result"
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
  return {
    dailyValues,
    total: dailyValues.reduce((sum, { value }) => sum + value, 0),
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
  const step = existing?.steps[0];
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

export function toStep(values: PopulationFormValues): PopulationStep {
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

type ProjectScoped = { id: string; projects?: string[] };

// The server only checks sources against Projects when they change, so an
// older Population whose sources fall outside its Projects stays editable.
// Projects and the Data Source can't change in the editor, so a change means
// a new Population or a different fact table.
export function getSourcesOutsideProjects({
  existing,
  datasource,
  factTable,
  projects,
}: {
  existing: Pick<ApiPopulation, "steps"> | null;
  datasource: ProjectScoped | null;
  factTable: ProjectScoped | null;
  projects: string[];
}): { datasource: boolean; factTable: boolean } {
  const savedFactTableId = existing?.steps[0]?.source.factTableId ?? null;
  const changed = !existing || (factTable?.id ?? null) !== savedFactTableId;
  const outside = (source: ProjectScoped | null) =>
    changed && !!source && !isSavedGroupAvailableForProjects(source, projects);
  return { datasource: outside(datasource), factTable: outside(factTable) };
}

// The server refuses sources outside the Population's Projects, by the rule a
// Feature Flag uses to reference a Saved Group.
export function getPopulationSourceOptions<
  D extends ProjectScoped,
  F extends ProjectScoped & { datasource: string },
>({
  datasources,
  factTables,
  projects,
}: {
  datasources: D[];
  factTables: F[];
  projects: string[];
}): { datasources: D[]; factTables: F[] } {
  const inProjects = (source: ProjectScoped) =>
    isSavedGroupAvailableForProjects(source, projects);
  const usableFactTables = factTables.filter(inProjects);
  return {
    datasources: datasources.filter(
      (d) =>
        inProjects(d) && usableFactTables.some((ft) => ft.datasource === d.id),
    ),
    factTables: usableFactTables,
  };
}
