import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import LoadingSpinner from "@/components/LoadingSpinner";
import Button from "@/ui/Button";
import Text from "@/ui/Text";

// Shown while the population queries run. The only slow step in the flow.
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
        Querying 8 weeks of traffic and metric variance…
      </Text>
      <Text color="text-mid">
        The only slow step. Everything else is arithmetic over what comes back.
      </Text>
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
      {error ? <Text color="text-mid">{error}</Text> : null}
    </Flex>
  );
}
