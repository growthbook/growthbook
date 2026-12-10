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
  "metricIdFilter" | "expandAll" | "hideGroupHeader"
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
        <Checkbox
          value={showAllValues}
          setValue={setShowAllValues}
          label="Show all values"
        />
      </Flex>
      <FindingsResults
        {...props}
        metricIdFilter={metric.id}
        expandAll={showAllValues}
        hideGroupHeader
      />
    </Box>
  );
}
