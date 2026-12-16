import { Box, Flex, Text } from "@radix-ui/themes";
import VariationLabel, { VariationLabelGroup } from "./VariationLabel";

export default function VariationLabelStories() {
  return (
    <Flex direction="column" gap="4">
      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Sizes
        </Text>
        <Flex direction="column" gap="2">
          {(["sm", "md", "lg"] as const).map((size) => (
            <Flex key={size} gap="2" align="center">
              <Text size="1" style={{ width: 64, color: "var(--gray-9)" }}>
                {size}
              </Text>
              <VariationLabel number={1} name="Variation 1" size={size} />
            </Flex>
          ))}
        </Flex>
      </Flex>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Weights
        </Text>
        <Flex direction="column" gap="2">
          {(["regular", "medium", "semibold"] as const).map((weight) => (
            <Flex key={weight} gap="2" align="center">
              <Text size="1" style={{ width: 64, color: "var(--gray-9)" }}>
                {weight}
              </Text>
              <VariationLabel number={1} name="Variation 1" weight={weight} />
            </Flex>
          ))}
        </Flex>
      </Flex>

      <VariationLabelGroup>
        <Flex direction="column" gap="2">
          <Text size="2" weight="bold">
            Repeated labels at different widths
          </Text>
          {["240px", "96px", "40px"].map((width) => (
            <Flex key={width} gap="3">
              {[0, 1].map((index) => (
                <Box key={index} width={width} minWidth="0">
                  <VariationLabel
                    number={1}
                    name="Treatment with a long name"
                  />
                </Box>
              ))}
            </Flex>
          ))}
        </Flex>
      </VariationLabelGroup>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Variations
        </Text>
        <Flex direction="column" gap="2">
          <VariationLabel number={0} name="Control" />
          <VariationLabel number={1} name="Variation 1" />
          <VariationLabel number={2} name="Variation 2" />
          <VariationLabel number={3} name="Variation 3" />
        </Flex>
      </Flex>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Truncation (ellipsis; fadeOverflow)
        </Text>
        <Flex direction="column" gap="2">
          {(["sm", "md", "lg"] as const).map((size) => (
            <Flex key={size} gap="2" align="center">
              <Text size="1" style={{ width: 64, color: "var(--gray-9)" }}>
                {size}
              </Text>
              {[false, true].map((fadeOverflow) => (
                <Box
                  key={String(fadeOverflow)}
                  width="120px"
                  p="2"
                  style={{ border: "1px solid var(--gray-6)" }}
                >
                  <VariationLabel
                    number={1}
                    name="A very long variation name that should truncate"
                    size={size}
                    fadeOverflow={fadeOverflow}
                  />
                </Box>
              ))}
            </Flex>
          ))}
        </Flex>
      </Flex>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Names hidden when available width is too narrow
        </Text>
        <Flex direction="column" gap="2">
          <Flex gap="2" align="center">
            <Text size="1" style={{ width: 64, color: "var(--gray-9)" }}>
              Name hidden
            </Text>
            <Box
              width="60px"
              p="2"
              style={{ border: "1px solid var(--gray-6)" }}
            >
              <VariationLabel
                number={1}
                name="A very long variation name that should truncate"
              />
            </Box>
          </Flex>
          <Flex gap="2" align="center">
            <Text size="1" style={{ width: 64, color: "var(--gray-9)" }}>
              Name shown
            </Text>
            <Box
              width="60px"
              p="2"
              style={{ border: "1px solid var(--gray-6)" }}
            >
              <VariationLabel number={1} name="v1" />
            </Box>
          </Flex>
        </Flex>
      </Flex>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Resizable (drag the right edge)
        </Text>
        <Box
          p="2"
          style={{
            width: 280,
            minWidth: 28,
            maxWidth: "100%",
            resize: "horizontal",
            overflow: "auto",
            border: "1px solid var(--gray-6)",
          }}
        >
          <VariationLabel
            number={2}
            name="A very long variation name that should truncate"
          />
        </Box>
      </Flex>
    </Flex>
  );
}
