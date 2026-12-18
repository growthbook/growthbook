import type {
  ApiPopulation,
  ExperimentExposurePopulationSource,
  ExplorationConfig,
  PopulationExplorationConfig,
  PopulationStep,
  ProductAnalyticsExploration,
  SavedPopulationStep,
} from "shared/validators";
import {
  isExperimentExposurePopulationStep,
  isFactTablePopulationStep,
} from "shared/populations";
import type { FactTableDefinition, RowFilter } from "shared/types/fact-table";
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

// Returns text and link segments, e.g. "Exposed to Control or Variation A of
// Checkout redesign in phase 2".
export function describeExperimentExposureSource({
  source,
  experiment,
}: {
  source: ExperimentExposurePopulationSource;
  /** Null when the experiment was deleted or can't be read. */
  experiment: {
    name: string;
    variations: { id: string; name: string }[];
  } | null;
}): PopulationStepDescriptionSegment[] {
  const variationNames = (source.variationIds ?? []).map(
    (id) => experiment?.variations.find((v) => v.id === id)?.name || id,
  );
  const variations = variationNames.length
    ? `${new Intl.ListFormat("en", { type: "disjunction" }).format(variationNames)} of `
    : "";
  const experimentSegment: PopulationStepDescriptionSegment = experiment
    ? {
        label: experiment.name || source.experimentId,
        href: `/experiment/${source.experimentId}`,
      }
    : source.experimentId;
  const phase =
    source.phase === undefined
      ? " in its latest phase"
      : ` in phase ${source.phase + 1}`;

  return [`Exposed to ${variations}`, experimentSegment, phase];
}

// The preview query for a Population. Only fact table steps can be previewed.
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
      values: population.steps
        .filter(isFactTablePopulationStep)
        .map((step) => ({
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
  /** Which of the two definitions below is saved. The other is kept so switching back loses nothing. */
  sourceType: SavedPopulationStep["source"]["type"];
  userIdTypes: string[];
  factTableId: string;
  rowFilters: RowFilter[];
  aggregateFilterColumn: string;
  aggregateFilter: string;
  experimentSource: ExperimentExposurePopulationSource;
  experimentUserIdTypes: string[];
};

// The MVP edits a single step, so the form flattens it into top-level fields.
export function toFormValues(
  existing: ApiPopulation | null,
  /** What a new Population starts from. */
  defaults: Pick<PopulationFormValues, "datasource" | "sourceType">,
): PopulationFormValues {
  const step = existing?.steps[0];
  const factTableStep = step && isFactTablePopulationStep(step) ? step : null;
  const experimentStep =
    step && isExperimentExposurePopulationStep(step) ? step : null;
  const userIdTypes = existing?.userIdTypes ?? [];
  return {
    name: existing?.name ?? "",
    description: existing?.description ?? "",
    datasource: existing?.datasource ?? defaults.datasource,
    sourceType: step ? step.source.type : defaults.sourceType,
    userIdTypes: experimentStep ? [] : userIdTypes,
    factTableId: factTableStep?.source.factTableId ?? "",
    rowFilters: factTableStep?.rowFilters ?? [],
    aggregateFilterColumn: factTableStep?.aggregateFilterColumn ?? "",
    aggregateFilter: factTableStep?.aggregateFilter ?? "",
    experimentSource: experimentStep?.source ?? {
      type: "experimentExposure",
      experimentId: "",
    },
    experimentUserIdTypes: experimentStep ? userIdTypes : [],
  };
}

export function toStep(values: PopulationFormValues): SavedPopulationStep {
  if (values.sourceType === "experimentExposure") {
    return { source: values.experimentSource };
  }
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

/** The identifier types of the definition that is saved. */
export function getFormUserIdTypes(values: PopulationFormValues): string[] {
  return values.sourceType === "experimentExposure"
    ? values.experimentUserIdTypes
    : values.userIdTypes;
}

/**
 * The identifier types to count by after the fact table or experiment
 * changes: the chosen ones the new source supports, or its first.
 */
export function keepSupportedIdTypes(
  chosen: string[],
  supported: string[],
): string[] {
  const kept = chosen.filter((type) => supported.includes(type));
  return kept.length ? kept : supported.slice(0, 1);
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
