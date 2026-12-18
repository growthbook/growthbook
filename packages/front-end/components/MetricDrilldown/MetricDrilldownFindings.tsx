import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { ExperimentMetricDefinition } from "shared/experiments";
import Checkbox from "@/ui/Checkbox";
import Text from "@/ui/Text";
import FindingsResults, {
  FindingsResultsProps,
} from "@/components/Experiment/Findings/FindingsResults";

export default function MetricDrilldownFindings({
  metric,
  findingsDimensionId,
  ...props
}: Omit<
  FindingsResultsProps,
  | "metricIdFilter"
  | "expandNonFindings"
  | "hideGroupHeader"
  | "enableDrilldown"
  | "noStickyHeader"
  | "hideMetricColumn"
  | "showIntro"
  | "tableIdPrefix"
  | "dimensionFilter"
> & {
  metric: ExperimentMetricDefinition;
  // The dimension the row that opened this belonged to.
  findingsDimensionId?: string;
}) {
  const [showAllDimensions, setShowAllDimensions] = useState(false);

  return (
    // mt matches the Slices and Stats Adjustments tabs, which set their own.
    <Box mt="4">
      <Flex align="center" justify="between" gap="4" mb="3">
        <Text color="text-mid">
          Every value checked on this metric. Findings are the ones whose lift
          differs most from the overall result.
        </Text>
        {findingsDimensionId && (
          <Checkbox
            value={showAllDimensions}
            setValue={setShowAllDimensions}
            label="Show all dimensions"
            align="center"
          />
        )}
      </Flex>
      <FindingsResults
        {...props}
        metricIdFilter={metric.id}
        tableIdPrefix={`drilldown_${metric.id}_`}
        expandNonFindings
        dimensionFilter={showAllDimensions ? undefined : findingsDimensionId}
        hideGroupHeader
        // The modal body is the scroll container, so the page-offset sticky
        // header would pin mid-table. Every sibling tab opts out the same way.
        noStickyHeader
        // The modal title already names the metric.
        hideMetricColumn
        showIntro={false}
        // This renders inside the drilldown, so a row click has nowhere to go.
        enableDrilldown={false}
      />
    </Box>
  );
}
