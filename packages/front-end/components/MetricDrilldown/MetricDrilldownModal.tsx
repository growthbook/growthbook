import { FC, useState, useMemo, useEffect } from "react";
import { PiArrowSquareOut } from "react-icons/pi";
import { Box, Flex, Text } from "@radix-ui/themes";
import {
  getMetricLink,
  ExperimentMetricDefinition,
  ExperimentSortBy,
  getEffectivePrecomputedSqlDimensionIds,
  isDimensionPrecomputed,
  isFactFunnelMetric,
} from "shared/experiments";
import {
  DifferenceType,
  PValueCorrection,
  SignificanceThresholds,
  StatsEngine,
} from "shared/types/stats";
import {
  ExperimentStatus,
  LookbackOverride,
  MetricOverride,
} from "shared/types/experiment";
import {
  ExperimentSnapshotAnalysis,
  ExperimentSnapshotInterface,
} from "shared/types/experiment-snapshot";
import { getSnapshotAnalysis } from "shared/util";
import {
  ExperimentReportResultDimension,
  ExperimentReportVariation,
  MetricSnapshotSettings,
} from "shared/types/report";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import {
  ExperimentTableRow,
  getFindingsAnalysis,
  getFindingsSnapshot,
  getHonoredPrecomputedUnitDimensionIds,
} from "@/services/experiments";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/ui/Tabs";
import useDimensionFindings from "@/hooks/useDimensionFindings";
import { useResultsRedesign } from "@/components/Experiment/ResultsRedesign";
import MetricDrilldownFindings from "@/components/MetricDrilldown/MetricDrilldownFindings";
import { ResolvedDimensionFindings } from "@/types/dimension-findings";
import { OfficialBadge } from "@/components/Metrics/MetricName";
import Link from "@/ui/Link";
import {
  revealedByQuickEdit,
  revealsQuickEdit,
} from "@/components/Experiment/TabbedPage/QuickEditButton";
import { useBodyScrollLock } from "@/hooks/useBodyScrollLock";
import PaidFeatureBadge from "@/components/GetStarted/PaidFeatureBadge";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useExperimentTableRows } from "@/hooks/useExperimentTableRows";
import { SSRPolyfills } from "@/hooks/useSSRPolyfills";
import {
  useSnapshot,
  LocalSnapshotProvider,
} from "@/components/Experiment/SnapshotProvider";
import ExpandableText, {
  ExpandableTextBody,
} from "@/components/ExpandableText";
import Markdown from "@/components/Markdown/Markdown";
import { MetricDrilldownOwnerTags } from "./MetricDrilldownOwnerTags";
import styles from "./MetricDrilldownModal.module.scss";
import MetricDrilldownOverview from "./MetricDrilldownOverview";
import MetricDrilldownSlices from "./MetricDrilldownSlices";
import MetricDrilldownDebug from "./MetricDrilldownDebug";
import ExperimentFunnelChart from "./ExperimentFunnelChart";
import CompoundComponentCounts, {
  hasCompoundComponentUnits,
} from "./CompoundComponentCounts";
import {
  MetricDrilldownContext,
  type MetricDrilldownTab,
  type DrilldownDimensionInfo,
} from "./useMetricDrilldownContext";

export type { MetricDrilldownTab };

interface MetricDrilldownModalProps {
  // The clicked metric row - used to identify which metric to display
  row: ExperimentTableRow;
  close: () => void;
  initialTab?: MetricDrilldownTab;

  // useExperimentTableRows parameters (initial values, managed internally)
  results: ExperimentReportResultDimension;
  goalMetrics: string[];
  secondaryMetrics: string[];
  guardrailMetrics: string[];
  metricOverrides: MetricOverride[];
  settingsForSnapshotMetrics?: MetricSnapshotSettings[];
  customMetricSlices?: Array<{
    slices: Array<{
      column: string;
      levels: string[];
    }>;
  }>;
  ssrPolyfills?: SSRPolyfills;
  statsEngine: StatsEngine;
  pValueCorrection?: PValueCorrection;

