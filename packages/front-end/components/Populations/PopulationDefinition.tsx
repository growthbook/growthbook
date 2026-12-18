import { Box, Flex, Grid, Separator } from "@radix-ui/themes";
import { date, datetime } from "shared/dates";
import type { ApiPopulation } from "shared/validators";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  getSinglePopulationStep,
  hasPopulationSourceType,
} from "shared/populations";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import useApi from "@/hooks/useApi";
import { useDefinitions } from "@/services/DefinitionsContext";
import { describePopulationStep } from "@/components/Populations/populationUtils";

export default function PopulationDefinition({
  population,
}: {
  population: ApiPopulation;
}) {
  const { getFactTableById } = useDefinitions();
  // TODO: Support multiple steps.
  const step = getSinglePopulationStep(population);
  const factTable =
    step && hasPopulationSourceType(step, "factTable")
      ? getFactTableById(step.source.factTableId)
      : null;
  const experimentId =
    step && hasPopulationSourceType(step, "experimentExposure")
      ? step.source.experimentId
      : null;
  const { data: experimentData } = useApi<{
    experiment: ExperimentInterfaceStringDates;
  }>(`/experiment/${experimentId}`, { shouldRun: () => experimentId !== null });
  const descriptionSegments = step
    ? describePopulationStep({
        step,
        identifierTypes: population.userIdTypes,
        factTable,
        experiment: experimentData?.experiment ?? null,
      })
    : null;

  return (
    <Box>
      <Flex justify="between" align="center" mb="3">
        <Heading as="h2" size="md">
          Definition
        </Heading>
      </Flex>

      {descriptionSegments && (
        <Box mb="4">
          <Text size="sm" overflowWrap="anywhere">
            {descriptionSegments.map((segment, i) =>
              typeof segment === "string" ? (
                segment
              ) : (
                <Link key={i} href={segment.href}>
                  {segment.label}
                </Link>
              ),
            )}
          </Text>
        </Box>
      )}

      <Separator size="4" mb="3" />
      <Grid columns="auto 1fr" gapX="4" gapY="2">
        <Text size="sm" color="text-mid">
          Created
        </Text>
        <Text size="sm" title={datetime(population.dateCreated)}>
          {date(population.dateCreated)}
        </Text>
        <Text size="sm" color="text-mid">
          Last updated
        </Text>
        <Text size="sm" title={datetime(population.dateUpdated)}>
          {date(population.dateUpdated)}
        </Text>
      </Grid>
    </Box>
  );
}
