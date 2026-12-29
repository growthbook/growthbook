import { useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { ApiPopulation } from "shared/validators";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import PreviewExplorer, {
  DisabledPreview,
} from "@/enterprise/components/ProductAnalytics/PreviewExplorer";
import PreviewUnitSelect from "@/components/QueryPreview/PreviewUnitSelect";
import {
  isSizeQueryOfChart,
  sizeEstimateForDaysOfChart,
} from "@/components/Populations/populationSizeEstimate";
import { getPopulationPreviewPlan } from "@/components/Populations/sources/populationPreview";
import usePopulationSizeEstimate from "@/components/Populations/usePopulationSizeEstimate";
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import PermissionBlocker from "@/ui/PermissionBlocker";

export default function PopulationPreview({
  population,
}: {
  population: Pick<ApiPopulation, "datasource" | "userIdTypes" | "steps">;
}) {
  const { getDatasourceById } = useDefinitions();
  const permissions = usePermissionsUtil();
  const [selectedUnit, setSelectedUnit] = useState<string | null>(null);
  const unit =
    selectedUnit && population.userIdTypes.includes(selectedUnit)
      ? selectedUnit
      : population.userIdTypes[0];
  const unitSelect = {
    units: population.userIdTypes,
    value: unit,
    setValue: setSelectedUnit,
  };
  const plan = useMemo(
    () => getPopulationPreviewPlan(population, unit),
    [population, unit],
  );
  const datasource = getDatasourceById(population.datasource);
  const canRunQueries =
    !!datasource && permissions.canRunMetricQueries(datasource);
  const draftSizeConfig = plan?.sizeConfig ?? null;
  const size = usePopulationSizeEstimate(
    canRunQueries ? draftSizeConfig : null,
  );

  return (
    <Flex direction="column" gap="4" minWidth="0">
      <Heading as="h2" size="md" mb="0">
        Population Preview
      </Heading>
      {plan && !datasource ? (
        <Callout status="error">The Data Source is unavailable.</Callout>
      ) : datasource && !canRunQueries ? (
        <DisabledPreview description="Member counts appear here">
          <PermissionBlocker>
            You don’t have permission to run queries on this Data Source.
          </PermissionBlocker>
        </DisabledPreview>
      ) : (
        <PreviewExplorer
          config={plan?.previewConfig ?? null}
          trackingSource="population-preview"
          emptyDescription="Run the query to see member counts"
          incompleteDescription="Complete the definition to preview members"
          warehouseUnavailableText="The preview will be available when the warehouse is ready"
          onRun={size.calculate}
          renderChart={({ exploration, submittedExploreState }) => {
            const submittedPlan =
              submittedExploreState.dataset.type === "population"
                ? getPopulationPreviewPlan(
                    {
                      datasource: submittedExploreState.datasource,
                      steps: submittedExploreState.dataset.steps,
                    },
                    submittedExploreState.dataset.unit,
                  )
                : null;
            if (!submittedPlan) return null;
            return (
              <submittedPlan.Result
                exploration={exploration}
                size={
                  isSizeQueryOfChart(draftSizeConfig, submittedPlan.sizeConfig)
                    ? sizeEstimateForDaysOfChart(
                        size.estimate,
                        exploration,
                        size.calculating,
                      )
                    : { type: "notCalculated" }
                }
              />
            );
          }}
          controls={
            <Box maxWidth="360px">
              {plan ? (
                plan.renderUnitSelect(unitSelect)
              ) : (
                <PreviewUnitSelect {...unitSelect} factTable={null} />
              )}
            </Box>
          }
        />
      )}
    </Flex>
  );
}
