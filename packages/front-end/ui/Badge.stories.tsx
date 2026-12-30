import { Flex, Text } from "@radix-ui/themes";
import Badge from "./Badge";
import Tooltip from "./Tooltip";

export default function BadgeStories() {
  return (
    <Flex direction="column" gap="4">
      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Colors
        </Text>
        <Flex gap="2" align="center">
          <Badge label="Default" />
          <Badge color="indigo" label="Indigo" />
          <Badge color="cyan" label="Cyan" />
          <Badge color="orange" label="Orange" />
          <Badge color="crimson" label="Crimson" />
        </Flex>
      </Flex>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Variants, Sizes
        </Text>
        <Flex direction="column" gap="2">
          {(["soft", "solid", "outline"] as const).map((variant) => (
            <Flex key={variant} gap="2" align="center">
              <Text size="1" style={{ width: 48, color: "var(--gray-9)" }}>
                {variant}
              </Text>
              <Badge variant={variant} size="xs" label="xs" />
              <Badge variant={variant} size="sm" label="sm" />
              <Badge variant={variant} size="md" label="md" />
              <Badge variant={variant} size="lg" label="lg" />
            </Flex>
          ))}
        </Flex>
      </Flex>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Round
        </Text>
        <Text size="1" style={{ color: "var(--gray-9)" }}>
          A round badge is at least as wide as it is tall, so a count is a
          circle.
        </Text>
        <Flex gap="2" align="center">
          {(["xs", "sm", "md", "lg"] as const).map((size) => (
            <Badge
              key={size}
              radius="full"
              color="gray"
              size={size}
              label="3"
            />
          ))}
          <Badge radius="full" color="gray" label="12" />
          <Badge radius="full" color="gray" count label="7" />
          <Badge radius="full" color="gray" count label="12" />
          <Badge radius="full" color="gray" count label="128" />
          <Badge radius="full" color="gray" label="Draft" />
        </Flex>
      </Flex>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Tooltip trigger
        </Text>
        <Text size="1" style={{ color: "var(--gray-9)" }}>
          Set tabIndex=0 only when the tooltip holds text that isn&apos;t on
          screen, so keyboard users can open it.
        </Text>
        <Flex gap="2" align="center">
          <Tooltip content="Default dashboard for Checkout, Search">
            <Badge label="Default for 2 Projects" tabIndex={0} />
          </Tooltip>
        </Flex>
      </Flex>
    </Flex>
  );
}
