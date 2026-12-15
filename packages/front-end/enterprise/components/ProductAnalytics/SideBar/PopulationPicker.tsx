import React, { useMemo, useState } from "react";
import { omit } from "lodash";
import { Box } from "@radix-ui/themes";
import { useGrowthBook } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import {
  isSavedExplorationPopulation,
  type ExperimentExposurePopulationSource,
  type ExplorationPopulation,
  type MetricValue,
} from "shared/validators";
import { isExperimentExposurePopulationStep } from "shared/populations";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";
import Callout from "@/ui/Callout";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import Link from "@/ui/Link";
import {
  Select,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
} from "@/ui/Select";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  getMetricChartExperimentPopulationViolations,
  getExperimentPopulationIdentifierTypes,
  getMetricChartPopulationViolations,
  getPopulationFactTableId,
  experimentFitsPopulationChart,
  hasLoadedMetric,
  metricsCanTakeExperimentPopulation,
  populationFitsMetricChart,
  setMetricValuesUnit,
} from "@/enterprise/components/ProductAnalytics/metricMixing";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import { usePopulations } from "@/hooks/usePopulations";
import { useExperiments } from "@/hooks/useExperiments";
import useApi from "@/hooks/useApi";
import { ApiCallError } from "@/services/apiCallError";
import ExperimentPopulationFields from "./ExperimentPopulationFields";

// Radix Select items can't use an empty string, so "no Population" needs a key.
const NO_POPULATION = "__none__";
// An ad-hoc population of an experiment's users, defined on the chart itself.
const EXPERIMENT_POPULATION = "__experiment__";

// What the select shows for the applied population.
function getPopulationKey(population: ExplorationPopulation): string {
  return isSavedExplorationPopulation(population)
    ? population.populationId
    : EXPERIMENT_POPULATION;
}

/**
 * Picks the saved Population a metric chart is limited to, with the messages
 * that explain why one can't be used. A population can be picked before any
 * metric. Once metrics are chosen, renders nothing unless they can take a
 * Population or one is already set.
 */
