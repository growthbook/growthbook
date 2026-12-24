import { useMemo, useState } from "react";
import { Box, Flex, Grid } from "@radix-ui/themes";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  calculateProductAnalyticsDateRange,
  filterCompletedExperiments,
  resolveComparisonPreviousTimeFrame,
} from "shared/enterprise";
import {
  ExperimentMetricDefinition,
  expandMetricGroups,
  getAllMetricIdsFromExperiment,
  isFactMetric,
} from "shared/experiments";
import { ago, datetime } from "shared/dates";
import useApi from "@/hooks/useApi";
import { useExperiments } from "@/hooks/useExperiments";
import { useCurrency } from "@/hooks/useCurrency";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useExperimentSearch } from "@/services/experiments";
import { formatNumber, getExperimentMetricFormatter } from "@/services/metrics";
import MetricSelector from "@/components/Experiment/MetricSelector";
import { isSingleValue } from "@/components/Forms/SelectField";
import ExperimentSearchFilters from "@/components/Search/ExperimentSearchFilters";
import LoadingSpinner from "@/components/LoadingSpinner";
import { metricTypeLabel } from "@/components/Metrics/FactMetricTypeDisplayName";
import DateRangeCompareDropdown from "@/enterprise/components/ProductAnalytics/DateRangeCompareDropdown";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import PremiumCallout from "@/ui/PremiumCallout";
import ShareUrlPopover from "@/ui/ShareUrlPopover";
import Switch from "@/ui/Switch";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import { useInsightsUrlState } from "@/components/Insights/useInsightsUrlState";
import {
  buildCounterfactual,
  computeExperimentImpacts,
  sumValueByProject,
  summarizeImpact,
} from "./impactData";
import { useMetricSeries } from "./useMetricSeries";
import ImpactKpis from "./ImpactKpis";
import ImpactChart, { ImpactLane } from "./ImpactChart";
import ImpactExperimentsTable from "./ImpactExperimentsTable";
import ImpactByProject, { ProjectImpact } from "./ImpactByProject";
import MetricPickerPanel, { SuggestedMetric } from "./MetricPickerPanel";

const DAY_MS = 24 * 60 * 60 * 1000;

// The stats engine can't scale ratio or quantile effects to a total
function hasScaledImpact(m: ExperimentMetricDefinition): boolean {
  if (isFactMetric(m)) return !["ratio", "quantile"].includes(m.metricType);
  return !m.denominator;
}

function countBy(ids: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  ids.forEach((id) => counts.set(id, (counts.get(id) ?? 0) + 1));
  return counts;
}

