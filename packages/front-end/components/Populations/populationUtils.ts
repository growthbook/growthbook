import type {
  ApiPopulation,
  SavedExperimentExposurePopulationStep,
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
import { DELETED_PHASE } from "shared/experiments";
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
  phases: { name?: string }[];
  variations: { id: string; name: string }[];
};

// A null fact table or experiment is missing or still loading, so the step names it by id.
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

function describeExperimentExposureStep(
  step: SavedExperimentExposurePopulationStep,
  experiment: DescribedExperiment | null,
): PopulationStepDescriptionSegment[] {
  const { experimentId } = step.source;
  const experimentSegment: PopulationStepDescriptionSegment = experiment
    ? { label: experiment.name, href: `/experiment/${experimentId}` }
    : experimentId;

  const { phase } = step;
  const phaseDescription =
    phase === undefined
      ? " in its latest phase"
      : phase === DELETED_PHASE
        ? " in a deleted phase"
        : !experiment
          ? ""
          : ` in ${formatPhaseName(experiment.phases[phase], phase)}`;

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

export type PopulationPreviewKind =
  | "newMembersPerDay"
  | "membersPerDayAndTotal"
  | "totalOnly";

function hasThreshold(step: Pick<FactTablePopulationStep, "aggregateFilter">) {
  return (step.aggregateFilter ?? "") !== "";
}

// A threshold per day picks different people from an import's.
export function getPopulationPreviewKind(
  step: ApiPopulation["steps"][number] | PopulationStep,
): PopulationPreviewKind {
  if (hasPopulationSourceType(step, "experimentExposure")) {
    return "newMembersPerDay";
  }
  if (hasPopulationSourceType(step, "factTable")) {
    return hasThreshold(step) ? "totalOnly" : "membersPerDayAndTotal";
  }
  throw new Error("Unknown Population source type");
}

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

export type FactTableSourceDraft = {
  datasource: string;
  factTableId: string;
  rowFilters: RowFilter[];
  aggregateFilterColumn: string;
  aggregateFilter: string;
};

export function getEmptyFactTableSourceDraft(
  datasource: string,
): FactTableSourceDraft {
  return {
    datasource,
    factTableId: "",
    rowFilters: [],
    aggregateFilterColumn: "",
    aggregateFilter: "",
  };
}

/** A definition for each source type, so switching between them loses nothing. */
export type PopulationSourceDrafts = {
  factTable: FactTableSourceDraft;
  experimentExposure: SavedExperimentExposurePopulationStep;
};

export type PopulationFormValues = {
  name: string;
  description: string;
  /** Each source keeps its own, so choosing them for one changes nothing in the other. */
  userIdTypes: Record<PopulationSourceType, string[]>;
  /** Which of `sources` is the Population's step. */
  sourceType: PopulationSourceType;
  sources: PopulationSourceDrafts;
};

// The MVP edits a single step.
export function toFormValues(
  existing: ApiPopulation | null,
  /** What a new Population starts with. */
  defaults: { datasource: string; sourceType: PopulationSourceType },
): PopulationFormValues {
  const firstStep = existing?.steps[0];
  const savedIdTypes = existing?.userIdTypes ?? [];
  const factTableStep =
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
    userIdTypes: {
      factTable: factTableStep ? savedIdTypes : [],
      experimentExposure: experimentStep ? savedIdTypes : [],
    },
    sourceType: firstStep?.source.type ?? defaults.sourceType,
    sources: {
      factTable: {
        datasource: existing?.datasource ?? defaults.datasource,
        factTableId: factTableStep?.source.factTableId ?? "",
        rowFilters: factTableStep?.rowFilters ?? [],
        aggregateFilterColumn: factTableStep?.aggregateFilterColumn ?? "",
        aggregateFilter: factTableStep?.aggregateFilter ?? "",
      },
      experimentExposure: experimentStep ?? {
        source: { type: "experimentExposure", experimentId: "" },
      },
    },
  };
}

// A newly chosen fact table or experiment starts with its first identifier
// type when it supports none of the ones selected.
export function keepSupportedIdTypes(
  userIdTypes: string[],
  supportedIdTypes: string[],
): string[] {
  const kept = userIdTypes.filter((t) => supportedIdTypes.includes(t));
  return kept.length ? kept : supportedIdTypes.slice(0, 1);
}

export function toFactTableStep(
  draft: FactTableSourceDraft,
): FactTablePopulationStep {
  const hasThreshold = draft.aggregateFilter.trim() !== "";
  return {
    source: { type: "factTable", factTableId: draft.factTableId },
    rowFilters: draft.rowFilters,
    ...(hasThreshold && {
      aggregateFilter: draft.aggregateFilter.trim(),
      aggregateFilterColumn: draft.aggregateFilterColumn || "$$count",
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
