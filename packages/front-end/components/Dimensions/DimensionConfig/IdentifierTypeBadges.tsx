import { Flex } from "@radix-ui/themes";
import Badge from "@/ui/Badge";

export default function IdentifierTypeBadges({ types }: { types: string[] }) {
  return (
    <Flex gap="1" wrap="wrap">
      {types.map((t) => (
        <Badge key={t} label={t} color="gray" variant="soft" radius="small" />
      ))}
    </Flex>
  );
}