export default function ImpactPage() {
  const {
    ready,
    metricId,
    setMetricId,
    debias,
    setDebias,
    dateRange,
    setDateRange,
    project: urlProject,
    clearProject,
    getShareUrl,
  } = useInsightsUrlState();
  const { hasCommercialFeature } = useUser();
  const {
    ready: definitionsReady,
    project,
    metricGroups,
    getExperimentMetricById,
    getFactMetricById,
    getFactTableById,
    getProjectById,
  } = useDefinitions();
  const displayCurrency = useCurrency();
  const { apiCall } = useAuth();
  const [calculating, setCalculating] = useState(false);
  const [calculateError, setCalculateError] = useState<string | null>(null);

  // A link's Project applies only if this organization has it
  const pinnedProject =
    urlProject !== null && (urlProject === "" || !!getProjectById(urlProject))
      ? urlProject
      : null;
  const unknownProject = urlProject !== null && pinnedProject === null;
  const resolvedProject = pinnedProject ?? project;
  const {
    experiments,
    loading: experimentsLoading,
    error: experimentsError,
    mutateExperiments,
  } = useExperiments(resolvedProject, true, "standard");
  const {
    items: searched,
    searchInputProps,
    syntaxFilters,
    setSearchValue,
  } = useExperimentSearch({
    allExperiments: experiments,
    localStorageKey: "insights-impact",
  });
  const searchedIds = useMemo(
    () => new Set(searched.map((e) => e.id)),
    [searched],
  );

  const window = useMemo(
    () => calculateProductAnalyticsDateRange(dateRange),
    [dateRange],
  );
  const previousWindow = useMemo(
    () =>
      calculateProductAnalyticsDateRange(
        resolveComparisonPreviousTimeFrame(dateRange, {}),
      ),
    [dateRange],
  );
  const previousLabel = `vs previous ${Math.round(
    (window.endDate.getTime() - window.startDate.getTime()) / DAY_MS,
  )} days`;

  const metricIdsByExperiment = useMemo(
    () =>
      new Map(
        experiments.map((e) => [
          e.id,
          getAllMetricIdsFromExperiment(e, false, metricGroups),
        ]),
      ),
    [experiments, metricGroups],
  );
  const usesMetric = (e: ExperimentInterfaceStringDates) =>
    !!metricId && !!metricIdsByExperiment.get(e.id)?.includes(metricId);

  const completed = useMemo(
    () => filterCompletedExperiments(experiments, { ...window, projects: [] }),
    [experiments, window],
  );
  const previousCompleted = useMemo(
    () =>
      filterCompletedExperiments(experiments, {
        ...previousWindow,
        projects: [],
      }),
    [experiments, previousWindow],
  );
  const contributing = completed.filter(usesMetric);
  const previousContributing = previousCompleted.filter(usesMetric);

  const metricCounts = useMemo(
    () =>
      countBy(completed.flatMap((e) => metricIdsByExperiment.get(e.id) ?? [])),
    [completed, metricIdsByExperiment],
  );
  const suggestions = useMemo<SuggestedMetric[]>(
    () =>
      [
        ...countBy(
          completed.flatMap((e) =>
            expandMetricGroups(e.goalMetrics ?? [], metricGroups),
          ),
        ).entries(),
      ]
        .sort((a, b) => b[1] - a[1])
        .flatMap(([id, count]) => {
          const m = getExperimentMetricById(id);
          if (!m || !hasScaledImpact(m)) return [];
          return [
            {
              id,
              name: m.name,
              typeLabel: `${isFactMetric(m) ? "Fact Metric" : "Metric"} · ${metricTypeLabel(m, getFactTableById)}`,
              count,
            },
          ];
        }),
    [completed, metricGroups, getExperimentMetricById, getFactTableById],
  );

  const metricNote = (id: string): string | null => {
    const m = getExperimentMetricById(id);
    if (!m) return "Metric not found";
    if (!hasScaledImpact(m)) {
      return `${isFactMetric(m) && m.metricType === "quantile" ? "Quantile" : "Ratio"} metrics have no scaled impact`;
    }
    if (!metricCounts.get(id))
      return "No completed experiments in this date range";
    return null;
  };
  // Unused Fact Metrics stay selectable: the chart still shows their trend
  const isSelectable = (id: string) => {
    const m = getExperimentMetricById(id);
    return (
      !!m && hasScaledImpact(m) && (isFactMetric(m) || !!metricCounts.get(id))
    );
  };

  const snapshotIds = [
    ...new Set([...contributing, ...previousContributing].map((e) => e.id)),
  ].sort();
  const {
    data: snapshotData,
    error: snapshotsError,
    isLoading: snapshotsLoading,
    mutate: mutateSnapshots,
  } = useApi<{ snapshots: ExperimentSnapshotInterface[] }>(
    `/experiments/snapshots?experiments=${snapshotIds
      .map(encodeURIComponent)
      .join(",")}`,
    { shouldRun: () => snapshotIds.length > 0 },
  );
  const snapshots = snapshotData?.snapshots ?? [];

  const metric = getExperimentMetricById(metricId);
  const inverse = !!metric?.inverse;
  // One pool for both periods, so filtering and the comparison shrink alike
  const currentIds = new Set(contributing.map((e) => e.id));
  const { rows: pooledRows, debiased } = computeExperimentImpacts({
    experiments: [
      ...contributing,
      ...previousContributing.filter((e) => !currentIds.has(e.id)),
    ],
    snapshots,
    metricId,
    inverse,
    debias,
  });
  const rows = pooledRows.filter((r) => currentIds.has(r.id));
  const filteredRows = rows.filter((r) => searchedIds.has(r.id));
  const previousAll = pooledRows.filter((r) => !currentIds.has(r.id));
  const previousRows = previousAll.filter((r) => searchedIds.has(r.id));
  const summary = summarizeImpact(filteredRows);
  const previousSummary = previousRows.some((r) => r.annualValue !== null)
    ? summarizeImpact(previousRows)
    : null;
  // A failed variation that isn't the key one still counts
  const excludedByFailure = filteredRows.filter(
    (r) => r.failedResult && r.result !== "other" && r.annualValue === null,
  );
  // Both periods, so the comparison can be calculated too
  const missingScaledImpact = [
    ...new Set(
      [...rows, ...previousAll]
        .filter((r) => r.missingScaledImpact)
        .map((r) => r.id),
    ),
  ];

  const allProjectTotals = sumValueByProject(rows);
  const filteredProjectTotals = sumValueByProject(filteredRows);
  const projectImpacts: ProjectImpact[] = [...allProjectTotals.keys()]
    .map((id) => ({
      id,
      name: id ? (getProjectById(id)?.name ?? id) : "No Project",
      value: filteredProjectTotals.get(id) ?? 0,
      filteredOut: !filteredProjectTotals.has(id),
    }))
    .sort(
      (a, b) =>
        Number(a.filteredOut) - Number(b.filteredOut) || b.value - a.value,
    );

  const lanes: ImpactLane[] = [
    ...filteredRows.flatMap((r): ImpactLane[] =>
      r.result !== "other" && r.startDate && r.annualValue !== null
        ? [
            {
              id: r.id,
              name: r.name,
              start: r.startDate,
              end: r.endDate,
              kind: r.result === "won" ? "shipped" : "rolledBack",
              row: r,
            },
          ]
        : [],
    ),
    ...searched.flatMap((e): ImpactLane[] => {
      const started = e.phases.find((p) => p.dateStarted)?.dateStarted;
      return e.status === "running" &&
        usesMetric(e) &&
        started &&
        new Date(started) < window.endDate
        ? [
            {
              id: e.id,
              name: e.name,
              start: new Date(started),
              end: null,
              kind: "running",
              row: null,
            },
          ]
        : [];
    }),
  ];

  const factMetric = getFactMetricById(metricId);
  // No warehouse queries for orgs that only see the upgrade prompt
  const metricSeries = useMetricSeries(
    hasCommercialFeature("experiment-impact") ? factMetric : null,
    dateRange,
  );
  const counterfactual = metricSeries.series
    ? buildCounterfactual(metricSeries.series, filteredRows)
    : null;

  const formatter = metric
    ? getExperimentMetricFormatter(metric, getFactTableById, "number")
    : formatNumber;
  const formatValue = (v: number) =>
    formatter(v, { currency: displayCurrency });
  const formatAnnual = (v: number) =>
    formatter(v, {
      currency: displayCurrency,
      notation: "compact",
      minimumFractionDigits: 0,
      maximumFractionDigits: 1,
    });

  const calculateScaledImpact = async () => {
    setCalculateError(null);
    setCalculating(true);
    try {
      await apiCall("/experiments/snapshots/scaled", {
        method: "POST",
        body: JSON.stringify({ experiments: missingScaledImpact }),
      });
      await mutateSnapshots();
    } finally {
      setCalculating(false);
    }
  };

  if (!ready || !definitionsReady) return <LoadingSpinner />;

  const hasMetric = !!metricId && !!metric;
  // Usually a link from another organization
  const unknownMetric = !!metricId && !metric;

  return (
    <Box className="pagecontents" p="4">
      <Flex justify="between" align="start" mb="4" gap="4">
        <Box>
          <Heading as="h1" size="lg" mb="1">
            Impact
          </Heading>
          <Text color="text-mid">
            What experimentation earned: scaled impact, annualized and
            de-biased. For process metrics, see{" "}
            <Link href="/insights/health">Health</Link>.
          </Text>
        </Box>
        <ShareUrlPopover
          url={getShareUrl(resolvedProject)}
          title="Share this view"
          description="Anyone with access to this organization sees the same metric, dates and filters."
          trigger={
            hasMetric ? (
              <Button>Share</Button>
            ) : (
              <Tooltip content="Pick a metric to share this view.">
                <span tabIndex={0}>
                  <Button disabled>Share</Button>
                </span>
              </Tooltip>
            )
          }
        />
      </Flex>

      {!hasCommercialFeature("experiment-impact") ? (
        <PremiumCallout
          commercialFeature="experiment-impact"
          id="insights-impact"
        >
          Impact analysis is available to Enterprise customers.
        </PremiumCallout>
      ) : (
        <>
          <Frame mb="3" px="4" py="3">
            <Flex gap="4" align="center" wrap="wrap">
              <Flex align="center" gap="2">
                <Text
                  size="sm"
                  weight="semibold"
                  color="text-mid"
                  textTransform="uppercase"
                >
                  Metric
                </Text>
                <Box style={{ minWidth: 300 }}>
                  <MetricSelector
                    aria-label="Metric"
                    value={hasMetric ? metricId : ""}
                    onChange={setMetricId}
                    includeFacts
                    placeholder="Select a metric"
                    containerStyle={{ marginBottom: 0 }}
                    optionNote={metricNote}
                    isOptionDisabled={(o) =>
                      isSingleValue(o) && !isSelectable(o.value)
                    }
                    sortMetrics={(a, b) =>
                      Number(isSelectable(b.id)) - Number(isSelectable(a.id)) ||
                      (metricCounts.get(b.id) ?? 0) -
                        (metricCounts.get(a.id) ?? 0)
                    }
                  />
                </Box>
              </Flex>
              <DateRangeCompareDropdown
                value={{ dateRange, comparison: null }}
                onChange={(next) => setDateRange(next.dateRange)}
              />
              <Box flexGrow="1" />
              <Tooltip content="Adjusts winning lifts downward to correct for winner's curse. Applies to all figures on this page.">
                <Box>
                  <Switch
                    value={debias}
                    onChange={setDebias}
                    disabled={!hasMetric}
                    label="De-bias estimates"
                  />
                </Box>
              </Tooltip>
            </Flex>
          </Frame>

          {pinnedProject !== null && pinnedProject !== project && (
            <Callout
              status="info"
              mb="3"
              action={
                <Button color="inherit" onClick={clearProject}>
                  Use my Project
                </Button>
              }
            >
              This link shows{" "}
              {pinnedProject
                ? (getProjectById(pinnedProject)?.name ?? pinnedProject)
                : "All Projects"}
              , not the Project selected in the sidebar.
            </Callout>
          )}
          {unknownProject && (
            <Callout status="warning" mb="3">
              The Project in this link isn&apos;t in this organization, so this
              shows the Project selected in the sidebar.
            </Callout>
          )}
          <Flex gap="3" align="end" mb="1" wrap="wrap">
            <Box flexGrow="1" style={{ maxWidth: 520 }}>
              <TextField
                label="Filter experiments"
                placeholder="Filter which experiments count toward impact..."
                type="search"
                {...searchInputProps}
              />
            </Box>
            <ExperimentSearchFilters
              searchInputProps={searchInputProps}
              syntaxFilters={syntaxFilters}
              setSearchValue={setSearchValue}
              experiments={experiments}
              showStatusFilter={false}
            />
          </Flex>
          <Flex gap="2" mb="4" style={{ minHeight: 20 }}>
            {hasMetric && (
              <Text size="sm" color="text-mid">
                {filteredRows.length} of {rows.length} contributing experiments
              </Text>
            )}
            {(syntaxFilters.length > 0 || !!searchInputProps.value) && (
              <Link size="sm" onClick={() => setSearchValue("")}>
                Clear filters
              </Link>
            )}
          </Flex>

          {!hasMetric ? (
            <>
              {unknownMetric && (
                <Callout status="warning" mb="4">
                  The metric in this link isn&apos;t in this organization. Pick
                  a metric to see its impact.
                </Callout>
              )}
              <MetricPickerPanel
                suggestions={suggestions}
                counts={{
                  completed: completed.length,
                  won: completed.filter((e) => e.results === "won").length,
                  lost: completed.filter((e) => e.results === "lost").length,
                }}
                onSelect={setMetricId}
              />
            </>
          ) : experimentsError || snapshotsError ? (
            <Callout
              status="error"
              action={
                <Button
                  color="inherit"
                  onClick={() => {
                    mutateExperiments();
                    mutateSnapshots();
                  }}
                >
                  Retry
                </Button>
              }
            >
              Couldn&apos;t load experiment results, so impact can&apos;t be
              shown.
            </Callout>
          ) : experimentsLoading ||
            (snapshotIds.length > 0 && snapshotsLoading) ? (
            <LoadingSpinner />
          ) : (
            <>
              {missingScaledImpact.length > 0 && (
                <Callout
                  status="warning"
                  mb="4"
                  action={
                    <Button
                      color="inherit"
                      loading={calculating}
                      onClick={calculateScaledImpact}
                      setError={setCalculateError}
                    >
                      Calculate scaled impact
                    </Button>
                  }
                >
                  {missingScaledImpact.length} experiment
                  {missingScaledImpact.length === 1 ? " is" : "s are"} missing
                  scaled impact results.
                  {calculateError && (
                    <HelperText status="error" mt="1">
                      Couldn&apos;t calculate scaled impact: {calculateError}
                    </HelperText>
                  )}
                </Callout>
              )}
              {excludedByFailure.length > 0 && (
                <Callout status="info" mb="4">
                  {excludedByFailure.length === 1
                    ? "This experiment couldn't calculate this metric, so it's left out of the totals. Its results show the error: "
                    : "These experiments couldn't calculate this metric, so they're left out of the totals. Their results show the error: "}
                  {excludedByFailure.map((r, i) => (
                    <span key={r.id}>
                      {i > 0 && ", "}
                      <Link href={`/experiment/${r.id}#results`}>{r.name}</Link>
                    </span>
                  ))}
                  .
                </Callout>
              )}
              <ImpactKpis
                summary={summary}
                previous={previousSummary}
                previousLabel={previousLabel}
                debias={debias}
                debiased={debiased}
                format={formatAnnual}
              />
              {metricSeries.status === "success" && counterfactual ? (
                <>
                  <ImpactChart
                    title={metric.name}
                    points={counterfactual.points}
                    lift={counterfactual.lift}
                    liftCI={counterfactual.liftCI}
                    meanTotal={counterfactual.meanTotal}
                    estimable={counterfactual.estimable}
                    lanes={lanes}
                    window={window}
                    debiased={debiased}
                    formatValue={formatValue}
                    formatAnnual={formatAnnual}
                  />
                </>
              ) : (
                <SeriesState
                  metric={metric}
                  getFactTableById={getFactTableById}
                  status={metricSeries.status}
                  error={metricSeries.error}
                  canRun={metricSeries.canRun}
                  onRun={metricSeries.run}
                />
              )}
              {metricSeries.status === "success" &&
                metricSeries.lastUpdated && (
                  <Flex justify="end" gap="2" mt="-3" mb="4">
                    <Tooltip content={datetime(metricSeries.lastUpdated)}>
                      <span tabIndex={0}>
                        <Text size="sm" color="text-low">
                          Metric data updated {ago(metricSeries.lastUpdated)}
                        </Text>
                      </span>
                    </Tooltip>
                    {metricSeries.canRun && (
                      <Link size="sm" onClick={metricSeries.run}>
                        Refresh
                      </Link>
                    )}
                  </Flex>
                )}
              <Grid columns={{ initial: "1", md: "5" }} gap="4">
                <Box gridColumn={{ initial: "1", md: "span 3" }}>
                  <ImpactExperimentsTable
                    rows={filteredRows}
                    formatAnnual={formatAnnual}
                  />
                </Box>
                <Box gridColumn={{ initial: "1", md: "span 2" }}>
                  <ImpactByProject
                    projects={projectImpacts}
                    formatAnnual={formatAnnual}
                  />
                </Box>
              </Grid>
            </>
          )}
        </>
      )}
    </Box>
  );
}

