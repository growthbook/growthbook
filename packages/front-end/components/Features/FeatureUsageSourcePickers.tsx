import { Box, Flex } from "@radix-ui/themes";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import useFeatureUsageSource from "./useFeatureUsageSource";
import FeatureUsageEnvironmentPicker from "./FeatureUsageEnvironmentPicker";

/** The environments a flag's evaluations are read from, and their Data Source. */
export default function FeatureUsageSourcePickers({
  source,
}: {
  source: ReturnType<typeof useFeatureUsageSource>;
}) {
  const { datasource, canFilterEnvironments, missingEnvironments } = source;
  if (!datasource) return null;

  return (
    <Box mb="3">
      <Flex gap="3" align="center" wrap="wrap">
        {canFilterEnvironments && (
          <FeatureUsageEnvironmentPicker source={source} size="md" />
        )}
        <Text size="sm" color="text-mid">
          From {datasource.name}
        </Text>
      </Flex>
      {missingEnvironments && (
        <Callout
          status="info"
          size="sm"
          mt="2"
          action={
            <Link href={`/datasources/${datasource.id}`}>Set environments</Link>
          }
        >
          {datasource.name} has no environments set, so it holds every
          environment no other Data Source lists.
        </Callout>
      )}
    </Box>
  );
}
