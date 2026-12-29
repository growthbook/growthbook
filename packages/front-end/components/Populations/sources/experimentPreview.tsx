import { Box } from "@radix-ui/themes";
import { date } from "shared/dates";
import type { ExplorationDateRange } from "shared/validators";
import DailyBarChart from "@/components/QueryPreview/DailyBarChart";
import PreviewHeadline from "@/components/QueryPreview/PreviewHeadline";
import PreviewUnitSelect from "@/components/QueryPreview/PreviewUnitSelect";
import { formatPreviewHeadline } from "@/components/QueryPreview/previewUtils";
import {
  getPopulationMemberCounts,
  getPopulationPreviewConfig,
} from "@/components/Populations/populationUtils";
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

function NewMembersPerDay({ exploration }: PopulationPreviewResultProps) {
  const chart = getPopulationMemberCounts(exploration);
  return (
    <>
      <Box minWidth="0">
        <Text as="div" color="text-mid">
          Total members
        </Text>
        <PreviewHeadline
          value={formatPreviewHeadline(chart.total)}
          title={chart.total.toLocaleString()}
        />
        <Text as="div" size="sm" color="text-mid">
          From {date(exploration.dateStart, "UTC")} to{" "}
          {date(exploration.dateEnd, "UTC")}
        </Text>
      </Box>
      <DailyBarChart
        dailyValues={chart.dailyValues}
        seriesName="New members"
        integerYAxis
        height={280}
      />
      {chart.total === 0 ? (
        <Text color="text-mid">No members were exposed during this phase.</Text>
      ) : (
        <Text as="div" size="sm" color="text-mid">
          New members per day, by first exposure during the phase.
        </Text>
      )}
    </>
  );
}

// Each member is in one day's count, so the days add up to the total.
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
