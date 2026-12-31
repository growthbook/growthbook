import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { resolveAnalysisIdentifierType } from "shared/util";
import { FactTableColumnType } from "shared/types/fact-table";
import { getScopedSettings } from "shared/settings";
import {
  isDimensionPrecomputed,
  getEffectiveLookbackOverride,
  getComputableNewMetricIds,
  getEffectivePrecomputedSqlDimensionIds,
  precomputedDimensionsEnabled,
} from "shared/experiments";
import React, { useState, useCallback, useEffect, useMemo } from "react";
import { useGrowthBook } from "@growthbook/growthbook-react";
import {
  ExperimentSnapshotReportArgs,
  ReportInterface,
} from "shared/types/report";
import { useRouter } from "next/router";

import { DEFAULT_STATS_ENGINE } from "shared/constants";
import { Box, Flex, Text } from "@radix-ui/themes";
import { date } from "shared/dates";
import { getDemoDatasourceProjectIdForOrganization } from "shared/demo-datasource";
import Heading from "@/ui/Heading";
import UIText from "@/ui/Text";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import { useAuth } from "@/services/auth";
import Results, { AnalysisBarSettings } from "@/components/Experiment/Results";
import AnalysisForm from "@/components/Experiment/AnalysisForm";
import ExperimentReportsList from "@/components/Experiment/ExperimentReportsList";
import { useSnapshot } from "@/components/Experiment/SnapshotProvider";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Callout from "@/ui/Callout";
import Button from "@/ui/Button";
import LinkButton from "@/ui/LinkButton";
import {
  getFindingsSnapshot,
  getHonoredPrecomputedUnitDimensionIds,
  getIsExperimentIncludedInIncrementalRefresh,
  getNewMetricRowStates,
} from "@/services/experiments";
import track from "@/services/track";
import Metadata from "@/ui/Metadata";
import Link from "@/ui/Link";
import Tooltip from "@/components/Tooltip/Tooltip";
import AnalysisSettingInfo from "@/components/AnalysisSettingInfo";
import { useResultsRedesign } from "@/components/Experiment/ResultsRedesign";
import useDimensionFindings from "@/hooks/useDimensionFindings";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import AnalysisSettingsSummary from "./AnalysisSettingsSummary";
import { ExperimentTab } from ".";

export interface Props {
  experiment: ExperimentInterfaceStringDates;
  mutate: () => void;
  editMetrics?: (() => void) | null;
  holdoutProjects?: string[];
  envs: string[];
  setTab: (tab: ExperimentTab) => void;
  isTabActive: boolean;
  metricTagFilter: string[];
  setMetricTagFilter: (tags: string[]) => void;
  metricsFilter: string[];
  setMetricsFilter: (filters: string[]) => void;
  availableMetricsFilters: {
    groups: Array<{ id: string; name: string }>;
    metrics: Array<{ id: string; name: string }>;
  };
  availableMetricTags: string[];
  availableSliceTags: Array<{
    id: string;
    datatypes: Record<string, FactTableColumnType>;
    isSelectAll?: boolean;
  }>;
  sliceTagsFilter: string[];
  setSliceTagsFilter: (tags: string[]) => void;
  analysisBarSettings: AnalysisBarSettings;
  setAnalysisBarSettings: (
    s:
      | AnalysisBarSettings
      | ((prev: AnalysisBarSettings) => AnalysisBarSettings),
  ) => void;
  sortBy: "significance" | "change" | null;
  setSortBy: (s: "significance" | "change" | null) => void;
  sortDirection: "asc" | "desc" | null;
  setSortDirection: (d: "asc" | "desc" | null) => void;
  showValue: boolean;
  showAllValues: boolean;
  setShowAllValues: (show: boolean) => void;
  setShowValue: (show: boolean) => void;
}

const MAX_TRACKED_ERRORS = 5;

