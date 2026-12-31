import { Flex } from "@radix-ui/themes";
import { PiArrowLeft } from "react-icons/pi";
import Link from "@/ui/Link";
import Text from "@/ui/Text";

export function BackLink({ onClick }: { onClick: () => void }) {
  return (
    <Link onClick={onClick}>
      <Flex align="center" gap="1">
        <PiArrowLeft />
        Back
      </Flex>
    </Link>
  );
}

export function ResetAllLink({ onClick }: { onClick: (() => void) | null }) {
  return onClick ? (
    <Link size="sm" onClick={onClick}>
      Reset all
    </Link>
  ) : (
    <Text size="sm" color="text-disabled">
      Reset all
    </Text>
  );
}
