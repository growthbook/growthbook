import { Box, Flex } from "@radix-ui/themes";
import { DimensionInterface } from "shared/types/dimension";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import { getDimensionDisplayName } from "@/components/Dimensions/DimensionChooser";

export default function FindingsEmptyState({
  dimensionIds,
  dimensions,
}: {
  dimensionIds: string[];
  dimensions: DimensionInterface[];
}) {
  const resolve = (id: string) => dimensions.find((d) => d.id === id)?.name;
  const names = dimensionIds
    .map((id) => getDimensionDisplayName(id, resolve))
    .filter((name) => name && name !== "None");

  return (
    <Flex direction="column" align="center" gap="2" py="7" px="4">
      <Heading as="h3" size="md" mb="0">
        No Findings
      </Heading>
      <Box maxWidth="460px">
        <Text color="text-mid" align="center">
          No dimension value differs enough from the overall result on any
          metric.
        </Text>
      </Box>
      {names.length > 0 && (
        <Text size="sm" color="text-low">
          Dimensions checked: {names.join(", ")}
        </Text>
      )}
    </Flex>
  );
}
