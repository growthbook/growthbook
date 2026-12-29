import { useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { ApiPopulation, ProductAnalyticsExploration } from "shared/validators";
import {
  getSinglePopulationStep,
  hasPopulationSourceType,
} from "shared/populations";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import DailyBarChart from "@/components/QueryPreview/DailyBarChart";
import PreviewHeadline from "@/components/QueryPreview/PreviewHeadline";
import PreviewExplorer, {
  DisabledPreview,
} from "@/enterprise/components/ProductAnalytics/PreviewExplorer";
import PreviewUnitSelect from "@/components/QueryPreview/PreviewUnitSelect";
import {
  usePreviewDateRange,
  formatPreviewHeadline,
} from "@/components/QueryPreview/previewUtils";
import {
  getPopulationMemberCounts,
  getPopulationPreviewConfig,
} from "@/components/Populations/populationUtils";
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import PermissionBlocker from "@/ui/PermissionBlocker";
import Text from "@/ui/Text";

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
  hasAggregateFilter,
}: {
  exploration: ProductAnalyticsExploration;
  hasAggregateFilter: boolean;
}) {
  const chart = getPopulationMemberCounts(exploration);
  const average = chart.dailyValues.length
    ? chart.total / chart.dailyValues.length
    : null;
  return (
    <>
      <Box minWidth="0">
        <Text as="div" color="text-mid">
          Average members per day
        </Text>
        <PreviewHeadline
          value={average === null ? "—" : formatPreviewHeadline(average)}
          title={average?.toLocaleString()}
        />
        <Text size="sm" color="text-mid">
          Distinct members per day. A member can appear on multiple days.
          {hasAggregateFilter && " Thresholds apply per day."}
        </Text>
      </Box>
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

export default function PopulationPreview({
  population,
  assignmentQueryUnavailable = false,
}: {
  population: Pick<ApiPopulation, "datasource" | "userIdTypes" | "steps">;
  /** A run returns the assignment query's SQL, so it can't be previewed. */
  assignmentQueryUnavailable?: boolean;
}) {
  const { getDatasourceById, getFactTableById } = useDefinitions();
  const permissions = usePermissionsUtil();
  const [selectedUnit, setSelectedUnit] = useState<string | null>(null);
  const unit =
    selectedUnit && population.userIdTypes.includes(selectedUnit)
      ? selectedUnit
      : population.userIdTypes[0];
  const dateRange = usePreviewDateRange();
  const isDefinitionComplete = population.steps.length > 0;
  const config = useMemo(
    () =>
      isDefinitionComplete
        ? getPopulationPreviewConfig(population, unit, dateRange)
        : null,
    [isDefinitionComplete, population, unit, dateRange],
  );
  const datasource = getDatasourceById(population.datasource);
  const step = getSinglePopulationStep(population);
  const factTable =
    step?.source.type === "factTable"
      ? getFactTableById(step.source.factTableId)
      : null;

  return (
    <Flex direction="column" gap="4" minWidth="0">
      <Heading as="h2" size="md" mb="0">
        Population Preview
      </Heading>
      {isDefinitionComplete && !datasource ? (
        <Callout status="error">The Data Source is unavailable.</Callout>
      ) : datasource && !permissions.canRunMetricQueries(datasource) ? (
        <DisabledPreview description="Daily member counts for the last 7 complete days appear here">
          <PermissionBlocker>
            You don’t have permission to run queries on this Data Source.
          </PermissionBlocker>
        </DisabledPreview>
      ) : assignmentQueryUnavailable ? (
        <DisabledPreview description="Daily member counts for the last 7 complete days appear here">
          <HelperText status="info" size="sm">
            Members can&apos;t be previewed while the experiment&apos;s
            assignment query is unavailable.
          </HelperText>
        </DisabledPreview>
      ) : (
        <PreviewExplorer
          config={config}
          trackingSource="population-preview"
          emptyDescription="Run the query to see daily member counts"
          incompleteDescription="Complete the definition to preview members"
          warehouseUnavailableText="The preview will be available when the warehouse is ready"
          renderChart={({ exploration, submittedExploreState }) => {
            // The result on screen is the submitted step's, which a Source change leaves behind.
            const submittedStep =
              submittedExploreState.dataset.type === "population"
                ? getSinglePopulationStep(submittedExploreState.dataset)
                : null;
            return submittedStep &&
              hasPopulationSourceType(submittedStep, "experimentExposure") ? (
              <NewMembersChart exploration={exploration} />
            ) : (
              <MembersChart
                exploration={exploration}
                hasAggregateFilter={
                  !!submittedStep &&
                  hasPopulationSourceType(submittedStep, "factTable") &&
                  !!submittedStep.aggregateFilter
                }
              />
            );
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
