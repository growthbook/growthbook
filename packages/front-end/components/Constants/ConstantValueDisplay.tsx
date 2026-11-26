import { Box, Flex } from "@radix-ui/themes";
import { ConstantInterface } from "shared/types/constant";
import ValueDisplay from "@/components/Features/ValueDisplay";
import Text from "@/ui/Text";

// Renders a constant value with the same formatter as feature flag values
// (JSON syntax highlighting, overflow-truncated with copy + fullscreen). Shows
// "(empty)" for an empty value so an intentional empty reads as such rather than
// looking like a render bug.
export default function ConstantValueDisplay({
  value,
  type,
}: {
  value: string | undefined;
  type: ConstantInterface["type"];
}) {
  if (!value) {
    return (
      <Text color="text-low">
        <em>(empty)</em>
      </Text>
    );
  }
  return (
    <ValueDisplay
      value={value}
      type={type === "string" ? "string" : "json"}
      full
      showFullscreenButton
      fullscreenHeader="Constant Value"
    />
  );
}

// Each environment's override, under its name.
export function ConstantEnvironmentValues({
  values,
  type,
}: {
  values: [string, string][];
  type: ConstantInterface["type"];
}) {
  return (
    <Flex direction="column" gap="4">
      {values.map(([env, value]) => (
        <Box key={env}>
          <Text as="div" size="sm" weight="medium" color="text-mid" mb="1">
            {env}
          </Text>
          <ConstantValueDisplay value={value} type={type} />
        </Box>
      ))}
    </Flex>
  );
}
