import { Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import CopyableCode from "@/components/Settings/CopyableCode";
import { usePhaseKeysEnabled } from "@/hooks/usePhaseKeysEnabled";

// Read-only: GrowthBook generates the key and SDKs send it as `phaseKey`.
export default function PhaseKey({ phaseKey }: { phaseKey?: string }) {
  const enabled = usePhaseKeysEnabled();
  if (!enabled || !phaseKey) return null;
  return (
    <Flex align="center" gap="1">
      <Text size="sm" color="text-low">
        Phase key:
      </Text>
      <Text size="sm">
        <CopyableCode value={phaseKey} muted />
      </Text>
    </Flex>
  );
}
