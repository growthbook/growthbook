import { Box, Flex, Grid, Separator } from "@radix-ui/themes";
import { date, datetime } from "shared/dates";
import type { ApiPopulation } from "shared/validators";
import {
  getSinglePopulationStep,
  isExperimentExposurePopulationStep,
  isFactTablePopulationStep,
} from "shared/populations";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { useDefinitions } from "@/services/DefinitionsContext";
import { usePopulationExperiment } from "@/hooks/usePopulationExperiments";
import {
  describeExperimentExposureSource,
  describePopulationStep,
} from "@/components/Populations/populationUtils";

export default function PopulationDefinition({
  population,
}: {
  population: ApiPopulation;
}) {
  const { getFactTableById } = useDefinitions();
  // TODO: Support multiple steps.
  const step = getSinglePopulationStep(population);
  const factTableStep = step && isFactTablePopulationStep(step) ? step : null;
  const experimentSource =
    step && isExperimentExposurePopulationStep(step) ? step.source : null;
  const {
    experiment,
    loading: experimentLoading,
    missing: experimentIsMissing,
  } = usePopulationExperiment(experimentSource?.experimentId ?? "");

  const getDescriptionSegments = () => {
    if (factTableStep) {
      return describePopulationStep({
        step: factTableStep,
        identifierTypes: population.userIdTypes,
        factTable: getFactTableById(factTableStep.source.factTableId),
      });
    }
    // Wait for the experiment, so its id doesn't show in place of its name.
    if (experimentSource && !experimentLoading) {
      return describeExperimentExposureSource({
        source: experimentSource,
        experiment,
      });
    }
    return null;
  };
  const descriptionSegments = getDescriptionSegments();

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
          {experimentIsMissing && (
            <HelperText status="warning" mt="2">
              This experiment was deleted or you don&apos;t have access to it.
            </HelperText>
          )}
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
