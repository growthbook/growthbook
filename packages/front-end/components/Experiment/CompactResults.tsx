import { FC, ReactElement, useMemo, useState, useEffect, useRef } from "react";
import { Flex, IconButton, Text } from "@radix-ui/themes";
import {
  ExperimentReportResultDimension,
  ExperimentReportVariation,
  MetricSnapshotSettings,
} from "shared/types/report";
import {
  CustomMetricSlice,
  ExperimentStatus,
  ExperimentType,
  MetricOverride,
} from "shared/types/experiment";
import {
  ExperimentSnapshotAnalysis,
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotInterface,
} from "shared/types/experiment-snapshot";
import {
  DifferenceType,
  PValueCorrection,
  SignificanceThresholds,
  StatsEngine,
} from "shared/types/stats";
import { FactTableDefinition } from "shared/types/fact-table";
import { PiArrowSquareOut, PiFunnelSimple } from "react-icons/pi";
import {
  expandMetricGroups,
  ExperimentMetricDefinition,
  getMetricLink,
  ExperimentSortBy,
  SetExperimentSortBy,
  isFactFunnelMetric,
  AdjustmentImpact,
} from "shared/experiments";
import Link from "@/ui/Link";
import { useExperimentTableRows } from "@/hooks/useExperimentTableRows";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  excludeFunnelSliceRows,
  ExperimentTableRow,
  NewMetricRowState,
} from "@/services/experiments";
import FunnelStepLabel from "@/components/Experiment/FunnelStepLabel";
import FunnelStepSliceLink, {
  funnelMetricHasSlices,
} from "@/components/Experiment/FunnelStepSliceLink";
import { QueryStatusData } from "@/components/Queries/RunQueriesButton";
import RadixTooltip from "@/ui/Tooltip";
import { SSRPolyfills } from "@/hooks/useSSRPolyfills";
import ResultsTable, {
  REDESIGN_EXPAND_CLEARANCE,
  REDESIGN_SLICE_INDENT,
} from "@/components/Experiment/ResultsTable";
import ResultsRowCaret from "@/components/Experiment/ResultsRowCaret";
import UIText from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import { OfficialBadge } from "@/components/Metrics/MetricName";
import { ReplacedMetricWarning } from "@/components/Metrics/MetricReplacement";
import { useMetricDrilldownContext } from "@/components/MetricDrilldown/useMetricDrilldownContext";
import StatsAdjustmentBadge, {
  useLargeAdjustmentImpacts,
} from "@/components/MetricDrilldown/StatsAdjustmentBadge";
import styles from "./CompactResults.module.scss";
import { ExperimentTab } from "./TabbedPage";
import MultipleExposureWarning from "./MultipleExposureWarning";
import DataQualityWarning from "./DataQualityWarning";
import ClusterReliabilityWarning from "./ClusterReliabilityWarning";

const getResultRowKey = (row: ExperimentTableRow) =>
  `${row.resultGroup}:${row.metric.id}`;

