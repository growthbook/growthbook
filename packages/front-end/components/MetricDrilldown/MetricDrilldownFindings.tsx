import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { ExperimentMetricDefinition } from "shared/experiments";
import Switch from "@/ui/Switch";
import Text from "@/ui/Text";
import FindingsResults, {
  FindingsResultsProps,
} from "@/components/Experiment/Findings/FindingsResults";

export default function MetricDrilldownFindings({
  metric,
  ...props
}: Omit<
  FindingsResultsProps,
  "metricIdFilter" | "expandAll" | "hideGroupHeader" | "enableDrilldown"
> & {
  metric: ExperimentMetricDefinition;
}) {
  const [showAllValues, setShowAllValues] = useState(false);

  return (
    <Box>
      <Flex align="center" justify="between" gap="4" mb="3">
        <Text color="text-mid">
          Dimension values whose lift on this metric differs most from its
          overall result.
        </Text>
        <Switch
          value={showAllValues}
          onChange={setShowAllValues}
          label="Show all values"
        />
      </Flex>
      <FindingsResults
        {...props}
        metricIdFilter={metric.id}
        expandAll={showAllValues}
        hideGroupHeader
        // This renders inside the drilldown, so a row click has nowhere to go.
        enableDrilldown={false}
      />
    </Box>
  );
}
