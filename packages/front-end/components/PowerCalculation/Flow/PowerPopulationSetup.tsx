import { useMemo, useState } from "react";
import { Box, Flex, Grid } from "@radix-ui/themes";
import { useGrowthBook } from "@growthbook/growthbook-react";
import {
  expandMetricGroups,
  isFactMetric,
  isFactMetricJoinable,
  isMetricJoinable,
  quantileMetricType,
} from "shared/experiments";
import {
  POWER_CALCULATION_LOOKBACK_WEEKS,
  resolvePowerPopulation,
} from "shared/power";
import {
  exposureQueryFiltersByExperiment,
  findExperimentExposureQuery,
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
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Drawer from "@/ui/Drawer";
import RadioGroup from "@/ui/RadioGroup";
import { Select, SelectItem } from "@/ui/Select";
import Text from "@/ui/Text";
import PopulationSentence from "./PopulationSentence";
import styles from "./PowerFlow.module.scss";

// Populations cannot read from assignment queries yet, so those stay separate.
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
  unsavedCount = 0,
  run,
  close,
}: {
  experiment: ExperimentInterfaceStringDates;
  initialPopulation?: PowerCalculationPopulation;
  // Staged edits on the page that Run saves first.
  unsavedCount?: number;
  run: (population: PowerCalculationPopulation) => Promise<void>;
  close: () => void;
}) {
  const {
    metricGroups,
    getDatasourceById,
    getExperimentMetricById,
    getFactTableById,
  } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const { experiments } = useExperiments(experiment.project, false, "standard");

  const datasource = getDatasourceById(experiment.datasource);
  const canRunQueries =
    !!datasource && permissionsUtil.canRunPopulationDataQueries(datasource);

  const [choice, setChoice] = useState<PopulationChoice>(
    initialChoice(initialPopulation),
  );
  const [error, setError] = useState<string | null>(null);

  // Unusable ones are listed but disabled, by the same check the server runs.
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
  // A query that filters on {{experimentId}} has users only when run for one
  // experiment, so on its own it is not a population.
  const exposureQueryNeedsExperiment =
    !!exposureQuery && exposureQueryFiltersByExperiment(exposureQuery);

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
  const initialTrackingKey =
    initialPopulation?.type === "exposureQuery"
      ? initialPopulation.trackingKey
      : undefined;
  // Null until the user picks one; the saved past experiment is matched by
  // tracking key against the experiment list, which can load after this
  // mounts.
  const [pickedPastExperimentId, setPastExperimentId] = useState<string | null>(
    null,
  );
  const pastExperimentId =
    pickedPastExperimentId ??
    (initialTrackingKey
      ? (experiments.find((e) => e.trackingKey === initialTrackingKey)?.id ??
        "")
      : "");
  const pastExperiment = pastExperiments.find((e) => e.id === pastExperimentId);
  const pastExposureQuery = exposureQueries.find(
    (q) => q.id === pastExperiment?.exposureQueryId,
  );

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
  // What the experiment itself is analysed by. The population may be
  // measured per another identifier type, so this is only the default.
  const experimentIdType =
    resolveAnalysisIdentifierType(
      findExperimentExposureQuery(datasource, experiment) ?? undefined,
      experiment.exposureQueryIdentifierType,
    ) || "";
  const userIdType = identifierTypes.includes(chosenIdType)
    ? chosenIdType
    : identifierTypes.includes(experimentIdType)
      ? experimentIdType
      : (identifierTypes[0] ?? "");
  const identifierDiffers =
    !!userIdType && !!experimentIdType && userIdType !== experimentIdType;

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
      if (!exposureQuery || exposureQueryNeedsExperiment) return null;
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
  // Each metric is counted per unit of the chosen identifier type, so it
  // must have that type or reach it through an identifier join. The server
  // makes the same check.
  const unjoinableMetrics = userIdType
    ? goalMetrics.filter(
        (m) =>
          quantileMetricType(m) === "" &&
          !(isFactMetric(m)
            ? isFactMetricJoinable(
                m,
                userIdType,
                getFactTableById,
                datasource?.settings,
              )
            : isMetricJoinable(
                m.userIdTypes ?? [],
                userIdType,
                datasource?.settings,
              )),
      )
    : [];

  return (
    <>
      <Drawer.Body>
        {!canRunQueries ? (
          <Callout status="warning" mb="4">
            Running the analysis needs permission to run queries on{" "}
            {datasource
              ? `the ${datasource.name} Data Source`
              : "a Data Source"}
            . Ask an admin for the <strong>runQueries</strong> permission, or
            have someone with it run the analysis.
          </Callout>
        ) : null}
        <Grid columns={{ initial: "1", md: "3fr 2fr" }} gap="6">
          <Flex direction="column" gap="4">
            <Text color="text-mid">
              Pick the population that best represents the users this experiment
              will reach. Its traffic and metric values are measured over the
              last {POWER_CALCULATION_LOOKBACK_WEEKS} weeks.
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
                  <SelectItem
                    key={q.id}
                    value={q.id}
                    disabled={exposureQueryFiltersByExperiment(q)}
                  >
                    {exposureQueryFiltersByExperiment(q)
                      ? `${q.name} (filters by experiment)`
                      : q.name}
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
            {choice === "exposureQuery" && exposureQueryNeedsExperiment ? (
              <Callout status="info">
                This assignment query filters by experiment, so it only has
                users when it is run for one. Choose{" "}
                <strong>Past experiment</strong> to use the users of an
                experiment that ran on it.
              </Callout>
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
            {unjoinableMetrics.length ? (
              <HelperText status="error">
                {unjoinableMetrics.map((m) => m.name).join(", ")} cannot be
                measured per {userIdType}. Choose another identifier type, or
                add an identifier join for it to the Data Source.
              </HelperText>
            ) : identifierDiffers ? (
              <HelperText status="warning">
                This experiment assigns by {experimentIdType}. Traffic and
                metric values will be measured per {userIdType}, so the estimate
                may not match the experiment.
              </HelperText>
            ) : null}
          </Flex>

          <Box px="4" py="4" className={styles.shadedPanel}>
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
                  Last {POWER_CALCULATION_LOOKBACK_WEEKS} weeks of traffic and
                  metric variance
                </Text>
              </Box>
              <Text color="text-mid" size="sm">
                Only running the analysis queries your warehouse.
              </Text>
            </Flex>
          </Box>
        </Grid>
        {error ? (
          <Callout status="error" mt="3">
            {error}
          </Callout>
        ) : null}
      </Drawer.Body>
      <Drawer.Footer justify="between">
        <Box>
          {unsavedCount ? (
            <Text size="sm" color="text-mid">
              Saves {unsavedCount} unsaved{" "}
              {unsavedCount === 1 ? "change" : "changes"} to the experiment,
              then runs the analysis.
            </Text>
          ) : null}
        </Box>
        <Flex gap="3" align="center">
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={
              !population || !canRunQueries || unjoinableMetrics.length > 0
            }
            setError={setError}
            onClick={async () => {
              setError(null);
              if (population) await run(population);
            }}
          >
            {unsavedCount ? "Save and run analysis" : "Run analysis"}
          </Button>
        </Flex>
      </Drawer.Footer>
    </>
  );
}