// Counts the errors thrown while the results are on screen, in the redesign
// and out of it, so the two can be compared.
function useTrackFrontEndErrors(active: boolean, redesign: boolean) {
  useEffect(() => {
    if (!active) return;
    let tracked = 0;
    const report = (
      errorType: "error" | "unhandledrejection",
      error: unknown,
    ) => {
      if (tracked >= MAX_TRACKED_ERRORS) return;
      tracked++;
      track("Experiment Results: front-end error", {
        errorType,
        errorName: error instanceof Error ? error.name : "",
        redesign,
      });
    };
    const onError = (e: ErrorEvent) => {
      // The browser's notice that a resize observer deferred work; not a fault.
      if (e.message.startsWith("ResizeObserver loop")) return;
      report("error", e.error);
    };
    const onRejection = (e: PromiseRejectionEvent) =>
      report("unhandledrejection", e.reason);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, [active, redesign]);
}

// Waits for the flags, so a visit is counted once and with the design it got.
function useTrackResultsView(
  active: boolean,
  experimentId: string,
  redesign: boolean,
) {
  const flagsReady = useGrowthBook()?.ready ?? false;
  useEffect(() => {
    if (!active || !flagsReady) return;
    track("Experiment Results: view", { redesign });
  }, [active, flagsReady, experimentId, redesign]);
}

export default function ResultsTab({
  experiment,
  envs,
  mutate,
  editMetrics,
  setTab,
  isTabActive,
  analysisBarSettings,
  setAnalysisBarSettings,
  metricTagFilter,
  setMetricTagFilter,
  metricsFilter,
  setMetricsFilter,
  availableMetricsFilters,
  availableMetricTags,
  availableSliceTags,
  sliceTagsFilter,
  setSliceTagsFilter,
  sortBy,
  setSortBy,
  sortDirection,
  setSortDirection,
  holdoutProjects,
  showValue,
  showAllValues,
  setShowAllValues,
  setShowValue,
}: Props) {
  const {
    getDatasourceById,
    getExperimentMetricById,
    getProjectById,
    datasources,
    getSegmentById,
    getFactTableById,
    metricGroups,
    dimensions,
  } = useDefinitions();

  const { apiCall } = useAuth();

  const [analysisSettingsOpen, setAnalysisSettingsOpen] = useState(false);

  const [dimensionValuesChoice, setDimensionValuesFilter] = useState<string[]>(
    [],
  );
  // Another dimension has other values.
  const [filteredDimension, setFilteredDimension] = useState(
    analysisBarSettings.dimension,
  );
  if (filteredDimension !== analysisBarSettings.dimension) {
    setFilteredDimension(analysisBarSettings.dimension);
    setDimensionValuesFilter([]);
  }

  const router = useRouter();
  const resultsRedesign = useResultsRedesign();
  useTrackFrontEndErrors(isTabActive, resultsRedesign);
  useTrackResultsView(isTabActive, experiment.id, resultsRedesign);

  const {
    snapshot,
    dimensionless,
    analysis,
    latestSummary,
    phase,
    setSnapshotType,
    setAnalysisSettings,
  } = useSnapshot();

  // Another phase, or results updated elsewhere, can lack a value picked
  // here; filtering to it alone would leave nothing to show.
  const dimensionValuesFilter = useMemo(() => {
    const values = new Set(analysis?.results?.map((r) => r.name));
    return dimensionValuesChoice.filter((v) => values.has(v));
  }, [dimensionValuesChoice, analysis?.results]);

  const permissionsUtil = usePermissionsUtil();
  const { organization, hasCommercialFeature } = useUser();

  const [resultsView, setResultsViewState] = useState<"all" | "findings">(
    "all",
  );
  const {
    hasFeature: findingsEnabled,
    findings,
    latest: latestFindings,
    error: findingsError,
    isLoading: findingsLoading,
  } = useDimensionFindings({
    experimentId: experiment.id,
    snapshotId: getFindingsSnapshot(dimensionless, snapshot)?.id,
    enabled: resultsRedesign,
  });
  const [seenFindingsSnapshot, setSeenFindingsSnapshot] = useLocalStorage<
    string | null
  >(`${organization.id}:${experiment.id}:findings-seen`, null);
  const findingCount = findings?.rows?.length ?? 0;
  const setResultsView = useCallback(
    (view: "all" | "findings") => {
      if (view !== resultsView) {
        track("Experiment Results: select view", { view, findingCount });
      }
      setResultsViewState(view);
    },
    [resultsView, findingCount],
  );
  const hasNewFindings =
    !!findings &&
    findingCount > 0 &&
    findings.snapshotId !== seenFindingsSnapshot;

  const project = getProjectById(experiment.project || "");
  const isDemoExperiment =
    !!experiment.project &&
    experiment.project ===
      getDemoDatasourceProjectIdForOrganization(organization.id);
  const experimentDatasource = experiment.datasource
    ? getDatasourceById(experiment.datasource)
    : undefined;
  const honoredPrecomputedUnitDimensionIds =
    getHonoredPrecomputedUnitDimensionIds(
      getEffectivePrecomputedSqlDimensionIds(
        experiment,
        experimentDatasource,
        dimensions,
        organization?.settings,
      ),
      experimentDatasource,
      hasCommercialFeature("pipeline-mode"),
    );

  const findingsSettingsWillProduce =
    getIsExperimentIncludedInIncrementalRefresh(
      (experiment.datasource
        ? getDatasourceById(experiment.datasource)
        : undefined) ?? undefined,
      experiment.id,
      experiment.type,
    ) && (experiment.precomputedUnitDimensionIds?.length ?? 0) > 0;
  const showFindingsSegment =
    resultsRedesign && (!!findings || findingsSettingsWillProduce);

  const effectiveResultsView = showFindingsSegment ? resultsView : "all";

  useEffect(() => {
    if (effectiveResultsView === "findings" && findings?.snapshotId) {
      setSeenFindingsSnapshot(findings.snapshotId);
    }
  }, [effectiveResultsView, findings?.snapshotId, setSeenFindingsSnapshot]);

  const { settings: scopedSettings } = getScopedSettings({
    organization,
    project: project ?? undefined,
    experiment: experiment,
  });

  const statsEngine = scopedSettings.statsEngine.value;

  const segment = getSegmentById(experiment.segment || "");

  const activationMetric = getExperimentMetricById(
    experiment.activationMetric || "",
  );

  const hasData = (analysis?.results?.[0]?.variations?.length ?? 0) > 0;
  const hasValidStatsEngine =
    !analysis?.settings ||
    (analysis?.settings?.statsEngine || DEFAULT_STATS_ENGINE) === statsEngine;

  const hasResults =
    experiment.status !== "draft" &&
    hasData &&
    hasValidStatsEngine &&
    snapshot &&
    analysis?.results?.[0];

  const isBandit = experiment.type === "multi-armed-bandit";

  const datasourceSettings = experiment.datasource
    ? getDatasourceById(experiment.datasource)?.settings
    : undefined;
  const userIdType = resolveAnalysisIdentifierType(
    datasourceSettings?.queries?.exposure?.find(
      (e) => e.id === experiment.exposureQueryId,
    ),
    experiment.exposureQueryIdentifierType,
  );
  const isLatestPhase = phase === experiment.phases.length - 1;
  const showsMetricRows = !analysis?.settings?.dimensions?.length;
  const newMetricIds = useMemo(
    () =>
      snapshot
        ? getComputableNewMetricIds({
            experiment,
            snapshotSettings: snapshot.settings,
            metricGroups,
            getMetricById: getExperimentMetricById,
            getFactTableById,
            identifierType: userIdType,
            datasourceSettings,
          })
        : [],
    [
      experiment,
      snapshot,
      metricGroups,
      getExperimentMetricById,
      getFactTableById,
      userIdType,
      datasourceSettings,
    ],
  );
  const newMetricStates = useMemo(
    () =>
      isLatestPhase && showsMetricRows
        ? getNewMetricRowStates({
            newMetricIds,
            latest: latestSummary ?? null,
          })
        : undefined,
    [newMetricIds, isLatestPhase, showsMetricRows, latestSummary],
  );

  const reportArgs: ExperimentSnapshotReportArgs = {
    userIdType: userIdType as "user" | "anonymous" | undefined,
    differenceType: analysisBarSettings.differenceType,
    dimension: analysisBarSettings.dimension,
  };

  const onSnapshotSuccessfulUpdate = useCallback(() => {
    // Reset analysis settings to default
    setAnalysisSettings(null);
    setDimensionValuesFilter([]);
    setAnalysisBarSettings((prev) => ({
      ...prev,
      dimension: isDimensionPrecomputed(
        prev.dimension,
        honoredPrecomputedUnitDimensionIds,
      )
        ? ""
        : prev.dimension,
      baselineRow: 0,
      variationFilter: [],
      differenceType: "relative",
    }));
  }, [
    setAnalysisBarSettings,
    setAnalysisSettings,
    honoredPrecomputedUnitDimensionIds,
  ]);

  const endDate =
    experiment.status !== "running" ? snapshot?.settings?.endDate : undefined;

  const engineIsBayesian =
    (analysis?.settings?.statsEngine || DEFAULT_STATS_ENGINE) !== "frequentist";
  const anyMetricUsesProperPrior =
    snapshot?.settings?.metricSettings?.some(
      (m) => m.computedSettings?.properPrior,
    ) ?? false;
  const priorUsed = hasData && engineIsBayesian && anyMetricUsesProperPrior;
  const cupedUsed = hasData && !!analysis?.settings?.regressionAdjusted;
  const postStratificationUsed =
    hasData &&
    !!analysis?.settings?.postStratificationEnabled &&
    precomputedDimensionsEnabled(organization?.settings);

  const toolbar = (
    <AnalysisSettingsSummary
      experiment={experiment}
      newMetricIds={newMetricIds}
      mutate={mutate}
      statsEngine={statsEngine}
      editMetrics={editMetrics ?? undefined}
      variationFilter={analysisBarSettings.variationFilter}
      baselineRow={analysisBarSettings.baselineRow}
      differenceType={analysisBarSettings.differenceType}
      dimension={analysisBarSettings.dimension}
      setDimension={(d: string, resetOtherSettings?: boolean) =>
        setAnalysisBarSettings({
          ...analysisBarSettings,
          dimension: d,
          ...(resetOtherSettings
            ? {
                baselineRow: 0,
                differenceType: "relative",
                variationFilter: [],
              }
            : {}),
        })
      }
      metricTagFilter={metricTagFilter}
      setMetricTagFilter={setMetricTagFilter}
      metricsFilter={metricsFilter}
      setMetricsFilter={setMetricsFilter}
      availableMetricsFilters={availableMetricsFilters}
      availableMetricTags={availableMetricTags}
      availableSliceTags={availableSliceTags}
      sliceTagsFilter={sliceTagsFilter}
      setSliceTagsFilter={setSliceTagsFilter}
      sortBy={sortBy}
      sortDirection={sortDirection}
      onSnapshotSuccessfulUpdate={onSnapshotSuccessfulUpdate}
      showValue={showValue}
      showAllValues={showAllValues}
      setShowAllValues={setShowAllValues}
      setShowValue={setShowValue}
      setBaselineRow={(baselineRow) =>
        setAnalysisBarSettings((prev) => ({ ...prev, baselineRow }))
      }
      setDifferenceType={(differenceType) =>
        setAnalysisBarSettings((prev) => ({ ...prev, differenceType }))
      }
      setVariationFilter={(variationFilter) =>
        setAnalysisBarSettings((prev) => ({ ...prev, variationFilter }))
      }
      dimensionValuesFilter={dimensionValuesFilter}
      setDimensionValuesFilter={setDimensionValuesFilter}
      resultsView={effectiveResultsView}
      setResultsView={setResultsView}
      showFindings={showFindingsSegment}
      findingsEnabled={findingsEnabled}
      findingCount={findingCount}
      findingsAnalyzing={
        findings?.status === "analyzing" ||
        latestFindings?.status === "analyzing"
      }
      hasNewFindings={hasNewFindings}
    />
  );

  const editSettingsLink =
    !(
      experiment.type === "multi-armed-bandit" &&
      experiment.status === "running"
    ) && permissionsUtil.canUpdateExperiment(experiment, {}) ? (
      <Link
        type="button"
        onClick={() => setAnalysisSettingsOpen(true)}
        mr="2"
        aria-label="Edit analysis settings"
      >
        {resultsRedesign ? "Edit" : "Edit Settings"}
      </Link>
    ) : null;

  return (
    <div>
      {isBandit && hasResults ? (
        <Callout status="info" mb="5">
          Bandits are better than experiments at directing traffic to the best
          variation but they can produce biased results.
        </Callout>
      ) : null}

      <Box>
        <Flex
          direction="row"
          align="start"
          wrap="wrap"
          gapX="3"
          gapY="2"
          mx="1"
          mb="4"
        >
          {resultsRedesign ? null : editSettingsLink}
          {hasData && (
            <>
              <Flex align="center" gap="1">
                <Metadata
                  label="Engine"
                  value={
                    analysis?.settings?.statsEngine === "frequentist"
                      ? "Frequentist"
                      : "Bayesian"
                  }
                />
                {priorUsed ? (
                  <AnalysisSettingInfo
                    drilldownHint
                    ariaLabel="How a Bayesian prior affects results"
                    description="A Bayesian prior shrinks the metric estimate towards the prior mean."
                  />
                ) : null}
              </Flex>
              <Flex align="center" gap="1">
                <Metadata
                  label="CUPED"
                  value={
                    analysis?.settings?.regressionAdjusted
                      ? "Enabled"
                      : "Disabled"
                  }
                />
                {cupedUsed ? (
                  <AnalysisSettingInfo
                    drilldownHint
                    ariaLabel="How CUPED affects results"
                    description="CUPED adjusts for pre-exposure mean imbalances across variations to reduce variance."
                  />
                ) : null}
              </Flex>
              {precomputedDimensionsEnabled(organization?.settings) ? (
                <Flex align="center" gap="1">
                  <Metadata
                    label="Post-Stratification"
                    value={
                      analysis?.settings?.postStratificationEnabled
                        ? "Enabled"
                        : "Disabled"
                    }
                  />
                  {postStratificationUsed ? (
                    <AnalysisSettingInfo
                      drilldownHint
                      ariaLabel="How post-stratification affects results"
                      description="Post-stratification adjusts for within-dimension imbalances to reduce variance."
                    />
                  ) : null}
                </Flex>
              ) : null}
              {analysis?.settings?.statsEngine === "frequentist" ? (
                <Metadata
                  label="Sequential"
                  value={
                    analysis?.settings?.sequentialTesting
                      ? "Enabled"
                      : "Disabled"
                  }
                />
              ) : null}
              {segment ? (
                <Metadata label="Segment" value={segment.name} />
              ) : null}
              {activationMetric ? (
                <Metadata
                  label="Activation Metric"
                  value={activationMetric.name}
                />
              ) : null}
              {getEffectiveLookbackOverride(
                experiment.attributionModel,
                experiment.lookbackOverride,
              ) && experiment.lookbackOverride ? (
                <Metadata
                  label="Lookback Enforced"
                  value={
                    experiment.lookbackOverride.type === "date"
                      ? `${date(experiment.lookbackOverride.value, "UTC")} - ${endDate ? date(endDate, "UTC") : "now"}`
                      : `${experiment.lookbackOverride.value} ${experiment.lookbackOverride.valueUnit}`
                  }
                />
              ) : null}
              {isBandit && snapshot ? (
                <>
                  <Flex style={{ flex: 1 }} />
                  <Flex direction="column" align="end">
                    <Metadata
                      label="Analysis type"
                      value={
                        snapshot?.type === "exploratory" ? (
                          <Tooltip
                            body={
                              <div className="text-left">
                                <p>This is an exploratory analysis.</p>
                                <p>
                                  Exploratory analyses do not cause bandit
                                  variation weights to change.
                                </p>
                              </div>
                            }
                          >
                            Exploratory
                          </Tooltip>
                        ) : snapshot?.type === "standard" ? (
                          <Tooltip
                            body={
                              <div className="text-left">
                                <p>This is a standard analysis.</p>
                                <p>
                                  Bandit variation weights may have changed in
                                  response to this analysis.
                                </p>
                              </div>
                            }
                          >
                            Standard
                          </Tooltip>
                        ) : (
                          <span>{snapshot?.type || `unknown`}</span>
                        )
                      }
                    />
                    {snapshot?.type !== "standard" && (
                      <Link
                        onClick={() => setSnapshotType("standard")}
                        style={{ marginBottom: -8 }}
                      >
                        <Text size="1">View standard analysis</Text>
                      </Link>
                    )}
                  </Flex>
                </>
              ) : null}
            </>
          )}
          {resultsRedesign ? editSettingsLink : null}
        </Flex>
      </Box>

      {resultsRedesign ? toolbar : null}
      <div className={resultsRedesign ? undefined : "appbox"}>
        {analysisSettingsOpen ? (
          <AnalysisForm
            cancel={() => setAnalysisSettingsOpen(false)}
            experiment={experiment}
            envs={envs}
            mutate={mutate}
            phase={experiment.phases.length - 1}
            editDates={false}
            editMetrics={true}
            editVariationIds={false}
            source={"results-tab"}
            holdoutProjects={holdoutProjects}
          />
        ) : null}
        <div style={{ overflowX: "initial" }}>
          {resultsRedesign ? null : toolbar}
          {experiment.status === "draft" ? (
            <Callout status="info" contentAlign="center" mx="3" my="3">
              This experiment is still a draft. Start it to see results.
            </Callout>
          ) : (
            <>
              {experiment.status === "running" &&
              !experiment.datasource &&
              !snapshot &&
              !experiment.id.match(/^exp_sample/) ? (
                <Callout
                  status="info"
                  contentAlign="center"
                  mx="3"
                  my="3"
                  action={
                    datasources.length > 0 ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setAnalysisSettingsOpen(true)}
                      >
                        Select Data Source
                      </Button>
                    ) : (
                      <LinkButton
                        href="/datasources"
                        variant="outline"
                        size="sm"
                      >
                        Connect a Data Source
                      </LinkButton>
                    )
                  }
                >
                  {datasources.length > 0
                    ? "Select a Data Source and metrics so GrowthBook can analyze this experiment's results."
                    : "Connect GrowthBook to your data to analyze this experiment's results automatically."}
                </Callout>
              ) : (
                <Results
                  experiment={experiment}
                  mutateExperiment={mutate}
                  editMetrics={editMetrics ?? undefined}
                  newMetricStates={newMetricStates}
                  statsEngine={statsEngine}
                  analysisBarSettings={analysisBarSettings}
                  setAnalysisBarSettings={setAnalysisBarSettings}
                  isTabActive={isTabActive}
                  metricTagFilter={metricTagFilter}
                  metricsFilter={metricsFilter}
                  sliceTagsFilter={sliceTagsFilter}
                  dimensionValuesFilter={dimensionValuesFilter}
                  setDimensionValuesFilter={setDimensionValuesFilter}
                  setTab={setTab}
                  sortBy={sortBy}
                  setSortBy={setSortBy}
                  sortDirection={sortDirection}
                  setSortDirection={setSortDirection}
                  showValue={showValue}
                  showAllValues={showAllValues}
                  resultsView={effectiveResultsView}
                  findings={findings}
                  findingsEnabled={findingsEnabled}
                  findingsLoading={findingsLoading}
                  findingsError={findingsError}
                  latestFindings={latestFindings}
                />
              )}
            </>
          )}
        </div>
      </div>
      {snapshot && !isDemoExperiment && (
        <Box className="appbox" mt="7">
          <Flex
            align="center"
            justify="between"
            gapX="5"
            gapY="3"
            wrap="wrap"
            p="4"
          >
            <Box flexGrow="1" flexBasis="280px">
              <Heading as="h3" size="md" mb="1">
                Custom Reports
              </Heading>
              <UIText as="p">
                Create and share a stand-alone ad-hoc analysis without affecting
                this {isBandit ? "Bandit" : "Experiment"}
              </UIText>
            </Box>
            <Box flexShrink="0">
              {permissionsUtil.canCreateReport(experiment) ? (
                <Button
                  onClick={async () => {
                    const res = await apiCall<{ report: ReportInterface }>(
                      `/experiments/report/${snapshot.id}`,
                      {
                        method: "POST",
                        body: reportArgs
                          ? JSON.stringify(reportArgs)
                          : undefined,
                      },
                    );
                    if (!res.report) {
                      throw new Error("Failed to create report");
                    }
                    track("Experiment Report: Create", {
                      source: "experiment results tab",
                    });
                    await router.push(`/report/${res.report.id}`);
                  }}
                >
                  New Custom Report
                </Button>
              ) : null}
            </Box>
          </Flex>
          <ExperimentReportsList experiment={experiment} />
        </Box>
      )}
    </div>
  );
}