export default function PopulationPicker({
  unit,
  unitOptions,
}: {
  /**
   * The chart's identifier type; a Population counts members by it. Null
   * before any metric is chosen, when the Population picked supplies one.
   */
  unit: string | null;
  /** The identifier types the chart's metrics can all be counted by. */
  unitOptions: string[];
}) {
  const { draftExploreState, setDraftExploreState } = useExplorerContext();
  const { factTables, getFactMetricById, getDatasourceById, project } =
    useDefinitions();
  const gb = useGrowthBook<AppFeatures>();
  const populationsEnabled = !!gb?.isOn("populations");

  const values: MetricValue[] =
    draftExploreState.dataset?.type === "metric"
      ? draftExploreState.dataset.values
      : [];
  const population =
    draftExploreState.dataset?.type === "metric"
      ? draftExploreState.dataset.population
      : undefined;
  const hasPopulation = population !== undefined;
  const populationKey = population ? getPopulationKey(population) : null;
  const savedPopulationId =
    population && isSavedExplorationPopulation(population)
      ? population.populationId
      : null;
  const experimentStep =
    population && !isSavedExplorationPopulation(population)
      ? (population.steps.find(isExperimentExposurePopulationStep) ?? null)
      : null;

  // Unfiltered, so a chart's Population still resolves when it belongs to
  // another Project; the options are filtered to the current Project below.
  // Also fetched with the flag off while one is applied, so the select can
  // still name it.
  const {
    populations,
    loading: populationsLoading,
    error: populationsError,
    mutate: retryPopulations,
  } = usePopulations(undefined, {
    enabled: populationsEnabled || hasPopulation,
  });
  // The Population this picker applied while removing the chart's Group By
  // rows. The callout shows only while that Population is still applied.
  const [removedGroupByFor, setRemovedGroupByFor] = useState<string | null>(
    null,
  );
  // Another exploration, or another Population, isn't the one Group By was
  // removed for, so forget it.
  if (removedGroupByFor !== null && removedGroupByFor !== populationKey) {
    setRemovedGroupByFor(null);
  }

  // Only offer Populations that read from the metrics' shared Fact Table.
  const populationFactTableId = getPopulationFactTableId(
    values,
    getFactMetricById,
  );
  const savedPopulation =
    savedPopulationId !== null
      ? (populations.find((p) => p.id === savedPopulationId) ?? null)
      : null;
  const canTakeExperimentPopulation = metricsCanTakeExperimentPopulation(
    values,
    getFactMetricById,
  );
  // Before a metric is chosen, nothing limits which population fits.
  const noMetrics = !hasLoadedMetric(values, getFactMetricById);
  const datasource = getDatasourceById(draftExploreState.datasource);
  const experimentUnits = getExperimentPopulationIdentifierTypes(datasource);
  // Fetched up front so the option can say when no experiment fits, rather
  // than after it's picked.
  const {
    experiments: listedExperiments,
    loading: experimentsListLoading,
    error: experimentsError,
    mutateExperiments,
  } = useExperiments(project, false, "standard", {
    enabled: populationsEnabled || experimentStep !== null,
  });
  // The list leaves out archived experiments and other Projects, so a chart's
  // experiment that isn't in it is fetched on its own.
  const appliedExperimentId = experimentStep?.source.experimentId ?? "";
  const appliedIsUnlisted =
    !!appliedExperimentId &&
    !experimentsListLoading &&
    !experimentsError &&
    !listedExperiments.some((e) => e.id === appliedExperimentId);
  const {
    data: appliedExperimentData,
    error: appliedExperimentError,
    mutate: retryAppliedExperiment,
  } = useApi<{ experiment: ExperimentInterfaceStringDates }>(
    `/experiment/${appliedExperimentId}`,
    { shouldRun: () => appliedIsUnlisted },
  );
  // A 404 means the experiment was deleted or can't be read, which the fields
  // explain. Anything else is a failed request that can be retried.
  const appliedExperimentFailed =
    appliedIsUnlisted &&
    !!appliedExperimentError &&
    !(
      appliedExperimentError instanceof ApiCallError &&
      appliedExperimentError.status === 404
    );
  const appliedExperiment = appliedIsUnlisted
    ? (appliedExperimentData?.experiment ?? null)
    : null;
  const experiments = useMemo(
    () =>
      appliedExperiment
        ? [...listedExperiments, appliedExperiment]
        : listedExperiments,
    [listedExperiments, appliedExperiment],
  );
  const experimentsLoading =
    experimentsListLoading ||
    (appliedIsUnlisted && !appliedExperimentData && !appliedExperimentError);
  // With metrics, an experiment fits when it has any identifier type they
  // can all be counted by; picking it switches the chart to that one.
  const experimentChartUnits = noMetrics
    ? null
    : [...new Set([...(unit ? [unit] : []), ...unitOptions])];
  const noExperimentsFit =
    !experimentsLoading &&
    !experimentsError &&
    !experiments.some((e) =>
      experimentFitsPopulationChart(e, {
        datasourceId: draftExploreState.datasource,
        datasource,
        units: experimentChartUnits,
      }),
    );
  const populationOptions = populations.filter((candidate) =>
    populationFitsMetricChart(candidate, {
      project,
      datasource: draftExploreState.datasource,
      factTableId: populationFactTableId,
      anyFactTable: noMetrics,
      unit,
    }),
  );
  // The applied Population stays listed once it no longer fits, so the select
  // still names it; the Callout explains the conflict.
  if (savedPopulation && !populationOptions.includes(savedPopulation)) {
    populationOptions.push(savedPopulation);
  }
  // A failed refresh keeps the cached list, so only a failed first fetch
  // leaves none. usePopulations returns the list rather than its data, so a
  // cached empty list that then fails to refresh also counts as none.
  const hasPopulationList =
    !populationsLoading && (!populationsError || populations.length > 0);

  const getPopulationViolations = (): string[] => {
    if (!population) return [];
    if (!isSavedExplorationPopulation(population)) {
      return getMetricChartExperimentPopulationViolations({
        unit: population.unit,
        values,
        dimensions: draftExploreState.dimensions,
        datasource: draftExploreState.datasource,
        getFactMetricById,
        factTables,
      });
    }
    // Without a list, whether the applied Population still exists is unknown.
    if (!hasPopulationList) return [];
    return getMetricChartPopulationViolations({
      population,
      savedPopulation,
      values,
      dimensions: draftExploreState.dimensions,
      datasource: draftExploreState.datasource,
      getFactMetricById,
      factTables,
    });
  };

  const handlePopulationChange = (populationId: string) => {
    if (populationId === NO_POPULATION) {
      setRemovedGroupByFor(null);
      setDraftExploreState((prev) =>
        prev.type === "metric"
          ? { ...prev, dataset: omit(prev.dataset, "population") }
          : prev,
      );
      return;
    }

    // Without metrics to set the identifier type, the population supplies it.
    const nextUnit =
      unit ??
      (populationId === EXPERIMENT_POPULATION
        ? experimentUnits[0]
        : populations.find((p) => p.id === populationId)?.userIdTypes[0]);
    if (!nextUnit) return;
    const hasGroupBy = draftExploreState.dimensions.some(
      (d) => d.dimensionType !== "date",
    );
    setRemovedGroupByFor(hasGroupBy ? populationId : null);

    setDraftExploreState((prev) => {
      if (prev.type !== "metric") return prev;

      // Populations can only be grouped by date.
      const dateDimensions = prev.dimensions.filter(
        (d) => d.dimensionType === "date",
      );
      return {
        ...prev,
        dimensions: dateDimensions,
        dataset: {
          ...prev.dataset,
          population:
            populationId === EXPERIMENT_POPULATION
              ? {
                  steps: [
                    {
                      source: { type: "experimentExposure", experimentId: "" },
                      rowFilters: [],
                    },
                  ],
                  unit: nextUnit,
                }
              : { populationId, unit: nextUnit },
        },
      };
    });
  };

  const handleExperimentSourceChange = (
    source: ExperimentExposurePopulationSource,
    nextUnit?: string,
  ) => {
    setDraftExploreState((prev) => {
      const prevPopulation =
        prev.type === "metric" ? prev.dataset.population : undefined;
      if (
        prev.type !== "metric" ||
        !prevPopulation ||
        isSavedExplorationPopulation(prevPopulation)
      ) {
        return prev;
      }
      return {
        ...prev,
        dataset: {
          ...prev.dataset,
          population: {
            ...prevPopulation,
            unit: nextUnit ?? prevPopulation.unit,
            steps: [{ source, rowFilters: [] }],
          },
          // The metrics are counted by the same identifier type.
          values: nextUnit
            ? setMetricValuesUnit(
                prev.dataset.values,
                nextUnit,
                getFactMetricById,
              )
            : prev.dataset.values,
        },
      };
    });
  };

  // Keep the picker visible while a Population is set so it can be cleared,
  // even with the flag off.
  const showPicker =
    (populationsEnabled &&
      (noMetrics ||
        populationFactTableId !== null ||
        canTakeExperimentPopulation)) ||
    hasPopulation;
  if (!showPicker) return null;

  const populationViolations = getPopulationViolations();
  // Metrics are chosen but share no identifier type to count members by.
  const needsUnit = !unit && !hasPopulation && !noMetrics;
  const unnamedSavedPopulationId = hasPopulationList ? null : savedPopulationId;
  const hasSavedOptions =
    populationOptions.length > 0 || unnamedSavedPopulationId !== null;
  // An applied one stays listed, so the select still names it.
  const showExperimentOption =
    experimentStep !== null ||
    ((canTakeExperimentPopulation ||
      (noMetrics && experimentUnits.length > 0)) &&
      !noExperimentsFit);
  // All users is the only choice, so there is nothing to open the menu for.
  const nothingToPick =
    !hasPopulation &&
    hasPopulationList &&
    !experimentsLoading &&
    !hasSavedOptions &&
    !showExperimentOption;

  return (
    <>
      {/* A wrapper, since a disabled control doesn't open a tooltip itself.
          It takes keyboard focus while read-only, so the reason isn't
          hover-only. */}
      <Tooltip
        enabled={nothingToPick}
        content={`There are no saved Populations or experiments that can be selected as a population for ${
          noMetrics
            ? "this chart"
            : values.length === 1
              ? "this metric"
              : "these metrics"
        }.`}
      >
        <Box tabIndex={nothingToPick ? 0 : undefined}>
          <Select
            label={
              <Text as="label" weight="medium">
                <LabelWithHelp
                  label="Population"
                  help="A set of users to analyze, such as everyone in an experiment. The chart filters results to just those users and can show metrics as a share of them."
                />
              </Text>
            }
            aria-label="Population"
            value={
              populationsLoading ? undefined : (populationKey ?? NO_POPULATION)
            }
            placeholder="Loading..."
            // Without a list or an identifier type, All users stays selectable while a
            // Population is applied, so the chart is never stuck filtered by one.
            disabled={needsUnit || populationsLoading || nothingToPick}
            error={
              needsUnit
                ? "Select an identifier type to add a Population."
                : undefined
            }
            errorLevel="warning"
            setValue={handlePopulationChange}
          >
            <SelectItem value={NO_POPULATION}>All users</SelectItem>
            {/* Each group is listed only when it has something to pick. */}
            {hasSavedOptions && (
              <>
                <SelectSeparator />
                <SelectGroup>
                  <SelectLabel>Saved Populations</SelectLabel>
                  {/* Without a list, the applied filter still shows, as a status
                  rather than something that reads like a Population's name. */}
                  {unnamedSavedPopulationId !== null && (
                    <SelectItem
                      value={unnamedSavedPopulationId}
                      textValue="Name couldn't be loaded"
                    >
                      <Text color="text-low" fontStyle="italic">
                        Name couldn&apos;t be loaded
                      </Text>
                    </SelectItem>
                  )}
                  {populationOptions.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </>
            )}
            {showExperimentOption && (
              <>
                {/* One option per kind of ad-hoc population, so a separator
                    sets them apart without a heading repeating the option. */}
                <SelectSeparator />
                <SelectItem value={EXPERIMENT_POPULATION}>
                  Users in an experiment
                </SelectItem>
              </>
            )}
          </Select>
        </Box>
      </Tooltip>
      {experimentStep && population && (
        <ExperimentPopulationFields
          source={experimentStep.source}
          unit={population.unit}
          datasource={draftExploreState.datasource}
          units={experimentChartUnits}
          experiments={experiments}
          loading={experimentsLoading}
          error={!!experimentsError || appliedExperimentFailed}
          onRetry={() =>
            experimentsError ? mutateExperiments() : retryAppliedExperiment()
          }
          onChange={handleExperimentSourceChange}
        />
      )}
      {populationsError && (
        <Callout status="error">
          Unable to load Populations.{" "}
          <Link onClick={() => retryPopulations()}>Try again</Link>
        </Callout>
      )}
      {populationViolations.length === 1 && (
        <Callout status="warning">{populationViolations[0]}</Callout>
      )}
      {populationViolations.length > 1 && (
        <Callout status="warning">
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {populationViolations.map((violation) => (
              <li key={violation}>{violation}</li>
            ))}
          </ul>
        </Callout>
      )}
      {removedGroupByFor !== null && removedGroupByFor === populationKey && (
        <Callout status="info">
          Group By was removed. Charts with a Population can only be grouped by
          date.
        </Callout>
      )}
    </>
  );
}
