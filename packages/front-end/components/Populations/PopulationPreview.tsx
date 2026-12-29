import { useMemo, useState } from "react";
import { isEqual } from "lodash";
import { Box, Flex } from "@radix-ui/themes";
import { ApiPopulation, ProductAnalyticsExploration } from "shared/validators";
import { getSinglePopulationStep } from "shared/populations";
import { FACT_TABLE_IMPORT_DEFAULT_DATE_RANGE } from "shared/saved-group-warehouse-imports";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import DailyBarChart from "@/components/QueryPreview/DailyBarChart";
import PreviewHeadline from "@/components/QueryPreview/PreviewHeadline";
import PreviewExplorer, {
  DisabledPreview,
} from "@/enterprise/components/ProductAnalytics/PreviewExplorer";
import PreviewUnitSelect from "@/components/QueryPreview/PreviewUnitSelect";
import { cleanConfigForSubmission } from "@/enterprise/components/ProductAnalytics/util";
import { formatPreviewHeadline } from "@/components/QueryPreview/previewUtils";
import {
  getPopulationMemberCounts,
  getPopulationPreviewConfig,
  getPopulationPreviewKind,
} from "@/components/Populations/populationUtils";
import {
  estimateFactTablePopulationSize,
  getFactTablePopulationSizeConfig,
} from "@/components/Populations/populationSizeEstimate";
import usePopulationSizeEstimate from "@/components/Populations/usePopulationSizeEstimate";
import PopulationSizeHeadline from "@/components/Populations/PopulationSizeHeadline";
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import PermissionBlocker from "@/ui/PermissionBlocker";
import Text from "@/ui/Text";

// An import's default dates; the server swaps in the phase for an experiment.
const PREVIEW_DATE_RANGE = FACT_TABLE_IMPORT_DEFAULT_DATE_RANGE;

type PopulationSize = Pick<
  ReturnType<typeof usePopulationSizeEstimate>,
  "estimate" | "calculating" | "error"
>;
const SIZE_NOT_CALCULATED: PopulationSize = {
  estimate: { type: "notCalculated" },
  calculating: false,
  error: null,
};

function NewMembersChart({
  exploration,
}: {
  exploration: ProductAnalyticsExploration;
}) {
  const chart = getPopulationMemberCounts(exploration);
  return (
    <>
      <Box minWidth="0">
        <Text as="div" color="text-mid">
          Members
        </Text>
        <PreviewHeadline
          value={formatPreviewHeadline(chart.total)}
          title={chart.total.toLocaleString()}
        />
        <Text size="sm" color="text-mid">
          New members per day, by first exposure during the phase.
        </Text>
      </Box>
      <DailyBarChart
        dailyValues={chart.dailyValues}
        seriesName="New members"
        integerYAxis
        height={280}
      />
      {chart.total === 0 && (
        <Text color="text-mid">No members were exposed during this phase.</Text>
      )}
    </>
  );
}

function MembersChart({
  exploration,
  size,
}: {
  exploration: ProductAnalyticsExploration;
  size: PopulationSize;
}) {
  const chart = getPopulationMemberCounts(exploration);
  const average = chart.dailyValues.length
    ? chart.total / chart.dailyValues.length
    : null;
  return (
    <>
      <PopulationSizeHeadline
        estimate={size.estimate}
        calculating={size.calculating}
        error={size.error}
      >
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

function ThresholdMembersTotal({
  exploration,
}: {
  exploration: ProductAnalyticsExploration;
}) {
  return (
    <PopulationSizeHeadline
      estimate={estimateFactTablePopulationSize(exploration)}
      calculating={false}
      error={null}
    >
      <Text as="div" size="sm" color="text-mid">
        No daily chart: a threshold applies across the whole date range, not
        within each day.
      </Text>
    </PopulationSizeHeadline>
  );
}

export default function PopulationPreview({
  population,
}: {
  population: Pick<ApiPopulation, "datasource" | "userIdTypes" | "steps">;
}) {
  const { getDatasourceById, getFactTableById } = useDefinitions();
  const permissions = usePermissionsUtil();
  const [selectedUnit, setSelectedUnit] = useState<string | null>(null);
  const unit =
    selectedUnit && population.userIdTypes.includes(selectedUnit)
      ? selectedUnit
      : population.userIdTypes[0];
  const step = getSinglePopulationStep(population);
  const previewKind = step ? getPopulationPreviewKind(step) : null;
  const dailyConfig = useMemo(
    () =>
      previewKind === null
        ? null
        : getPopulationPreviewConfig(population, unit, PREVIEW_DATE_RANGE),
    [previewKind, population, unit],
  );
  const sizeConfig = useMemo(
    () =>
      previewKind === "membersPerDayAndTotal" || previewKind === "totalOnly"
        ? getFactTablePopulationSizeConfig(population, unit, PREVIEW_DATE_RANGE)
        : null,
    [previewKind, population, unit],
  );
  // With a threshold, the total is the preview's only query.
  const config = previewKind === "totalOnly" ? sizeConfig : dailyConfig;
  const datasource = getDatasourceById(population.datasource);
  const canRunQueries =
    !!datasource && permissions.canRunMetricQueries(datasource);
  const size = usePopulationSizeEstimate(
    previewKind === "membersPerDayAndTotal" && canRunQueries
      ? sizeConfig
      : null,
  );
  const factTable =
    step?.source.type === "factTable"
      ? getFactTableById(step.source.factTableId)
      : null;

  return (
    <Flex direction="column" gap="4" minWidth="0">
      <Heading as="h2" size="md" mb="0">
        Population Preview
      </Heading>
      {step && !datasource ? (
        <Callout status="error">The Data Source is unavailable.</Callout>
      ) : datasource && !canRunQueries ? (
        <DisabledPreview description="Member counts appear here">
          <PermissionBlocker>
            You don’t have permission to run queries on this Data Source.
          </PermissionBlocker>
        </DisabledPreview>
      ) : (
        <PreviewExplorer
          config={config}
          trackingSource="population-preview"
          emptyDescription="Run the query to see member counts"
          onRun={size.calculate}
          incompleteDescription="Complete the definition to preview members"
          warehouseUnavailableText="The preview will be available when the warehouse is ready"
          renderChart={({ exploration, submittedExploreState }) => {
            // The result on screen is the submitted step's, which a Source change leaves behind.
            const submittedStep =
              submittedExploreState.dataset.type === "population"
                ? getSinglePopulationStep(submittedExploreState.dataset)
                : null;
            if (!submittedStep) return null;
            switch (getPopulationPreviewKind(submittedStep)) {
              case "newMembersPerDay":
                return <NewMembersChart exploration={exploration} />;
              case "totalOnly":
                return <ThresholdMembersTotal exploration={exploration} />;
              case "membersPerDayAndTotal":
                return (
                  <MembersChart
                    exploration={exploration}
                    size={
                      sizeConfig &&
                      isEqual(
                        cleanConfigForSubmission(sizeConfig).dataset,
                        submittedExploreState.dataset,
                      )
                        ? size
                        : SIZE_NOT_CALCULATED
                    }
                  />
                );
            }
          }}
          controls={
            <PreviewUnitSelect
              units={population.userIdTypes}
              value={unit}
              setValue={setSelectedUnit}
              factTable={factTable}
            />
          }
        />
      )}
    </Flex>
  );
}