const CompactResults: FC<{
  experimentId: string;
  significanceThresholds: SignificanceThresholds;
  editMetrics?: () => void;
  newMetricStates?: Map<string, NewMetricRowState>;
  onViewNewMetricsUpdateQueries?: () => void;
  variations: ExperimentReportVariation[];
  variationFilter?: number[];
  setVariationFilter?: (variationFilter: number[]) => void;
  baselineRow?: number;
  multipleExposures?: number;
  results: ExperimentReportResultDimension;
  queryStatusData?: QueryStatusData;
  reportDate: Date;
  startDate: string;
  endDate: string;
  isLatestPhase: boolean;
  phase: number;
  status: ExperimentStatus;
  goalMetrics: string[];
  secondaryMetrics: string[];
  guardrailMetrics: string[];
  metricOverrides: MetricOverride[];
  id: string;
  statsEngine: StatsEngine;
  pValueCorrection?: PValueCorrection;
  settingsForSnapshotMetrics?: MetricSnapshotSettings[];
  sequentialTestingEnabled?: boolean;
  differenceType: DifferenceType;
  metricTagFilter?: string[];
  metricsFilter?: string[];
  sliceTagsFilter?: string[];
  isTabActive: boolean;
  setTab?: (tab: ExperimentTab) => void;
  mainTableOnly?: boolean;
  // Off where the page already reports the experiment's health.
  showHealthWarnings?: boolean;
  noStickyHeader?: boolean;
  noTooltip?: boolean;
  experimentType?: ExperimentType;
  ssrPolyfills?: SSRPolyfills;
  customMetricSlices?: Array<{
    slices: Array<{
      column: string;
      levels: string[];
    }>;
  }>;
  sortBy?: ExperimentSortBy;
  setSortBy?: SetExperimentSortBy;
  sortDirection?: "asc" | "desc" | null;
  setSortDirection?: (d: "asc" | "desc" | null) => void;
  analysisBarSettings?: {
    variationFilter: number[];
  };
  redesign?: { showValue: boolean };
  setBaselineRow?: (baselineRow: number) => void;
  snapshot?: ExperimentSnapshotInterface;
  analysis?: ExperimentSnapshotAnalysis;
  setAnalysisSettings?: (
    settings: ExperimentSnapshotAnalysisSettings | null,
  ) => void;
  mutate?: () => Promise<unknown>;
  setDifferenceType?: (differenceType: DifferenceType) => void;
  onRowClick?: (
    row: ExperimentTableRow,
    dimensionInfo?: { name: string; value: string },
  ) => void;
}> = ({
  experimentId,
  significanceThresholds,
  editMetrics,
  newMetricStates,
  onViewNewMetricsUpdateQueries,
  variations,
  variationFilter,
  setVariationFilter,
  baselineRow = 0,
  multipleExposures = 0,
  results,
  queryStatusData,
  reportDate,
  startDate,
  endDate,
  isLatestPhase,
  phase,
  status,
  goalMetrics,
  guardrailMetrics,
  secondaryMetrics,
  metricOverrides,
  id,
  statsEngine,
  pValueCorrection,
  settingsForSnapshotMetrics,
  sequentialTestingEnabled,
  differenceType,
  metricTagFilter,
  metricsFilter,
  sliceTagsFilter,
  isTabActive,
  setTab,
  mainTableOnly,
  showHealthWarnings = true,
  noStickyHeader,
  noTooltip,
  experimentType,
  ssrPolyfills,
  customMetricSlices,
  sortBy,
  setSortBy,
  sortDirection,
  setSortDirection,
  analysisBarSettings,
  redesign,
  setBaselineRow,
  snapshot,
  analysis,
  setAnalysisSettings,
  mutate,
  setDifferenceType,
  onRowClick,
}) => {
  const {
    getExperimentMetricById: _getExperimentMetricById,
    getFactTableById: _getFactTableById,
    metricGroups: _metricGroups,
  } = useDefinitions();

  const getExperimentMetricById =
    ssrPolyfills?.getExperimentMetricById || _getExperimentMetricById;
  const getFactTableById = ssrPolyfills?.getFactTableById || _getFactTableById;
  const metricGroups = ssrPolyfills?.metricGroups || _metricGroups;

  const [totalUsers] = useMemo(() => {
    let totalUsers = 0;
    results?.variations?.forEach((v) => {
      totalUsers += v.users;
    });
    return [totalUsers];
  }, [results]);

  const [expandedMetrics, setExpandedMetrics] = useState<
    Record<string, boolean>
  >({});
  const toggleExpandedMetric = (
    metricId: string,
    resultGroup: "goal" | "secondary" | "guardrail",
  ) => {
    const key = `${metricId}:${resultGroup}`;
    setExpandedMetrics((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const { rows, getChildRowCounts } = useExperimentTableRows({
    results,
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    metricOverrides,
    ssrPolyfills,
    customMetricSlices,
    metricTagFilter,
    metricsFilter,
    sliceTagsFilter,
    sortBy,
    sortDirection,
    analysisBarSettings,
    settingsForSnapshotMetrics,
    shouldShowMetricSlices: true,
    enableExpansion: true,
    expandedMetrics,
    newMetricStates,
  });

  const drilldownContext = useMetricDrilldownContext();
  const getStatsAdjustmentImpacts = useLargeAdjustmentImpacts({
    rows,
    getKey: getResultRowKey,
    baselineRow,
    variationFilter,
    statsEngine,
    differenceType,
    significanceThresholds,
    ssrPolyfills,
  });
  const onStatsAdjustmentClick = drilldownContext
    ? (row: ExperimentTableRow) =>
        drilldownContext.openDrilldown(row, { initialTab: "debug" })
    : undefined;

  const expandedGoals = useMemo(
    () =>
      expandMetricGroups(
        goalMetrics,
        ssrPolyfills?.metricGroups || metricGroups,
      ),
    [goalMetrics, metricGroups, ssrPolyfills?.metricGroups],
  );
  const expandedSecondaries = useMemo(
    () =>
      expandMetricGroups(
        secondaryMetrics,
        ssrPolyfills?.metricGroups || metricGroups,
      ),
    [secondaryMetrics, metricGroups, ssrPolyfills?.metricGroups],
  );
  const expandedGuardrails = useMemo(
    () =>
      expandMetricGroups(
        guardrailMetrics,
        ssrPolyfills?.metricGroups || metricGroups,
      ),
    [guardrailMetrics, metricGroups, ssrPolyfills?.metricGroups],
  );

  // Calculate pre-filtered metric count (allMetrics) for "No metrics" message
  const totalMetricsCount = useMemo(() => {
    const allExpandedIds = [
      ...expandedGoals,
      ...expandedSecondaries,
      ...expandedGuardrails,
    ];
    const allMetricsMap = new Map<string, ExperimentMetricDefinition>();
    allExpandedIds.forEach((id) => {
      const metric = getExperimentMetricById(id);
      if (metric && !allMetricsMap.has(id)) {
        allMetricsMap.set(id, metric);
      }
    });
    return allMetricsMap.size;
  }, [
    expandedGoals,
    expandedSecondaries,
    expandedGuardrails,
    getExperimentMetricById,
  ]);

  // Track previous sliceTagsFilter to detect when it goes from non-empty to empty
  const prevSliceTagsFilterRef = useRef<string[] | undefined>(sliceTagsFilter);

  // Auto-expand all metrics when slice tags are selected, collapse when slice filters are cleared
  useEffect(() => {
    const allMetricIds = [
      ...expandedGoals,
      ...expandedSecondaries,
      ...expandedGuardrails,
    ];

    const prevHadSliceFilters =
      prevSliceTagsFilterRef.current &&
      prevSliceTagsFilterRef.current.length > 0;
    const currentHasSliceFilters =
      sliceTagsFilter && sliceTagsFilter.length > 0;

    if (currentHasSliceFilters) {
      // Expand all metrics for all result groups when slice filter is active
      const newExpandedMetrics: Record<string, boolean> = {};
      allMetricIds.forEach((metricId) => {
        ["goal", "secondary", "guardrail"].forEach((resultGroup) => {
          const key = `${metricId}:${resultGroup}`;
          newExpandedMetrics[key] = true;
        });
      });

      setExpandedMetrics((prev) => ({
        ...prev,
        ...newExpandedMetrics,
      }));
    } else if (prevHadSliceFilters && !currentHasSliceFilters) {
      // Collapse all metrics when slice filters go from non-empty to empty
      const collapsedMetrics: Record<string, boolean> = {};
      allMetricIds.forEach((metricId) => {
        ["goal", "secondary", "guardrail"].forEach((resultGroup) => {
          const key = `${metricId}:${resultGroup}`;
          collapsedMetrics[key] = false;
        });
      });

      setExpandedMetrics((prev) => ({
        ...prev,
        ...collapsedMetrics,
      }));
    }

    // Update ref for next render
    prevSliceTagsFilterRef.current = sliceTagsFilter;
  }, [sliceTagsFilter, expandedGoals, expandedSecondaries, expandedGuardrails]);

  const isBandit = experimentType === "multi-armed-bandit";

  // Filter rows based on expansion state when there's no slice filter
  const hasSliceFilter = sliceTagsFilter && sliceTagsFilter.length > 0;
  const filteredRows = useMemo(() => {
    const visibleRows = excludeFunnelSliceRows(rows);
    if (hasSliceFilter) {
      // When filter is active, use isHiddenByFilter from the hook
      return visibleRows;
    }
    // When no filter, filter out slice rows that aren't expanded
    return visibleRows.filter((row) => {
      if (!row.isChildRow) return true; // Always include parent rows
      // Check if parent metric is expanded
      if (row.parentRowId) {
        const expandedKey = `${row.parentRowId}:${row.resultGroup}`;
        return !!expandedMetrics?.[expandedKey];
      }
      return true;
    });
  }, [rows, hasSliceFilter, expandedMetrics]);

  return (
    <>
      {!mainTableOnly && showHealthWarnings && (
        <>
          <Flex direction="column" gap="2" mx="3">
            {experimentType !== "multi-armed-bandit" && (
              <DataQualityWarning
                results={results}
                variations={variations}
                linkToHealthTab
                setTab={setTab}
                isBandit={isBandit}
                snapshot={snapshot}
              />
            )}
            <MultipleExposureWarning
              totalUsers={
                snapshot?.settings?.isClusterExperiment &&
                snapshot?.health?.subUnitMultipleExposures
                  ? snapshot.health.subUnitMultipleExposures.totalSubUnits
                  : totalUsers
              }
              multipleExposures={
                snapshot?.settings?.isClusterExperiment &&
                snapshot?.health?.subUnitMultipleExposures
                  ? snapshot.health.subUnitMultipleExposures
                      .multipleExposedSubUnits
                  : multipleExposures
              }
              experimentType={experimentType}
              isClusterExperiment={!!snapshot?.settings?.isClusterExperiment}
              error={
                snapshot?.settings?.isClusterExperiment
                  ? snapshot?.health?.subUnitMultipleExposures?.error
                  : undefined
              }
            />
          </Flex>
        </>
      )}
      {/* The unhealthy banner doesn't cover cluster reliability, so this stays
          when the warnings above give way to it. */}
      {!mainTableOnly && (
        <ClusterReliabilityWarning
          snapshot={snapshot}
          variations={variations}
        />
      )}

      {expandedGoals.length ? (
        <ResultsTable
          experimentId={experimentId}
          significanceThresholds={significanceThresholds}
          dateCreated={reportDate}
          isLatestPhase={isLatestPhase}
          phase={phase}
          startDate={startDate}
          endDate={endDate}
          status={status}
          queryStatusData={queryStatusData}
          variations={variations}
          variationFilter={variationFilter}
          setVariationFilter={setVariationFilter}
          baselineRow={baselineRow}
          rows={filteredRows.filter((r) => r.resultGroup === "goal")}
          onRowClick={onRowClick}
          id={id}
          resultGroup="goal"
          redesign={redesign}
          tableRowAxis="metric"
          labelHeader={
            experimentType !== "multi-armed-bandit"
              ? "Goal Metrics"
              : "Decision Metric"
          }
          editMetrics={
            experimentType !== "multi-armed-bandit" ? editMetrics : undefined
          }
          onViewNewMetricsUpdateQueries={onViewNewMetricsUpdateQueries}
          statsEngine={statsEngine}
          sequentialTestingEnabled={sequentialTestingEnabled}
          pValueCorrection={pValueCorrection}
          differenceType={differenceType}
          setDifferenceType={setDifferenceType}
          totalMetricsCount={totalMetricsCount}
          renderLabelColumn={getRenderLabelColumn({
            expandedMetrics,
            toggleExpandedMetric,
            getExperimentMetricById,
            getFactTableById,
            shouldShowMetricSlices: true,
            getChildRowCounts,
            sliceTagsFilter,
            customMetricSlices,
            redesign: !!redesign,
            getStatsAdjustmentImpacts,
            onStatsAdjustmentClick,
          })}
          isTabActive={isTabActive}
          noStickyHeader={noStickyHeader}
          noTooltip={noTooltip}
          isBandit={isBandit}
          isGoalMetrics={true}
          ssrPolyfills={ssrPolyfills}
          isHoldout={experimentType === "holdout"}
          sortBy={sortBy}
          setSortBy={setSortBy}
          sortDirection={sortDirection}
          setSortDirection={setSortDirection}
          setBaselineRow={setBaselineRow}
          snapshot={snapshot}
          analysis={analysis}
          setAnalysisSettings={setAnalysisSettings}
          mutate={mutate}
        />
      ) : null}

      {!mainTableOnly && expandedSecondaries.length ? (
        <div className="mt-4">
          <ResultsTable
            experimentId={experimentId}
            significanceThresholds={significanceThresholds}
            dateCreated={reportDate}
            isLatestPhase={isLatestPhase}
            phase={phase}
            startDate={startDate}
            endDate={endDate}
            status={status}
            queryStatusData={queryStatusData}
            variations={variations}
            variationFilter={variationFilter}
            setVariationFilter={setVariationFilter}
            baselineRow={baselineRow}
            rows={filteredRows.filter((r) => r.resultGroup === "secondary")}
            onRowClick={onRowClick}
            id={id}
            resultGroup="secondary"
            redesign={redesign}
            tableRowAxis="metric"
            labelHeader="Secondary Metrics"
            editMetrics={editMetrics}
            onViewNewMetricsUpdateQueries={onViewNewMetricsUpdateQueries}
            statsEngine={statsEngine}
            sequentialTestingEnabled={sequentialTestingEnabled}
            pValueCorrection={pValueCorrection}
            differenceType={differenceType}
            setDifferenceType={setDifferenceType}
            totalMetricsCount={totalMetricsCount}
            renderLabelColumn={getRenderLabelColumn({
              expandedMetrics,
              toggleExpandedMetric,
              getExperimentMetricById,
              getFactTableById,
              shouldShowMetricSlices: true,
              getChildRowCounts,
              sliceTagsFilter,
              customMetricSlices,
              redesign: !!redesign,
              getStatsAdjustmentImpacts,
              onStatsAdjustmentClick,
            })}
            isTabActive={isTabActive}
            noStickyHeader={noStickyHeader}
            noTooltip={noTooltip}
            isBandit={isBandit}
            ssrPolyfills={ssrPolyfills}
            isHoldout={experimentType === "holdout"}
            sortBy={sortBy}
            setSortBy={setSortBy}
            sortDirection={sortDirection}
            setSortDirection={setSortDirection}
            setBaselineRow={setBaselineRow}
            snapshot={snapshot}
            analysis={analysis}
            setAnalysisSettings={setAnalysisSettings}
            mutate={mutate}
          />
        </div>
      ) : null}

      {!mainTableOnly && expandedGuardrails.length ? (
        <div className="mt-4">
          <ResultsTable
            experimentId={experimentId}
            significanceThresholds={significanceThresholds}
            dateCreated={reportDate}
            isLatestPhase={isLatestPhase}
            phase={phase}
            startDate={startDate}
            endDate={endDate}
            status={status}
            queryStatusData={queryStatusData}
            variations={variations}
            variationFilter={variationFilter}
            setVariationFilter={setVariationFilter}
            baselineRow={baselineRow}
            rows={filteredRows.filter((r) => r.resultGroup === "guardrail")}
            onRowClick={onRowClick}
            id={id}
            resultGroup="guardrail"
            redesign={redesign}
            tableRowAxis="metric"
            labelHeader="Guardrail Metrics"
            editMetrics={editMetrics}
            onViewNewMetricsUpdateQueries={onViewNewMetricsUpdateQueries}
            statsEngine={statsEngine}
            sequentialTestingEnabled={sequentialTestingEnabled}
            pValueCorrection={pValueCorrection}
            differenceType={differenceType}
            setDifferenceType={setDifferenceType}
            totalMetricsCount={totalMetricsCount}
            renderLabelColumn={getRenderLabelColumn({
              expandedMetrics,
              toggleExpandedMetric,
              getExperimentMetricById,
              getFactTableById,
              shouldShowMetricSlices: true,
              getChildRowCounts,
              sliceTagsFilter,
              customMetricSlices,
              redesign: !!redesign,
              getStatsAdjustmentImpacts,
              onStatsAdjustmentClick,
            })}
            isTabActive={isTabActive}
            noStickyHeader={noStickyHeader}
            noTooltip={noTooltip}
            isBandit={isBandit}
            ssrPolyfills={ssrPolyfills}
            isHoldout={experimentType === "holdout"}
            sortBy={sortBy}
            setSortBy={setSortBy}
            sortDirection={sortDirection}
            setSortDirection={setSortDirection}
            setBaselineRow={setBaselineRow}
            snapshot={snapshot}
            analysis={analysis}
            setAnalysisSettings={setAnalysisSettings}
            mutate={mutate}
          />
        </div>
      ) : (
        <></>
      )}
    </>
  );
};
export default CompactResults;

export function getRenderLabelColumn({
  expandedMetrics,
  toggleExpandedMetric,
  getFactTableById,
  shouldShowMetricSlices,
  getChildRowCounts,
  sliceTagsFilter,
  customMetricSlices,
  redesign = false,
  getStatsAdjustmentImpacts,
  onStatsAdjustmentClick,
}: {
  expandedMetrics?: Record<string, boolean>;
  toggleExpandedMetric?: (
    metricId: string,
    resultGroup: "goal" | "secondary" | "guardrail",
  ) => void;
  getExperimentMetricById?: (id: string) => null | ExperimentMetricDefinition;
  getFactTableById?: (id: string) => null | FactTableDefinition;
  shouldShowMetricSlices?: boolean;
  getChildRowCounts?: (metricId: string) => number;
  sliceTagsFilter?: string[];
  customMetricSlices?: CustomMetricSlice[];
  // The results redesign names each slice on one line, as "column: value".
  redesign?: boolean;
  getStatsAdjustmentImpacts?: (row: ExperimentTableRow) => AdjustmentImpact[];
  onStatsAdjustmentClick?: (row: ExperimentTableRow) => void;
}) {
  // Resolved per metric rather than per row: a step row only links to the
  // drilldown when the funnel actually has slices to show there.
  const funnelSlicesByMetricId = new Map<string, boolean>();
  const hasFunnelSlices = (metric: ExperimentMetricDefinition): boolean => {
    const cached = funnelSlicesByMetricId.get(metric.id);
    if (cached !== undefined) return cached;
    const hasSlices = getFactTableById
      ? funnelMetricHasSlices({
          metric,
          customMetricSlices,
          getFactTableById,
        })
      : false;
    funnelSlicesByMetricId.set(metric.id, hasSlices);
    return hasSlices;
  };

  return function renderLabelColumn({
    label,
    metric,
    row,
    maxRows,
    location,
    ownRow,
  }: {
    label: string | ReactElement;
    metric: ExperimentMetricDefinition;
    row?: ExperimentTableRow;
    maxRows?: number;
    location?: "goal" | "secondary" | "guardrail";
    ownRow?: boolean;
  }) {
    const expandedKey = `${metric.id}:${location}`;
    const isExpanded = !!expandedMetrics?.[expandedKey];

    const isSliceRow = !!row?.isSliceRow;
    const isFunnelStepRow = row?.childRowType === "funnelStep";

    // Funnel step row
    if (isFunnelStepRow) {
      return (
        <Flex justify="between" align="start" width="100%">
          <FunnelStepLabel
            label={label}
            row={row}
            redesign={redesign}
            indent={redesign ? REDESIGN_SLICE_INDENT : undefined}
          />
          {hasFunnelSlices(row.metric) && <FunnelStepSliceLink row={row} />}
        </Flex>
      );
    }

    if (isSliceRow && redesign) {
      return (
        <Flex
          align="baseline"
          gap="1"
          style={{
            position: "relative",
            paddingLeft: REDESIGN_SLICE_INDENT,
            minWidth: 0,
          }}
        >
          {row?.sliceLevels
            ? row.sliceLevels.map((dl, index) => (
                <Flex
                  align="baseline"
                  gap="1"
                  key={`${dl.column}-${index}`}
                  style={{ minWidth: 0 }}
                >
                  <UIText weight="regular" color="text-mid" whiteSpace="nowrap">
                    {dl.column}:
                  </UIText>
                  {dl.levels.length ? (
                    <TruncatedText
                      text={dl.levels[0]}
                      weight="semibold"
                      color="text-high"
                    />
                  ) : (
                    <UIText
                      weight="semibold"
                      color="text-high"
                      whiteSpace="nowrap"
                    >
                      <span style={{ fontVariant: "small-caps" }}>
                        {dl.datatype === "string" ? "other" : "null"}
                      </span>
                    </UIText>
                  )}
                  {index < (row.sliceLevels?.length || 0) - 1 ? (
                    <UIText weight="regular" color="text-mid">
                      +
                    </UIText>
                  ) : null}
                </Flex>
              ))
            : label}
        </Flex>
      );
    }

    if (isSliceRow) {
      return (
        <div className="pl-4" style={{ position: "relative" }}>
          <div
            className="ml-2 font-weight-bold"
            style={{
              display: "-webkit-box",
              WebkitLineClamp: 1,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
              color: "var(--color-text-mid)",
            }}
          >
            {row?.isSliceRow && row.sliceLevels ? (
              <>
                {row.sliceLevels.map((dl, index) => {
                  const content = (() => {
                    if (dl.levels.length === 0) {
                      const emptyValue =
                        dl.datatype === "string" ? "other" : "null";
                      return (
                        <>
                          {dl.column}:{" "}
                          <span
                            style={{
                              fontVariant: "small-caps",
                              fontWeight: 600,
                            }}
                          >
                            {emptyValue}
                          </span>
                        </>
                      );
                    }
                    const value = dl.levels[0];
                    if (dl.datatype === "boolean") {
                      return (
                        <>
                          {dl.column}:{" "}
                          <span
                            style={{
                              fontVariant: "small-caps",
                              fontWeight: 600,
                            }}
                          >
                            {value}
                          </span>
                        </>
                      );
                    }
                    return value;
                  })();

                  return (
                    <span key={`${dl.column}-${index}`}>
                      {content}
                      {index < (row.sliceLevels?.length || 0) - 1 && (
                        <span> + </span>
                      )}
                    </span>
                  );
                })}
              </>
            ) : (
              label
            )}
          </div>
          <div className="ml-2 text-muted small">
            {row?.sliceLevels?.map((dl) => dl.column).join(" + ")}
          </div>
        </div>
      );
    }

    const childRowCount =
      shouldShowMetricSlices && getChildRowCounts
        ? getChildRowCounts(metric.id)
        : 0;
    const hasSlices = childRowCount > 0;
    const shouldShowExpandButton =
      toggleExpandedMetric &&
      hasSlices &&
      !row?.labelOnly &&
      !sliceTagsFilter?.length;

    const funnelIcon = isFactFunnelMetric(metric) ? (
      <PiFunnelSimple
        size={14}
        style={{
          marginLeft: 4,
          // "middle" centers on x-height, leaving the icon low against the
          // Title Case label; nudge to sit on the cap-height center.
          verticalAlign: "-0.15em",
          color: "var(--color-text-mid)",
        }}
      />
    ) : null;

    const statsAdjustmentImpacts = row
      ? (getStatsAdjustmentImpacts?.(row) ?? [])
      : [];
    // With a badge, the icon follows it so the badge sits right after the
    // name instead of after the icon's reserved space.
    const externalLinkIcon = (
      <PiArrowSquareOut className={styles.metricExternalLinkIcon} size={14} />
    );
    const inlineExternalLinkIcon = statsAdjustmentImpacts.length
      ? null
      : externalLinkIcon;

    // Render non-slice metric
    return (
      <>
        {/* On a row of its own the name sits at the section header's gutter;
            sharing a row, it keeps the indent that clears the chevron. */}
        <div className={redesign && ownRow ? undefined : "pl-3"}>
          <span
            className={redesign && ownRow ? undefined : "ml-2"}
            style={{
              ...(maxRows
                ? {
                    display: "-webkit-box",
                    WebkitLineClamp: maxRows,
                    WebkitBoxOrient: "vertical",
                    overflow: "hidden",
                  }
                : {}),
              ...(redesign && ownRow && shouldShowExpandButton
                ? { paddingLeft: REDESIGN_EXPAND_CLEARANCE }
                : {}),
            }}
          >
            {shouldShowExpandButton ? (
              <div
                style={{
                  position: "absolute",
                  left: 7,
                  top: 0,
                  bottom: 0,
                  display: "flex",
                  alignItems: "center",
                }}
              >
                <RadixTooltip
                  content={
                    isFactFunnelMetric(metric)
                      ? isExpanded
                        ? "Collapse funnel steps"
                        : "Expand funnel steps"
                      : isExpanded
                        ? "Collapse metric slices"
                        : "Expand metric slices"
                  }
                  side="top"
                >
                  <IconButton
                    size="1"
                    variant="ghost"
                    radius="full"
                    aria-label={
                      isFactFunnelMetric(metric)
                        ? isExpanded
                          ? "Collapse funnel steps"
                          : "Expand funnel steps"
                        : isExpanded
                          ? "Collapse metric slices"
                          : "Expand metric slices"
                    }
                    onClick={
                      row?.labelOnly || sliceTagsFilter?.includes("overall")
                        ? undefined
                        : () =>
                            toggleExpandedMetric(metric.id, location || "goal")
                    }
                    disabled={
                      row?.labelOnly || sliceTagsFilter?.includes("overall")
                    }
                  >
                    <ResultsRowCaret open={isExpanded} redesign={redesign} />
                  </IconButton>
                </RadixTooltip>
              </div>
            ) : null}
            <span
              style={{
                lineHeight: "1.1em",
                wordBreak: "break-word",
                overflowWrap: "anywhere",
                color: "var(--color-text-high)",
              }}
            >
              <Text weight="bold" className={styles.metricLabel}>
                {/* Ensure the external icon is never shown alone in a single line */}
                {typeof label === "string" ? (
                  <Link
                    color="dark"
                    weight="bold"
                    href={getMetricLink(metric.id)}
                    target="_blank"
                  >
                    {label.includes(" ")
                      ? label.slice(0, label.lastIndexOf(" ") + 1)
                      : ""}
                    <span className={styles.metricLabelLastWord}>
                      {label.includes(" ")
                        ? label.slice(label.lastIndexOf(" ") + 1)
                        : label}
                      {funnelIcon}
                      <OfficialBadge
                        type="metric"
                        managedBy={metric.managedBy || ""}
                        color="var(--blue-11)"
                        disableTooltip={false}
                        leftGap={false}
                      />
                      {inlineExternalLinkIcon}
                    </span>
                  </Link>
                ) : (
                  <Link
                    color="dark"
                    weight="bold"
                    href={getMetricLink(metric.id)}
                    target="_blank"
                  >
                    {label}
                    {funnelIcon}
                    <OfficialBadge
                      type="metric"
                      managedBy={metric.managedBy || ""}
                      color="var(--blue-11)"
                      disableTooltip={false}
                      leftGap={false}
                    />
                    {inlineExternalLinkIcon}
                  </Link>
                )}
              </Text>
              {row?.replacedByMetricName ? (
                <ReplacedMetricWarning name={row.replacedByMetricName} />
              ) : null}
              {row && statsAdjustmentImpacts.length ? (
                <StatsAdjustmentBadge
                  impacts={statsAdjustmentImpacts}
                  trailing={externalLinkIcon}
                  onClick={
                    onStatsAdjustmentClick
                      ? () => onStatsAdjustmentClick(row)
                      : undefined
                  }
                />
              ) : null}
            </span>
          </span>
        </div>
      </>
    );
  };
}