  // Initial filter values (modal manages its own state starting from these)
  differenceType: DifferenceType;
  baselineRow?: number;
  variationFilter?: number[];

  // Experiment context props
  experimentId: string;
  significanceThresholds: SignificanceThresholds;
  phase: number;
  experimentStatus?: ExperimentStatus;
  variations: ExperimentReportVariation[];
  startDate: string;
  endDate: string;
  reportDate: Date;
  isLatestPhase: boolean;
  lookbackOverride?: LookbackOverride;
  sequentialTestingEnabled?: boolean;

  // Initial sorting state (inherited from CompactResults)
  initialSortBy?: ExperimentSortBy;
  initialSortDirection?: "asc" | "desc" | null;

  // Slice-specific props
  initialSliceSearchTerm?: string;

  // Dimension info
  dimensionInfo?: DrilldownDimensionInfo;

  resultsFrom?: "findings";
  findingsDimensionId?: string;

  // When true, timeseries is unavailable and a message is shown instead
  isReportContext?: boolean;

  // Snapshot for report context (no parent SnapshotProvider).
  // When provided, a LocalSnapshotProvider is created so the modal can refresh
  // when baseline/difference settings change.
  snapshot?: ExperimentSnapshotInterface;
}

/**
 * Inner content component that's rendered inside LocalSnapshotProvider.
 * This allows it to use useSnapshot() to get the local context's analysis
 * and compute rows that update when the local context changes.
 */
interface MetricDrilldownContentProps {
  row: ExperimentTableRow;
  metric: ExperimentMetricDefinition;
  initialResults: ExperimentReportResultDimension;
  goalMetrics: string[];
  secondaryMetrics: string[];
  guardrailMetrics: string[];
  metricOverrides: MetricOverride[];
  settingsForSnapshotMetrics?: MetricSnapshotSettings[];
  customMetricSlices?: Array<{
    slices: Array<{
      column: string;
      levels: string[];
    }>;
  }>;
  ssrPolyfills?: SSRPolyfills;
  statsEngine: StatsEngine;
  pValueCorrection?: PValueCorrection;
  localBaselineRow: number;
  setLocalBaselineRow: (row: number) => void;
  localVariationFilter?: number[];
  setLocalVariationFilter: (filter: number[] | undefined) => void;
  localDifferenceType: DifferenceType;
  setLocalDifferenceType: (type: DifferenceType) => void;
  experimentId: string;
  significanceThresholds: SignificanceThresholds;
  phase: number;
  experimentStatus?: ExperimentStatus;
  variations: ExperimentReportVariation[];
  startDate: string;
  endDate: string;
  reportDate: Date;
  isLatestPhase: boolean;
  sequentialTestingEnabled?: boolean;
  lookbackOverride?: LookbackOverride;
  localSortBy: ExperimentSortBy;
  localSortDirection: "asc" | "desc" | null;
  initialSliceSearchTerm?: string;
  initialTab?: MetricDrilldownTab;
  dimensionInfo?: DrilldownDimensionInfo;
  resultsFrom?: "findings";
  findingsDimensionId?: string;
  isReportContext: boolean;
  findings?: ResolvedDimensionFindings | null;
  findingsEnabled?: boolean;
  findingsLoading?: boolean;
  findingsError?: Error;
  snapshot?: ExperimentSnapshotInterface;
  analysis?: ExperimentSnapshotAnalysis;
}

