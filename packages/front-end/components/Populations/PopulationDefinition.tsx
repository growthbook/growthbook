import { Box, Flex, Grid, Separator } from "@radix-ui/themes";
import { date, datetime } from "shared/dates";
import type { ApiPopulation } from "shared/validators";
import {
  getSinglePopulationStep,
  isExperimentExposurePopulationStep,
  isFactTablePopulationStep,
} from "shared/populations";
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { useDefinitions } from "@/services/DefinitionsContext";
import { usePopulationExperiment } from "@/hooks/usePopulationExperiments";
import {
  describeExperimentExposureStep,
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
  const experimentStep =
    step && isExperimentExposurePopulationStep(step) ? step : null;
  const {
    experiment,
    loading: experimentLoading,
    missing: experimentIsMissing,
    failed: experimentFailed,
    retry: retryExperiment,
  } = usePopulationExperiment(experimentStep?.source.experimentId ?? "");

  const getDescriptionSegments = () => {
    if (factTableStep) {
      return describePopulationStep({
        step: factTableStep,
        identifierTypes: population.userIdTypes,
        factTable: getFactTableById(factTableStep.source.factTableId),
      });
    }
    // Without the experiment, its id would show in place of its name.
    if (experimentStep && !experimentLoading && !experimentFailed) {
      return describeExperimentExposureStep({
        step: experimentStep,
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

      {experimentStep && experimentLoading && (
        <Box mb="4">
          <Text size="sm" color="text-mid">
            Loading...
          </Text>
        </Box>
      )}
      {experimentStep && experimentFailed && (
        <Callout status="error" mb="4">
          Unable to load this Population&apos;s experiment.{" "}
          <Link onClick={() => retryExperiment()}>Try again</Link>
        </Callout>
      )}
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
