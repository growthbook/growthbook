import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import { POWER_CALCULATION_LOOKBACK_WEEKS } from "shared/power";
import LoadingSpinner from "@/components/LoadingSpinner";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";

export default function PowerRunning({
  cancel,
}: {
  cancel: () => Promise<unknown>;
}) {
  const [error, setError] = useState<string | null>(null);

  return (
    <Flex direction="column" align="center" justify="center" gap="3" py="9">
      <LoadingSpinner />
      <Text size="lg" weight="medium" color="text-high">
        Querying {POWER_CALCULATION_LOOKBACK_WEEKS} weeks of traffic and metric
        variance…
      </Text>
      <Text color="text-mid">This usually takes a minute or two.</Text>
      <Button
        variant="ghost"
        color="red"
        setError={setError}
        onClick={async () => {
          await cancel();
        }}
      >
        Cancel queries
      </Button>
      {error ? <Callout status="error">{error}</Callout> : null}
    </Flex>
  );
}