const MetricDrilldownContent: FC<MetricDrilldownContentProps> = ({
  findings,
  findingsEnabled,
  findingsLoading,
  findingsError,
  snapshot: findingsSnapshot,
  analysis: findingsAnalysis,
  row,
  metric,
  initialResults,
  goalMetrics,
  secondaryMetrics,
  guardrailMetrics,
  metricOverrides,
  settingsForSnapshotMetrics,
  customMetricSlices,
  ssrPolyfills,
  statsEngine,
  pValueCorrection,
  localBaselineRow,
  setLocalBaselineRow,
  localVariationFilter,
  setLocalVariationFilter,
  localDifferenceType,
  setLocalDifferenceType,
  experimentId,
  significanceThresholds,
  phase,
  experimentStatus,
  variations,
  startDate,
  endDate,
  reportDate,
  isLatestPhase,
  sequentialTestingEnabled,
  lookbackOverride,
  localSortBy,
  localSortDirection,
  initialSliceSearchTerm,
  initialTab,
  dimensionInfo,
  resultsFrom,
  findingsDimensionId,
  isReportContext,
}) => {
  const { isAuthenticated } = useAuth();
  const { hasCommercialFeature, settings: orgSettings } = useUser();
  const { getDatasourceById, dimensions } = useDefinitions();
  const {
    analysis,
    analysisSettings,
    snapshot: localSnapshot,
    experiment,
  } = useSnapshot();
  const experimentDatasource = experiment?.datasource
    ? getDatasourceById(experiment.datasource)
    : undefined;

  const liveResults = useMemo(() => {
    if (resultsFrom === "findings" && findingsSnapshot) {
      // An analysis added by a change made inside the modal lands only in the
      // local copy, so that is the one to read when it holds the same snapshot.
      const source =
        localSnapshot?.id === findingsSnapshot.id
          ? localSnapshot
          : findingsSnapshot;
      const dimensionless = analysisSettings
        ? getSnapshotAnalysis(source, {
            ...analysisSettings,
            dimensions: [],
          })
        : null;
      const fallback =
        findingsAnalysis?.settings?.baselineVariationIndex ===
          analysisSettings?.baselineVariationIndex &&
        findingsAnalysis?.settings?.differenceType ===
          analysisSettings?.differenceType
          ? findingsAnalysis
          : undefined;
      return (dimensionless ?? fallback)?.results?.[0];
    }
    if (!dimensionInfo || resultsFrom === "findings") {
      return analysis?.results?.[0];
    }
    return analysis?.results?.find(
      (result) => result.name === dimensionInfo.rawValue,
    );
  }, [
    analysis?.results,
    localSnapshot,
    findingsSnapshot,
    findingsAnalysis,
    analysisSettings,
    dimensionInfo,
    resultsFrom,
  ]);

  // Re-resolve the selected slice on every render against the latest
  // analysis results. If the slice disappears after a refresh, keep showing
  // the data captured at open-time and surface that staleness explicitly.
  const results = liveResults ?? initialResults;

  // TODO: Check what we need here
  const [expandedMetrics] = useState<Record<string, boolean>>(() => {
    const initialExpanded: Record<string, boolean> = {};
    ["goal", "secondary", "guardrail"].forEach((resultGroup) => {
      initialExpanded[`${metric.id}:${resultGroup}`] = true;
    });
    return initialExpanded;
  });

  const { rows: allRows } = useExperimentTableRows({
    results,
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    metricOverrides,
    ssrPolyfills,
    customMetricSlices,
    settingsForSnapshotMetrics,
    shouldShowMetricSlices: true,
    enableExpansion: true,
    expandedMetrics,
  });

  const mainMetricRow = useMemo(() => {
    const updatedRow = allRows.find(
      (r) => r.metric.id === metric.id && !r.isSliceRow,
    );
    return updatedRow ?? row;
  }, [allRows, metric.id, row]);

  const [sliceSearchTerm, setSliceSearchTerm] = useState(
    initialSliceSearchTerm || "",
  );
  // Opening from a funnel step row lands on that step's slices
  const [funnelStepIndex, setFunnelStepIndex] = useState(
    row.funnelStepIndex ?? 0,
  );
  const hasDimensionTimeSeries =
    !dimensionInfo ||
    isDimensionPrecomputed(
      dimensionInfo.id,
      getHonoredPrecomputedUnitDimensionIds(
        experiment
          ? getEffectivePrecomputedSqlDimensionIds(
              experiment,
              experimentDatasource,
              dimensions,
              orgSettings,
            )
          : [],
        experimentDatasource,
        hasCommercialFeature("pipeline-mode"),
      ),
    );
  const hideTimeSeries = isReportContext || !hasDimensionTimeSeries;
  const [visibleSliceTimeSeriesRowIds, setVisibleSliceTimeSeriesRowIds] =
    useState<string[]>(() => {
      if (
        !hideTimeSeries &&
        isAuthenticated &&
        initialTab === "slices" &&
        initialSliceSearchTerm
      ) {
        const tableId = `${experimentId}_${metric.id}_slices`;
        return [`${tableId}-pending`];
      }
      return [];
    });

  // TODO: Check if this is needed
  useEffect(() => {
    if (
      !hideTimeSeries &&
      isAuthenticated &&
      initialTab === "slices" &&
      initialSliceSearchTerm &&
      visibleSliceTimeSeriesRowIds.length === 1 &&
      visibleSliceTimeSeriesRowIds[0].endsWith("-pending")
    ) {
      const tableId = `${experimentId}_${metric.id}_slices`;
      const matchingRow = allRows.find(
        (r) =>
          r.isSliceRow &&
          r.metric.id === metric.id &&
          r.sliceId &&
          typeof r.label === "string" &&
          r.label.toLowerCase().includes(initialSliceSearchTerm.toLowerCase()),
      );
      if (matchingRow?.sliceId) {
        setVisibleSliceTimeSeriesRowIds([
          `${tableId}-${matchingRow.metric.id}-${matchingRow.sliceId}`,
        ]);
      } else {
        setVisibleSliceTimeSeriesRowIds([]);
      }
    }
  }, [
    hideTimeSeries,
    isAuthenticated,
    allRows,
    experimentId,
    initialSliceSearchTerm,
    initialTab,
    metric.id,
    visibleSliceTimeSeriesRowIds,
  ]);

  // Close all time series in Slices tab when baseline is not control
  useEffect(() => {
    if (localBaselineRow !== 0 && visibleSliceTimeSeriesRowIds.length > 0) {
      setVisibleSliceTimeSeriesRowIds([]);
    }
  }, [localBaselineRow, visibleSliceTimeSeriesRowIds.length]);

  const isFunnelMetric = isFactFunnelMetric(metric);

  return (
    <>
      <TabsContent value="overview">
        <MetricDrilldownOverview
          row={mainMetricRow}
          experimentId={experimentId}
          significanceThresholds={significanceThresholds}
          reportDate={reportDate}
          isLatestPhase={isLatestPhase}
          phase={phase}
          startDate={startDate}
          endDate={endDate}
          experimentStatus={experimentStatus}
          variations={variations}
          localBaselineRow={localBaselineRow}
          setLocalBaselineRow={setLocalBaselineRow}
          localVariationFilter={localVariationFilter}
          setLocalVariationFilter={setLocalVariationFilter}
          goalMetrics={goalMetrics}
          secondaryMetrics={secondaryMetrics}
          statsEngine={statsEngine}
          pValueCorrection={pValueCorrection}
          localDifferenceType={localDifferenceType}
          setLocalDifferenceType={setLocalDifferenceType}
          sequentialTestingEnabled={sequentialTestingEnabled}
          lookbackOverride={lookbackOverride}
          timeSeriesMessage={
            isReportContext
              ? "Time series data is not available for custom reports."
              : !hasDimensionTimeSeries
                ? "Configure 'Pre-computed SQL Dimensions' in Analysis Settings to generate time series for this dimension."
                : undefined
          }
          dimensionInfo={dimensionInfo}
        />
      </TabsContent>
      {isFunnelMetric && (
        <TabsContent value="funnel">
          <Box
            style={{
              // Cap the chart on tall screens but shrink with the viewport so
              // the modal's 95vh body never scrolls the x-axis step labels
              // below the fold.
              height: "min(440px, 55vh)",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <ExperimentFunnelChart
              metric={metric}
              results={results}
              variations={variations}
            />
          </Box>
        </TabsContent>
      )}
      {hasCompoundComponentUnits(metric, results) && (
        <TabsContent value="components">
          <Box mt="3">
            <CompoundComponentCounts
              metric={metric}
              results={results}
              variations={variations}
            />
          </Box>
        </TabsContent>
      )}
      {findingsSnapshot && findingsAnalysis && (
        <TabsContent value="findings">
          <MetricDrilldownFindings
            metric={metric}
            experimentId={experimentId}
            findings={findings ?? null}
            enabled={!!findingsEnabled}
            isLoading={!!findingsLoading}
            loadError={findingsError}
            snapshot={findingsSnapshot}
            analysis={findingsAnalysis}
            overallResult={findingsAnalysis.results?.[0]}
            variations={variations}
            variationFilter={localVariationFilter}
            setVariationFilter={setLocalVariationFilter}
            baselineRow={localBaselineRow}
            goalMetrics={goalMetrics}
            secondaryMetrics={secondaryMetrics}
            guardrailMetrics={guardrailMetrics}
            metricOverrides={metricOverrides}
            settingsForSnapshotMetrics={settingsForSnapshotMetrics}
            significanceThresholds={significanceThresholds}
            statsEngine={statsEngine}
            pValueCorrection={pValueCorrection}
            sequentialTestingEnabled={sequentialTestingEnabled}
            differenceType={localDifferenceType}
            status={experimentStatus}
            phase={phase}
            isLatestPhase={isLatestPhase}
            startDate={startDate}
            endDate={endDate}
            reportDate={reportDate}
            isTabActive
            findingsDimensionId={findingsDimensionId}
          />
        </TabsContent>
      )}
      <TabsContent value="slices">
        <MetricDrilldownSlices
          metric={metric}
          rows={allRows}
          results={results}
          differenceType={localDifferenceType}
          setDifferenceType={setLocalDifferenceType}
          statsEngine={statsEngine}
          baselineRow={localBaselineRow}
          setBaselineRow={setLocalBaselineRow}
          variationFilter={localVariationFilter}
          setVariationFilter={setLocalVariationFilter}
          experimentId={experimentId}
          significanceThresholds={significanceThresholds}
          phase={phase}
          variations={variations}
          startDate={startDate}
          endDate={endDate}
          reportDate={reportDate}
          isLatestPhase={isLatestPhase}
          pValueCorrection={pValueCorrection}
          sequentialTestingEnabled={sequentialTestingEnabled}
          experimentStatus={experimentStatus}
          initialSortBy={localSortBy}
          initialSortDirection={localSortDirection}
          searchTerm={sliceSearchTerm}
          setSearchTerm={setSliceSearchTerm}
          funnelStepIndex={funnelStepIndex}
          setFunnelStepIndex={setFunnelStepIndex}
          visibleTimeSeriesRowIds={visibleSliceTimeSeriesRowIds}
          setVisibleTimeSeriesRowIds={setVisibleSliceTimeSeriesRowIds}
          ssrPolyfills={ssrPolyfills}
          hideTimeSeries={hideTimeSeries}
          dimensionInfo={dimensionInfo}
        />
      </TabsContent>
      <TabsContent value="debug">
        <MetricDrilldownDebug
          row={mainMetricRow}
          metric={metric}
          significanceThresholds={significanceThresholds}
          statsEngine={statsEngine}
          differenceType={localDifferenceType}
          setDifferenceType={setLocalDifferenceType}
          baselineRow={localBaselineRow}
          setBaselineRow={setLocalBaselineRow}
          variationFilter={localVariationFilter}
          setVariationFilter={setLocalVariationFilter}
          experimentId={experimentId}
          phase={phase}
          variations={variations}
          startDate={startDate}
          endDate={endDate}
          reportDate={reportDate}
          isLatestPhase={isLatestPhase}
          pValueCorrection={pValueCorrection}
          sequentialTestingEnabled={sequentialTestingEnabled}
          experimentStatus={experimentStatus}
        />
      </TabsContent>
    </>
  );
};

const MetricDrilldownModal = ({
  row,
  close,
  initialTab = "overview",
  // useExperimentTableRows parameters
  results,
  goalMetrics,
  secondaryMetrics,
  guardrailMetrics,
  metricOverrides,
  settingsForSnapshotMetrics,
  customMetricSlices,
  ssrPolyfills,
  statsEngine,
  pValueCorrection,
  // Initial filter values
  differenceType,
  baselineRow = 0,
  variationFilter,
  // Experiment context
  experimentId,
  significanceThresholds,
  phase,
  experimentStatus,
  variations,
  startDate,
  endDate,
  reportDate,
  isLatestPhase,
  sequentialTestingEnabled,
  lookbackOverride,
  // Initial sorting state
  initialSortBy,
  initialSortDirection,
  // Slice-specific
  initialSliceSearchTerm,
  // Dimension info
  dimensionInfo,
  resultsFrom,
  findingsDimensionId,
  // Report context
  isReportContext: isReportContextProp,
  // Snapshot for report context (no parent SnapshotProvider)
  snapshot: snapshotProp,
}: MetricDrilldownModalProps) => {
  useBodyScrollLock(true);
  const { metric } = row;
  const isFunnelMetric = isFactFunnelMetric(metric);
  const { hasCommercialFeature } = useUser();

  // Check if the owning org has the feature (via SSR data), falling back to the current user's org
  const ownerHasMetricSlices =
    ssrPolyfills?.hasCommercialFeature("metric-slices") ||
    hasCommercialFeature("metric-slices");

  // Get snapshot from global snapshot context, to initialize LocalSnapshotProvider
  const {
    snapshot: parentSnapshot,
    dimensionless: parentDimensionless,
    experiment,
    phase: contextPhase,
    dimension: contextDimension,
    analysisSettings: parentAnalysisSettings,
  } = useSnapshot();

  // Use prop values when parent context is empty (report context)
  const effectiveSnapshot = parentSnapshot ?? snapshotProp;
  // Prefer the context dimension, then fall back to the snapshot's own dimension
  const effectiveDimension =
    contextDimension || effectiveSnapshot?.dimension || "";
  // Use contextPhase from snapshot context when available, otherwise use phase prop
  const effectivePhase = parentSnapshot ? contextPhase : phase;

  const isReportContext = isReportContextProp ?? false;
  const resultsRedesign = useResultsRedesign();

  const findingsSnapshot = getFindingsSnapshot(
    parentDimensionless,
    effectiveSnapshot,
  );
  const findingsAnalysis = getFindingsAnalysis(findingsSnapshot) ?? undefined;

  const {
    hasFeature: findingsEnabled,
    findings,
    isLoading: findingsLoading,
    error: findingsError,
  } = useDimensionFindings({
    experimentId: experiment?.id,
    snapshotId: findingsSnapshot?.id,
    enabled: resultsRedesign,
  });
  const metricFindingCount = (findings?.rows ?? []).filter(
    (r) => r.metricId === metric.id,
  ).length;
  // The panel needs both, and in report context there is no analysis.
  const showFindingsTab =
    resultsRedesign &&
    metricFindingCount > 0 &&
    !!findingsSnapshot &&
    !!findingsAnalysis;

  // Filters are initialized with parent values but then managed locally
  const [localBaselineRow, setLocalBaselineRow] = useState(baselineRow);
  const [localVariationFilter, setLocalVariationFilter] = useState<
    number[] | undefined
  >(variationFilter);
  const [localDifferenceType, setLocalDifferenceType] =
    useState<DifferenceType>(differenceType);
  const localSortBy = initialSortBy ?? null;
  const localSortDirection = initialSortDirection ?? null;

  const contentProps: MetricDrilldownContentProps = {
    findings,
    findingsEnabled,
    findingsLoading,
    findingsError,
    snapshot: findingsSnapshot,
    analysis: findingsAnalysis,
    row,
    metric,
    initialResults: results,
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    metricOverrides,
    settingsForSnapshotMetrics,
    customMetricSlices,
    ssrPolyfills,
    statsEngine,
    pValueCorrection,
    localBaselineRow,
    setLocalBaselineRow,
    localVariationFilter,
    setLocalVariationFilter,
    localDifferenceType,
    setLocalDifferenceType,
    experimentId,
    significanceThresholds,
    phase,
    experimentStatus,
    variations,
    startDate,
    endDate,
    reportDate,
    isLatestPhase,
    sequentialTestingEnabled,
    lookbackOverride,
    localSortBy,
    localSortDirection,
    initialSliceSearchTerm,
    initialTab,
    dimensionInfo,
    resultsFrom,
    findingsDimensionId,
    isReportContext,
  };

  return (
    <Tabs defaultValue={initialTab}>
      <ModalStandard
        open={true}
        header={
          <Link
            color="dark"
            href={getMetricLink(metric.id)}
            target="_blank"
            rel="noreferrer"
            className={revealsQuickEdit}
          >
            {/* Takes its link's hover underline, which an inline-flex box
                otherwise doesn't. */}
            <Flex
              as="span"
              display="inline-flex"
              align="center"
              gap="1"
              style={{ textDecoration: "inherit" }}
            >
              {metric.name}
              <OfficialBadge
                type="metric"
                managedBy={metric.managedBy || ""}
                iconSize="0.7em"
                mr="0"
              />
              <PiArrowSquareOut
                size={16}
                aria-label="Opens in a new tab"
                className={revealedByQuickEdit}
              />
            </Flex>
          </Link>
        }
        close={close}
        closeCta="Close"
        size="max"
        fitHeight
        onOpenAutoFocus={(e) => e.preventDefault()}
        trackingEventModalType="metric-details"
        trackingEventModalSource="results-table"
        aboveBody={
          <>
            {dimensionInfo ? (
              <Text
                size="4"
                weight="medium"
                style={{
                  color: "var(--color-text-high)",
                  display: "block",
                }}
              >
                Dimension:{" "}
                <span style={{ color: "var(--color-text-mid)" }}>
                  {dimensionInfo.name}={dimensionInfo.value}
                </span>
              </Text>
            ) : null}
            {metric.description ? (
              // The padding fits ExpandableTextBody's bleed, so it adds no scrollbar.
              <Box
                mt="1"
                mx="-2"
                px="2"
                py="1"
                maxHeight="30vh"
                overflowY="auto"
              >
                <ExpandableText>
                  <ExpandableTextBody lines={3}>
                    <Text
                      as="div"
                      size="2"
                      style={{ color: "var(--color-text-mid)" }}
                    >
                      <Markdown>{metric.description}</Markdown>
                    </Text>
                  </ExpandableTextBody>
                </ExpandableText>
              </Box>
            ) : null}

            <Flex gap="5" mt="2">
              <MetricDrilldownOwnerTags row={row} />
            </Flex>

            <TabsList mt="5">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              {isFunnelMetric && (
                <TabsTrigger value="funnel">Funnel</TabsTrigger>
              )}
              {hasCompoundComponentUnits(metric, results) && (
                <TabsTrigger value="components">Components</TabsTrigger>
              )}
              {showFindingsTab && (
                <TabsTrigger value="findings">
                  <Flex align="center" gap="1">
                    Findings
                    <Text color="gray">{metricFindingCount}</Text>
                  </Flex>
                </TabsTrigger>
              )}
              <TabsTrigger value="slices">
                <Flex align="center" gap="1">
                  Slices
                  {!ownerHasMetricSlices && (
                    <PaidFeatureBadge
                      commercialFeature="metric-slices"
                      useTip={false}
                    />
                  )}
                </Flex>
              </TabsTrigger>
              <TabsTrigger value="debug">Stats Adjustments</TabsTrigger>
            </TabsList>
          </>
        }
      >
        <Box className={styles.metricDrilldownModalBody}>
          <MetricDrilldownContext.Provider value={null}>
            {effectiveSnapshot ? (
              <LocalSnapshotProvider
                experiment={experiment}
                snapshot={effectiveSnapshot}
                phase={effectivePhase}
                dimension={effectiveDimension}
                initialAnalysisSettings={parentAnalysisSettings}
              >
                <MetricDrilldownContent {...contentProps} />
              </LocalSnapshotProvider>
            ) : (
              <MetricDrilldownContent {...contentProps} />
            )}
          </MetricDrilldownContext.Provider>
        </Box>
      </ModalStandard>
    </Tabs>
  );
};

export default MetricDrilldownModal;
