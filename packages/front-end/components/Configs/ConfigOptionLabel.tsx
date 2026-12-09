import { Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";

// A Config in a picker's menu: its name, with its key beneath when that
// differs, indented by its depth in the lineage. Once picked, the name alone.
export default function ConfigOptionLabel({
  name,
  configKey,
  depth = 0,
  inMenu = true,
}: {
  name: string;
  configKey: string;
  depth?: number;
  inMenu?: boolean;
}) {
  if (!inMenu) return <span>{name}</span>;
  return (
    <Flex
      as="span"
      direction="column"
      style={depth ? { paddingLeft: depth * 16 } : undefined}
    >
      <span>{name}</span>
      {configKey !== name ? (
        <Text size="sm" color="text-low">
          {configKey}
        </Text>
      ) : null}
    </Flex>
  );
}