function SeriesState({
  metric,
  getFactTableById,
  status,
  error,
  canRun,
  onRun,
}: {
  metric: ExperimentMetricDefinition;
  getFactTableById: Parameters<typeof metricTypeLabel>[1];
  status: ReturnType<typeof useMetricSeries>["status"];
  error: string | null;
  canRun: boolean;
  onRun: () => void;
}) {
  if (status === "unsupported") {
    return (
      <Callout status="info" mb="4">
        <strong>{metric.name}</strong>{" "}
        {isFactMetric(metric)
          ? `is a ${metricTypeLabel(metric, getFactTableById).toLowerCase()} Fact Metric, and the impact chart only supports mean and proportion Fact Metrics.`
          : "is a legacy metric, and the impact chart only supports Fact Metrics."}{" "}
        The totals and experiments below still apply.
      </Callout>
    );
  }
  if (status === "loading" || status === "running") {
    return (
      <Frame mb="4" py="6" px="6">
        <Flex justify="center" gap="2">
          <LoadingSpinner />
          {status === "running" && (
            <Text color="text-mid">
              Loading this metric from the warehouse...
            </Text>
          )}
        </Flex>
      </Frame>
    );
  }
  const message =
    status === "error"
      ? `The metric query failed: ${error ?? "unknown error"}`
      : status === "not-run"
        ? "There are no recent results for this metric and date range."
        : "This metric has no data in the date range.";
  return (
    <Callout
      status={status === "error" ? "error" : "info"}
      mb="4"
      action={
        canRun ? (
          <Button color="inherit" onClick={onRun}>
            {status === "error" ? "Try again" : "Run query"}
          </Button>
        ) : undefined
      }
    >
      {message}
      {!canRun &&
        " You don't have permission to query this metric's Data Source."}
    </Callout>
  );
}
