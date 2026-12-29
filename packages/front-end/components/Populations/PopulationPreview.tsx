import { useMemo, useState } from "react";
import { isEqual } from "lodash";
import { Flex } from "@radix-ui/themes";
import { ApiPopulation } from "shared/validators";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import PreviewExplorer, {
  DisabledPreview,
} from "@/enterprise/components/ProductAnalytics/PreviewExplorer";
import PreviewUnitSelect from "@/components/QueryPreview/PreviewUnitSelect";
import { cleanConfigForSubmission } from "@/enterprise/components/ProductAnalytics/util";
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
  const { getDatasourceById, getFactTableById } = useDefinitions();
  const permissions = usePermissionsUtil();
  const [selectedUnit, setSelectedUnit] = useState<string | null>(null);
  const unit =
    selectedUnit && population.userIdTypes.includes(selectedUnit)
      ? selectedUnit
      : population.userIdTypes[0];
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
            // The result on screen is the submitted definition's, which an edit leaves behind.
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
            const sizeIsForThisResult =
              !!draftSizeConfig &&
              !!submittedPlan.sizeConfig &&
              isEqual(
                cleanConfigForSubmission(draftSizeConfig).dataset,
                submittedPlan.sizeConfig.dataset,
              );
            return (
              <submittedPlan.Result
                exploration={exploration}
                size={
                  sizeIsForThisResult
                    ? size.estimate
                    : { type: "notCalculated" }
                }
              />
            );
          }}
          controls={
            <PreviewUnitSelect
              units={population.userIdTypes}
              value={unit}
              setValue={setSelectedUnit}
              factTable={
                plan?.unitNamesFactTableId
                  ? getFactTableById(plan.unitNamesFactTableId)
                  : null
              }
            />
          }
        />
      )}
    </Flex>
  );
}
