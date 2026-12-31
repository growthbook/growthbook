import type {
  ExplorationDateRange,
  ProductAnalyticsExploration,
} from "shared/validators";
import DailyBarChart from "@/components/QueryPreview/DailyBarChart";
import PreviewUnitSelect from "@/components/QueryPreview/PreviewUnitSelect";
import {
  getPopulationMemberCounts,
  getPopulationPreviewConfig,
} from "@/components/Populations/populationUtils";
import type { EstimatedPopulationSize } from "@/components/Populations/populationSizeEstimate";
import PopulationSizeHeadline from "@/components/Populations/PopulationSizeHeadline";
import type {
  PopulationPreviewPlan,
  PopulationPreviewResultProps,
  PreviewedPopulation,
} from "@/components/Populations/sources/populationSource";
import Text from "@/ui/Text";

// The server replaces an experiment preview's dates with its phase.
const DATES_REPLACED_BY_PHASE: ExplorationDateRange = {
  predefined: "last30Days",
};

// Each member is in one day's count, so the days add up to the total.
function readExperimentPopulationSize(
  exploration: ProductAnalyticsExploration,
): EstimatedPopulationSize {
  return {
    type: "estimated",
    members: getPopulationMemberCounts(exploration).total,
    computedAt: exploration.dateUpdated,
    recalculating: false,
    computedFor: {
      startDate: exploration.dateStart,
      endDate: exploration.dateEnd,
    },
  };
}

function NewMembersPerDay({ exploration }: PopulationPreviewResultProps) {
  const chart = getPopulationMemberCounts(exploration);
  return (
    <>
      <PopulationSizeHeadline
        estimate={readExperimentPopulationSize(exploration)}
      />
      <DailyBarChart
        dailyValues={chart.dailyValues}
        seriesName="New members"
        integerYAxis
        height={280}
      />
      {chart.total === 0 ? (
        <Text as="div" size="sm" color="text-mid">
          No members were exposed during this phase.
        </Text>
      ) : (
        <Text as="div" size="sm" color="text-mid">
          New members per day, by first exposure during this phase.
        </Text>
      )}
    </>
  );
}

export function getExperimentPreviewPlan(
  population: PreviewedPopulation,
  unit: string,
): PopulationPreviewPlan {
  return {
    previewConfig: getPopulationPreviewConfig(
      population,
      unit,
      DATES_REPLACED_BY_PHASE,
    ),
    sizeConfig: null,
    renderUnitSelect: (select) => (
      <PreviewUnitSelect {...select} factTable={null} />
    ),
    Result: NewMembersPerDay,
  };
}
