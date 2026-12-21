import { Flex } from "@radix-ui/themes";
import Badge from "@/ui/Badge";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";

function Badges({ types }: { types: string[] }) {
  return (
    <Flex as="span" gap="1" wrap="wrap">
      {types.map((t) => (
        <Badge key={t} label={t} color="gray" variant="soft" radius="small" />
      ))}
    </Flex>
  );
}

export default function IdentifierTypeBadges({
  types,
  max = Infinity,
}: {
  types: string[];
  max?: number;
}) {
  if (types.length <= max) return <Badges types={types} />;
  const hidden = types.slice(max);
  return (
    <Flex as="span" gap="1" align="center">
      <Badges types={types.slice(0, max)} />
      <Tooltip content={<Badges types={hidden} />}>
        <Flex as="span" display="inline-flex" tabIndex={0} flexShrink="0">
          <Text size="sm" color="text-mid">
            +{hidden.length}
          </Text>
        </Flex>
      </Tooltip>
    </Flex>
  );
}

export const MAX_SUBHEADER_IDENTIFIER_TYPES = 2;
