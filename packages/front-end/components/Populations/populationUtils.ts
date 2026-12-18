import type {
  ApiPopulation,
  ExperimentExposurePopulationStep,
  ExplorationConfig,
  PopulationExplorationConfig,
  FactTablePopulationStep,
  PopulationStep,
  ProductAnalyticsExploration,
} from "shared/validators";
import type { FactTableDefinition, RowFilter } from "shared/types/fact-table";
import {
  getSinglePopulationStep,
  hasPopulationSourceType,
} from "shared/populations";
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

export type PopulationSourceType = PopulationStep["source"]["type"];

export const POPULATION_SOURCE_LABELS: Record<PopulationSourceType, string> = {
  factTable: "Fact table",
  experimentExposure: "Experiment",
};

/** Null for a Population that isn't a single step. */
export function getPopulationSourceLabel(
  population: Pick<ApiPopulation, "steps">,
): string | null {
  const step = getSinglePopulationStep(population);
  return step ? POPULATION_SOURCE_LABELS[step.source.type] : null;
}

export function formatPhaseName(
  phase: { name?: string } | undefined,
  index: number,
): string {
  return phase?.name
    ? `Phase ${index + 1}: ${phase.name}`
    : `Phase ${index + 1}`;
}

export type DescribedExperiment = {
  name: string;
  phases: { id?: string; name?: string }[];
  variations: { id: string; name: string }[];
};

/**
 * Text and link segments, e.g. "Has Events matching country = US". A null
 * fact table or experiment is one that is missing or still loading: the step
 * names it by id.
 */
export function describePopulationStep({
  step,
  identifierTypes,
  factTable,
  experiment,
}: {
  step: PopulationStep;
  identifierTypes: string[];
  factTable: FactTableDefinition | null;
  experiment: DescribedExperiment | null;
}): PopulationStepDescriptionSegment[] {
  return hasPopulationSourceType(step, "experimentExposure")
    ? describeExperimentExposureStep(step, experiment)
    : describeFactTableStep(step, identifierTypes, factTable);
}

// e.g. "Exposed to Checkout redesign in Phase 2: Launch, variations Control, Treatment".
function describeExperimentExposureStep(
  step: ExperimentExposurePopulationStep,
  experiment: DescribedExperiment | null,
): PopulationStepDescriptionSegment[] {
  const { experimentId } = step.source;
  const experimentSegment: PopulationStepDescriptionSegment = experiment
    ? { label: experiment.name, href: `/experiment/${experimentId}` }
    : experimentId;

  const pinnedPhaseIndex =
    experiment?.phases.findIndex((phase) => phase.id === step.phaseId) ?? -1;
  const phaseDescription =
    step.phaseId === undefined
      ? " in its latest phase"
      : !experiment
        ? ""
        : pinnedPhaseIndex === -1
          ? " in a deleted phase"
          : ` in ${formatPhaseName(experiment.phases[pinnedPhaseIndex], pinnedPhaseIndex)}`;

  const variationNames = (step.variationIds ?? []).map(
    (id) => experiment?.variations.find((v) => v.id === id)?.name || id,
  );
  const variationsDescription = variationNames.length
    ? `, ${variationNames.length === 1 ? "variation" : "variations"} ${variationNames.join(", ")}`
    : "";

  return [
    "Exposed to ",
    experimentSegment,
    `${phaseDescription}${variationsDescription}`,
  ].filter((segment) => segment !== "");
}

function describeFactTableStep(
  step: FactTablePopulationStep,
  identifierTypes: string[],
  factTable: FactTableDefinition | null,
): PopulationStepDescriptionSegment[] {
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
  /** Which of the two definitions below is the Population's step. */
  sourceType: PopulationSourceType;
  experimentStep: ExperimentExposurePopulationStep;
};

// The MVP edits a single step. The form keeps a definition for each source
// type, so switching between them loses nothing.
export function toFormValues(
  existing: ApiPopulation | null,
  defaultDatasource: string,
): PopulationFormValues {
  const firstStep = existing?.steps[0];
  const step =
    firstStep && hasPopulationSourceType(firstStep, "factTable")
      ? firstStep
      : undefined;
  const experimentStep =
    firstStep && hasPopulationSourceType(firstStep, "experimentExposure")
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
    sourceType: firstStep?.source.type ?? "factTable",
    experimentStep: experimentStep ?? {
      source: { type: "experimentExposure", experimentId: "" },
    },
  };
}

export function toStep(values: PopulationFormValues): PopulationStep {
  return values.sourceType === "experimentExposure"
    ? values.experimentStep
    : toFactTableStep(values);
}

function toFactTableStep(
  values: PopulationFormValues,
): FactTablePopulationStep {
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
