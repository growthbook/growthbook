import { Flex } from "@radix-ui/themes";
import Badge from "@/ui/Badge";
import Tooltip from "@/ui/Tooltip";

function Badges({ types, explain }: { types: string[]; explain: boolean }) {
  return (
    <Flex as="span" gap="1" wrap="wrap">
      {types.map((t) => (
        <Tooltip key={t} content="Identifier type" enabled={explain}>
          <Badge
            label={t}
            color="gray"
            variant="soft"
            radius="small"
            tabIndex={explain ? 0 : undefined}
          />
        </Tooltip>
      ))}
    </Flex>
  );
}

export default function IdentifierTypeBadges({
  types,
  max = Infinity,
  explain = false,
}: {
  types: string[];
  max?: number;
  // Says what the badges are, where no column header does
  explain?: boolean;
}) {
  if (types.length <= max) return <Badges types={types} explain={explain} />;
  const hidden = types.slice(max);
  return (
    <Flex as="span" gap="1" align="center">
      <Badges types={types.slice(0, max)} explain={explain} />
      <Tooltip content={hidden.join(", ")}>
        <Badge
          label={`+${hidden.length}`}
          color="gray"
          variant="outline"
          radius="small"
          tabIndex={0}
        />
      </Tooltip>
    </Flex>
  );
}

export const MAX_SUBHEADER_IDENTIFIER_TYPES = 2;
