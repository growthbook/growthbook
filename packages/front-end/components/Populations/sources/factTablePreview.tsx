import { FACT_TABLE_IMPORT_DEFAULT_DATE_RANGE } from "shared/saved-group-warehouse-imports";
import type { FactTablePopulationStep } from "shared/validators";
import DailyBarChart from "@/components/QueryPreview/DailyBarChart";
import { formatPreviewHeadline } from "@/components/QueryPreview/previewUtils";
import {
  getPopulationMemberCounts,
  getPopulationPreviewConfig,
} from "@/components/Populations/populationUtils";
import {
  getFactTablePopulationSizeConfig,
  readFactTablePopulationSize,
} from "@/components/Populations/populationSizeEstimate";
import PopulationSizeHeadline from "@/components/Populations/PopulationSizeHeadline";
import type {
  PopulationPreviewPlan,
  PopulationPreviewResultProps,
  PreviewedPopulation,
} from "@/components/Populations/sources/populationSource";
import Text from "@/ui/Text";

function hasThreshold(step: Pick<FactTablePopulationStep, "aggregateFilter">) {
  return (step.aggregateFilter ?? "") !== "";
}

function MembersPerDayWithTotal({
  exploration,
  size,
}: PopulationPreviewResultProps) {
  const chart = getPopulationMemberCounts(exploration);
  const average = chart.dailyValues.length
    ? chart.total / chart.dailyValues.length
    : null;
  return (
    <>
      <PopulationSizeHeadline estimate={size}>
        {average !== null && chart.total > 0 && (
          <Text as="div" size="sm" color="text-mid">
            About {formatPreviewHeadline(Math.round(average))} members per day.
            A member can match on several days, so the bars add up to more than
            the total.
          </Text>
        )}
      </PopulationSizeHeadline>
      <DailyBarChart
        dailyValues={chart.dailyValues}
        seriesName="Members"
        integerYAxis
        height={280}
      />
      {chart.total === 0 && (
        <Text color="text-mid">No members matched during this period.</Text>
      )}
    </>
  );
}

function ThresholdMembersTotal({ exploration }: PopulationPreviewResultProps) {
  return (
    <PopulationSizeHeadline estimate={readFactTablePopulationSize(exploration)}>
      <Text as="div" size="sm" color="text-mid">
        No daily chart: a threshold applies across the whole date range, not
        within each day.
      </Text>
    </PopulationSizeHeadline>
  );
}

type FactTableStepForPreview = Pick<
  FactTablePopulationStep,
  "source" | "aggregateFilter"
>;

// The total is the preview's only query.
function getThresholdPreviewPlan(
  population: PreviewedPopulation,
  step: FactTableStepForPreview,
  unit: string,
): PopulationPreviewPlan {
  return {
    previewConfig: getFactTablePopulationSizeConfig(
      population,
      unit,
      FACT_TABLE_IMPORT_DEFAULT_DATE_RANGE,
    ),
    sizeConfig: null,
    unitNamesFactTableId: step.source.factTableId,
    Result: ThresholdMembersTotal,
  };
}

function getDailyPreviewPlan(
  population: PreviewedPopulation,
  step: FactTableStepForPreview,
  unit: string,
): PopulationPreviewPlan {
  return {
    previewConfig: getPopulationPreviewConfig(
      population,
      unit,
      FACT_TABLE_IMPORT_DEFAULT_DATE_RANGE,
    ),
    sizeConfig: getFactTablePopulationSizeConfig(
      population,
      unit,
      FACT_TABLE_IMPORT_DEFAULT_DATE_RANGE,
    ),
    unitNamesFactTableId: step.source.factTableId,
    Result: MembersPerDayWithTotal,
  };
}

// A threshold per day picks different people from an import's.
export function getFactTablePreviewPlan(
  population: PreviewedPopulation,
  step: FactTableStepForPreview,
  unit: string,
): PopulationPreviewPlan {
  return hasThreshold(step)
    ? getThresholdPreviewPlan(population, step, unit)
    : getDailyPreviewPlan(population, step, unit);
}
