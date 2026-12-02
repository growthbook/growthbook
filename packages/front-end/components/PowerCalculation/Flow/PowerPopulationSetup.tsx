import { useMemo, useState } from "react";
import { Box, Flex, Grid } from "@radix-ui/themes";
import { useGrowthBook } from "@growthbook/growthbook-react";
import { expandMetricGroups, quantileMetricType } from "shared/experiments";
import { resolvePowerPopulation } from "shared/power";
import {
  getExposureQueryIdentifierTypes,
  isProjectListValidForProject,
  resolveAnalysisIdentifierType,
} from "shared/util";
import type { AppFeatures } from "shared/types/app-features";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { PowerCalculationPopulation } from "shared/types/power-calculation";
import { useExperiments } from "@/hooks/useExperiments";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { usePopulations } from "@/hooks/usePopulations";
import { useDefinitions } from "@/services/DefinitionsContext";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Drawer from "@/ui/Drawer";
import RadioGroup from "@/ui/RadioGroup";
import { Select, SelectItem } from "@/ui/Select";
import Text from "@/ui/Text";
import PopulationSentence from "./PopulationSentence";

// A saved Population covers fact tables. Populations cannot read from
// assignment queries yet, so those stay as their own choices; "past
// experiment" is an assignment query limited to one tracking key.
type PopulationChoice = "population" | "exposureQuery" | "pastExperiment";

function initialChoice(
  population: PowerCalculationPopulation | undefined,
): PopulationChoice {
  if (population?.type === "exposureQuery") {
    return population.trackingKey ? "pastExperiment" : "exposureQuery";
  }
  return "population";
}

