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
  ...props
}: Omit<
  FindingsResultsProps,
  | "metricIdFilter"
  | "expandAll"
  | "hideGroupHeader"
  | "enableDrilldown"
  | "noStickyHeader"
  | "hideMetricColumn"
  | "showIntro"
> & {
  metric: ExperimentMetricDefinition;
}) {
  const [showAllValues, setShowAllValues] = useState(false);

  return (
    // mt matches the Slices and Stats Adjustments tabs, which set their own.
    <Box mt="4">
      <Flex align="center" justify="between" gap="4" mb="3">
        <Text color="text-mid">
          Dimension values whose lift on this metric differs most from its
          overall result.
        </Text>
        <Checkbox
          value={showAllValues}
          setValue={setShowAllValues}
          label="Show all values"
          align="center"
        />
      </Flex>
      <FindingsResults
        {...props}
        metricIdFilter={metric.id}
        expandAll={showAllValues}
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