export default function PowerPopulationSetup({
  experiment,
  initialPopulation,
  run,
  close,
}: {
  experiment: ExperimentInterfaceStringDates;
  // The population of the calculation being replaced, if there is one.
  initialPopulation?: PowerCalculationPopulation;
  run: (population: PowerCalculationPopulation) => Promise<void>;
  close: () => void;
}) {
  const { metricGroups, getDatasourceById, getExperimentMetricById } =
    useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const { experiments } = useExperiments(experiment.project, false, "standard");

  const datasource = getDatasourceById(experiment.datasource);
  const canRunQueries =
    !!datasource && permissionsUtil.canRunPopulationDataQueries(datasource);

  const [choice, setChoice] = useState<PopulationChoice>(
    initialChoice(initialPopulation),
  );
  const [error, setError] = useState<string | null>(null);

  // Saved Populations on the experiment's Data Source and in its Project.
  // One that cannot be used (say, it has a threshold) is listed but disabled,
  // with the reason, by the same check the server runs.
  const gb = useGrowthBook<AppFeatures>();
  const {
    populations,
    loading: populationsLoading,
    error: populationsError,
    mutate: retryPopulations,
  } = usePopulations();
  const populationOptions = useMemo(
    () =>
      populations
        .filter(
          (p) =>
            p.datasource === experiment.datasource &&
            isProjectListValidForProject(p.projects, experiment.project),
        )
        .map((p) => {
          const resolved = resolvePowerPopulation(p, {
            datasource: experiment.datasource,
            userIdType: p.userIdTypes[0] ?? "",
          });
          return {
            population: p,
            problem: resolved.ok ? null : resolved.violations[0],
          };
        }),
    [populations, experiment.datasource, experiment.project],
  );
  const [populationId, setPopulationId] = useState(
    initialPopulation?.type === "population"
      ? initialPopulation.populationId
      : "",
  );
  const savedPopulation = populationOptions.find(
    (o) => o.population.id === populationId && !o.problem,
  )?.population;

  // Assignment query
  const exposureQueries = useMemo(
    () => datasource?.settings?.queries?.exposure ?? [],
    [datasource],
  );
  const [exposureQueryId, setExposureQueryId] = useState(
    initialPopulation?.type === "exposureQuery" &&
      !initialPopulation.trackingKey
      ? initialPopulation.exposureQueryId
      : experiment.exposureQueryId || "",
  );
  const exposureQuery = exposureQueries.find((q) => q.id === exposureQueryId);

  // Past experiment: one that has run on this Data Source with a query that
  // still exists.
  const pastExperiments = useMemo(
    () =>
      experiments.filter(
        (e) =>
          e.id !== experiment.id &&
          e.status !== "draft" &&
          e.datasource === experiment.datasource &&
          exposureQueries.some((q) => q.id === e.exposureQueryId),
      ),
    [experiments, experiment.id, experiment.datasource, exposureQueries],
  );
  const [pastExperimentId, setPastExperimentId] = useState(
    () =>
      (initialPopulation?.type === "exposureQuery" &&
      initialPopulation.trackingKey
        ? experiments.find(
            (e) => e.trackingKey === initialPopulation.trackingKey,
          )?.id
        : "") ?? "",
  );
  const pastExperiment = pastExperiments.find((e) => e.id === pastExperimentId);
  const pastExposureQuery = exposureQueries.find(
    (q) => q.id === pastExperiment?.exposureQueryId,
  );

  // Identifier type, chosen from what the selected source offers.
  const identifierTypes =
    choice === "population"
      ? (savedPopulation?.userIdTypes ?? [])
      : choice === "exposureQuery"
        ? exposureQuery
          ? getExposureQueryIdentifierTypes(exposureQuery)
          : []
        : pastExposureQuery
          ? [
              resolveAnalysisIdentifierType(
                pastExposureQuery,
                pastExperiment?.exposureQueryIdentifierType,
              ),
            ]
          : [];
  const [chosenIdType, setChosenIdType] = useState(
    initialPopulation && "userIdType" in initialPopulation
      ? initialPopulation.userIdType
      : "",
  );
  const userIdType = identifierTypes.includes(chosenIdType)
    ? chosenIdType
    : (identifierTypes[0] ?? "");

  const population: PowerCalculationPopulation | null = (() => {
    if (!userIdType) return null;
    if (choice === "population") {
      if (!savedPopulation) return null;
      return {
        type: "population",
        populationId: savedPopulation.id,
        userIdType,
      };
    }
    if (choice === "exposureQuery") {
      if (!exposureQuery) return null;
      return {
        type: "exposureQuery",
        exposureQueryId: exposureQuery.id,
        userIdType,
      };
    }
    if (!pastExperiment || !pastExposureQuery) return null;
    return {
      type: "exposureQuery",
      exposureQueryId: pastExposureQuery.id,
      userIdType,
      trackingKey: pastExperiment.trackingKey,
    };
  })();

  const goalMetrics = useMemo(
    () =>
      Array.from(
        new Set(expandMetricGroups(experiment.goalMetrics, metricGroups)),
      )
        .map((id) => getExperimentMetricById(id))
        .filter((m) => !!m),
    [experiment.goalMetrics, metricGroups, getExperimentMetricById],
  );

  return (
    <>
      <Drawer.Body>
        <Grid columns={{ initial: "1", md: "3fr 2fr" }} gap="6">
          <Flex direction="column" gap="4">
            <Text color="text-mid">
              Pick the population that best represents the users this experiment
              will reach. Its traffic and metric values are measured over the
              last 8 weeks.
            </Text>

            <Box>
              <Text as="div" weight="semibold" mb="2">
                Population type
              </Text>
              <RadioGroup
                value={choice}
                setValue={(v) => setChoice(v as PopulationChoice)}
                options={[
                  {
                    value: "population",
                    label: "Population",
                    description:
                      "Users in a saved Population, defined from a Fact Table",
                  },
                  {
                    value: "exposureQuery",
                    label: "Assignment query",
                    description:
                      "Users who were assigned to any experiment through a query",
                  },
                  {
                    value: "pastExperiment",
                    label: "Past experiment",
                    description: "Users who were assigned to one experiment",
                  },
                ]}
              />
            </Box>

            {choice === "population" ? (
              <Select
                label="Population"
                value={populationsLoading ? undefined : savedPopulation?.id}
                setValue={setPopulationId}
                disabled={populationsLoading || !populationOptions.length}
                placeholder={
                  populationsLoading ? "Loading..." : "Select a Population"
                }
              >
                {populationOptions.map(({ population: p, problem }) => (
                  <SelectItem key={p.id} value={p.id} disabled={!!problem}>
                    {problem
                      ? `${p.name} (${problem.includes("threshold") ? "has a threshold" : "not supported"})`
                      : p.name}
                  </SelectItem>
                ))}
              </Select>
            ) : choice === "exposureQuery" ? (
              <Select
                label="Assignment query"
                value={exposureQuery?.id}
                setValue={setExposureQueryId}
                placeholder="Select an assignment query"
              >
                {exposureQueries.map((q) => (
                  <SelectItem key={q.id} value={q.id}>
                    {q.name}
                  </SelectItem>
                ))}
              </Select>
            ) : (
              <Select
                label="Experiment"
                value={pastExperiment?.id}
                setValue={setPastExperimentId}
                placeholder="Select an experiment"
              >
                {pastExperiments.map((e) => (
                  <SelectItem key={e.id} value={e.id}>
                    {e.name}
                  </SelectItem>
                ))}
              </Select>
            )}

            {choice === "population" && populationsError ? (
              <Callout status="error">
                Unable to load Populations.{" "}
                <Link onClick={() => retryPopulations()}>Try again</Link>
              </Callout>
            ) : null}
            {choice === "population" &&
            !populationsLoading &&
            !populationsError ? (
              <Text color="text-mid">
                {populationOptions.length
                  ? "Need a different group of users? "
                  : "No Populations use this experiment's Data Source yet. "}
                {/* The Populations pages are behind their own flag. */}
                {gb?.isOn("populations") ? (
                  <Link href="/populations" external>
                    Manage Populations
                  </Link>
                ) : null}
              </Text>
            ) : null}
            {choice === "pastExperiment" && !pastExperiments.length ? (
              <Text color="text-mid">
                No other experiment has run on this experiment&apos;s Data
                Source yet.
              </Text>
            ) : null}

            <Select
              label="Identifier type"
              value={userIdType || undefined}
              setValue={setChosenIdType}
              disabled={identifierTypes.length <= 1}
              placeholder="Select an identifier type"
            >
              {identifierTypes.map((id) => (
                <SelectItem key={id} value={id}>
                  {id}
                </SelectItem>
              ))}
            </Select>
          </Flex>

          <Frame
            px="4"
            py="4"
            mb="0"
            noBackground
            style={{ backgroundColor: "var(--gray-a2)", border: "none" }}
          >
            <Flex direction="column" gap="4">
              <Heading as="h3" size="sm">
                What Gets Measured
              </Heading>
              <Box>
                <Text as="div" weight="semibold" mb="1">
                  Population
                </Text>
                {population ? (
                  <PopulationSentence
                    population={population}
                    datasourceId={experiment.datasource}
                  />
                ) : (
                  <Text color="text-mid">Not selected yet</Text>
                )}
              </Box>
              <Box>
                <Text as="div" weight="semibold" mb="1">
                  Goal metrics
                </Text>
                <Flex direction="column" gap="1">
                  {goalMetrics.map((m) => (
                    <Text key={m.id} color="text-high">
                      {m.name}
                      {quantileMetricType(m) !== ""
                        ? " (quantile metrics are not included)"
                        : ""}
                    </Text>
                  ))}
                </Flex>
                <Text as="div" color="text-mid" size="sm" mt="1">
                  These are the experiment&apos;s goal metrics. To change them,
                  edit the experiment.
                </Text>
              </Box>
              <Box>
                <Text as="div" weight="semibold" mb="1">
                  History
                </Text>
                <Text color="text-high">
                  Last 8 weeks of traffic and metric variance
                </Text>
              </Box>
              <Text color="text-mid" size="sm">
                Only running the analysis queries your warehouse.
              </Text>
            </Flex>
          </Frame>
        </Grid>
        {error ? (
          <Text as="div" color="text-mid" mt="3">
            {error}
          </Text>
        ) : null}
      </Drawer.Body>
      <Drawer.Footer>
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={!population || !canRunQueries}
          setError={setError}
          onClick={async () => {
            if (population) await run(population);
          }}
        >
          Run analysis
        </Button>
      </Drawer.Footer>
    </>
  );
}
