import { Fragment, ReactNode, useCallback, useEffect, useMemo } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiChartBar } from "react-icons/pi";
import {
  ExperimentReportResultDimension,
  ExperimentReportVariation,
  MetricSnapshotSettings,
} from "shared/types/report";
import {
  ExperimentSnapshotInterface,
  ExperimentSnapshotAnalysis,
} from "shared/types/experiment-snapshot";
import {
  DifferenceType,
  PValueCorrection,
  SignificanceThresholds,
  StatsEngine,
} from "shared/types/stats";
import { ExperimentStatus, MetricOverride } from "shared/types/experiment";
import { ExperimentMetricDefinition } from "shared/experiments";
import { useDefinitions } from "@/services/DefinitionsContext";
import { getDimensionDisplayName } from "@/components/Dimensions/DimensionChooser";
import ResultsTable, {
  REDESIGN_DIMENSION_VALUE_INDENT,
  RESULTS_TABLE_COLUMNS,
} from "@/components/Experiment/ResultsTable";
import resultsTableStyles from "@/components/Experiment/ResultsTable.module.scss";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import TruncatedText from "@/ui/TruncatedText";
import LoadingSpinner from "@/components/LoadingSpinner";
import EmptyStateMessage from "@/components/EmptyStateMessage";
import { useMetricDrilldownContext } from "@/components/MetricDrilldown/MetricDrilldownContext";
import { getFilteredExperimentMetrics } from "@/hooks/useExperimentDimensionRows";
import { filterMetricsByTags } from "@/hooks/useExperimentTableRows";
import PremiumEmptyState from "@/components/PremiumEmptyState";
import { ExperimentTableRow } from "@/services/experiments";
import {
  DimensionFindingsStatus,
  ResolvedDimensionFindings,
} from "@/types/dimension-findings";
import useFindingsRows from "./useFindingsRows";
import useDimensionBreakdownSnapshot from "./useDimensionBreakdownSnapshot";
import FindingsEmptyState from "./FindingsEmptyState";
import FindingsRunCallout from "./FindingsRunCallout";
import { getFindingsRunState } from "./findingsRunState";

const RESULT_GROUP_LABELS = {
  goal: "Goal Metrics",
  secondary: "Secondary Metrics",
  guardrail: "Guardrail Metrics",
} as const;

const RESULT_GROUPS = ["goal", "secondary", "guardrail"] as const;

const METRIC_NAME_INDENT = 6;

export type FindingsResultsProps = {
  experimentId: string;
  findings: ResolvedDimensionFindings | null;
  // The newest run for this phase, which may be newer than `findings` — that
  // gap is what the status callout reports as "updating".
  latest?: DimensionFindingsStatus | null;
  enabled: boolean;
  isLoading: boolean;
  loadError?: Error;
  snapshot: ExperimentSnapshotInterface;
  analysis: ExperimentSnapshotAnalysis;
  overallResult: ExperimentReportResultDimension | undefined;
  variations: ExperimentReportVariation[];
  variationFilter?: number[];
  setVariationFilter?: (variationFilter: number[]) => void;
  baselineRow: number;
  goalMetrics: string[];
  secondaryMetrics: string[];
  guardrailMetrics: string[];
  metricOverrides?: MetricOverride[];
  settingsForSnapshotMetrics?: MetricSnapshotSettings[];
  significanceThresholds: SignificanceThresholds;
  // The engine the page is configured for. The one a finding was measured
  // with comes off the rows, and the two differing is what the notice says.
  statsEngine: StatsEngine;
  pValueCorrection?: PValueCorrection;
  sequentialTestingEnabled?: boolean;
  differenceType: DifferenceType;
  status?: ExperimentStatus;
  phase: number;
  isLatestPhase: boolean;
  startDate: string;
  endDate: string;
  reportDate: Date;
  isTabActive: boolean;
  metricsFilter?: string[];
  metricTagFilter?: string[];
  metricIdFilter?: string;
  expandNonFindings?: boolean;
  hideGroupHeader?: boolean;
  // Off inside the metric drilldown, which is where a row click would lead.
  enableDrilldown?: boolean;
  // Set where the table scrolls inside something other than the page.
  noStickyHeader?: boolean;
  // Drops the leading metric-name column, for a view already scoped to one
  // metric.
  hideMetricColumn?: boolean;
  showIntro?: boolean;
  dimensionFilter?: string;
  tableIdPrefix?: string;
};

export default function FindingsResults({
  experimentId,
  findings,
  latest = null,
  enabled,
  isLoading,
  loadError,
  snapshot,
  analysis,
  overallResult,
  variations,
  variationFilter,
  setVariationFilter,
  baselineRow,
  goalMetrics,
  secondaryMetrics,
  guardrailMetrics,
  metricOverrides,
  settingsForSnapshotMetrics,
  significanceThresholds,
  statsEngine,
  pValueCorrection,
  sequentialTestingEnabled,
  differenceType,
  status,
  phase,
  isLatestPhase,
  startDate,
  endDate,
  reportDate,
  isTabActive,
  metricsFilter,
  metricTagFilter,
  metricIdFilter,
  expandNonFindings = false,
  hideGroupHeader = false,
  enableDrilldown = true,
  noStickyHeader = false,
  hideMetricColumn = false,
  showIntro = true,
  dimensionFilter,
  tableIdPrefix = "",
}: FindingsResultsProps) {
  const { getExperimentMetricById, dimensions, metricGroups } =
    useDefinitions();
  const resolveDimensionName = useCallback(
    (id: string) => dimensions.find((d) => d.id === id)?.name,
    [dimensions],
  );

  const findingsColumns = useMemo(
    () =>
      hideMetricColumn
        ? RESULTS_TABLE_COLUMNS.filter(
            (col) => col !== "Metric & Variation Names",
          )
        : undefined,
    [hideMetricColumn],
  );

  // The same two steps the dimension breakdown takes: expand groups and apply
  // the Metrics filter, then drop what the Tags filter excludes.
  const expandedMetrics = useMemo(() => {
    const { expandedGoals, expandedSecondaries, expandedGuardrails } =
      getFilteredExperimentMetrics({
        goalMetrics,
        secondaryMetrics,
        guardrailMetrics,
        metricsFilter,
        metricGroups,
      });
    const byTag = (metricIds: string[]) =>
      filterMetricsByTags(
        metricIds
          .map(getExperimentMetricById)
          .filter((m): m is ExperimentMetricDefinition => !!m),
        metricTagFilter,
      );
    return {
      goal: byTag(expandedGoals),
      secondary: byTag(expandedSecondaries),
      guardrail: byTag(expandedGuardrails),
    };
  }, [
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    metricsFilter,
    metricTagFilter,
    metricGroups,
    getExperimentMetricById,
  ]);

  const findingsBaselineRow = 0;
  const findingsDifferenceType: DifferenceType = "relative";
  const analysisStatsEngine: StatsEngine =
    analysis.settings?.statsEngine ?? statsEngine;
  const findingsStatsEngine: StatsEngine = (findings?.rows ?? []).some(
    (r) => (r.slice.chanceToWin ?? null) !== null,
  )
    ? "bayesian"
    : (findings?.rows ?? []).some((r) => (r.slice.pValue ?? null) !== null)
      ? "frequentist"
      : analysisStatsEngine;
  const analysisBaselineRow = analysis.settings?.baselineVariationIndex ?? 0;
  const analysisDifferenceType =
    analysis.settings?.differenceType ?? "relative";
  const overallIsComparable =
    analysisBaselineRow === findingsBaselineRow &&
    analysisDifferenceType === findingsDifferenceType &&
    analysisStatsEngine === findingsStatsEngine;
  const differsFromPage =
    baselineRow !== findingsBaselineRow ||
    differenceType !== findingsDifferenceType ||
    statsEngine !== findingsStatsEngine;
  const breakdowns = useDimensionBreakdownSnapshot();
  const drilldownContext = useMetricDrilldownContext();
  const openFindingDrilldown = useMemo(
    () =>
      enableDrilldown && drilldownContext
        ? (row: ExperimentTableRow) => {
            if (row.labelOnly) return;
            drilldownContext.openDrilldown(row, {
              // The Overall row is the overall result, so it opens on it.
              initialTab: row.isOverallRow ? "overview" : "findings",
              resultsFrom: "findings",
              findingsDimensionId: row.dimensionId,
            });
          }
        : null,
    [enableDrilldown, drilldownContext],
  );

  const { getSnapshot } = breakdowns;
  const dimensionEntries = findings?.dimensions;
  const breakdownSnapshotId = useCallback(
    (dimensionId: string) => dimensionEntries?.[dimensionId]?.snapshotId,
    [dimensionEntries],
  );
  const getBreakdownResults = useCallback(
    (dimensionId: string) => {
      const snapshot = getSnapshot(
        dimensionId,
        breakdownSnapshotId(dimensionId),
      );
      if (!snapshot) return undefined;
      const analyses = snapshot.analyses ?? [];
      const match = analyses.find(
        (a) =>
          a.status === "success" &&
          (a.settings?.dimensions ?? []).includes(dimensionId) &&
          (a.settings?.differenceType ?? "relative") ===
            findingsDifferenceType &&
          (a.settings?.baselineVariationIndex ?? 0) === findingsBaselineRow &&
          (a.settings?.statsEngine ?? findingsStatsEngine) ===
            findingsStatsEngine,
      );
      return match?.results ?? undefined;
    },
    [getSnapshot, breakdownSnapshotId, findingsStatsEngine],
  );

  // useFindingsRows only orders by these lists, so a metric the filters
  // excluded has to be dropped here or it would reappear at the end as a
  // guardrail.
  const visibleFindings = useMemo(() => {
    const shown = new Set([
      ...expandedMetrics.goal,
      ...expandedMetrics.secondary,
      ...expandedMetrics.guardrail,
    ]);
    return (findings?.rows ?? []).filter(
      (row) =>
        shown.has(row.metricId) &&
        (!metricIdFilter || row.metricId === metricIdFilter),
    );
  }, [findings?.rows, metricIdFilter, expandedMetrics]);

  const checkedDimensionIds = useMemo(
    () =>
      Object.entries(findings?.dimensions ?? {})
        .filter(([, entry]) => entry.status === "succeeded" && entry.snapshotId)
        .map(([id]) => id),
    [findings?.dimensions],
  );

  const { tables } = useFindingsRows({
    findings: visibleFindings,
    overallResult: overallIsComparable ? overallResult : undefined,
    variations,
    baselineRow: findingsBaselineRow,
    goalMetrics: expandedMetrics.goal,
    secondaryMetrics: expandedMetrics.secondary,
    guardrailMetrics: expandedMetrics.guardrail,
    getExperimentMetricById,
    metricOverrides,
    settingsForSnapshotMetrics,
    getBreakdownResults: expandNonFindings ? getBreakdownResults : undefined,
    dimensionFilter,
    allDimensionIds: checkedDimensionIds,
  });

  const { load } = breakdowns;
  useEffect(() => {
    if (!expandNonFindings || !findings) return;
    const wanted = dimensionFilter ? [dimensionFilter] : checkedDimensionIds;
    wanted.forEach((dimensionId) => {
      const snapshotId = breakdownSnapshotId(dimensionId);
      if (snapshotId && !getSnapshot(dimensionId, snapshotId)) {
        load(dimensionId, snapshotId);
      }
    });
  }, [
    expandNonFindings,
    findings,
    dimensionFilter,
    checkedDimensionIds,
    getSnapshot,
    breakdownSnapshotId,
    load,
  ]);

  if (!enabled) {
    return (
      <PremiumEmptyState
        title="Findings"
        description="Surface the dimension values whose results differ most from the overall result, checked on every update."
        commercialFeature="dimension-findings"
      />
    );
  }

  // A failed fetch is not an empty result.
  if (loadError) {
    return (
      <Callout status="error" mx="3" my="4">
        Could not load findings. {loadError.message}
      </Callout>
    );
  }

  if (isLoading && !findings) {
    return (
      <Flex justify="center" py="7">
        <LoadingSpinner />
      </Flex>
    );
  }

  const runState = getFindingsRunState({
    findings,
    latest,
    findingsDate: reportDate,
  });
  // The drilldown embeds this view in a modal with its own header, so neither
  // the run status nor the intro belongs there.
  const header = showIntro ? (
    <>
      <FindingsRunCallout state={runState} />
      {runState.kind === "none" && (
        <Callout
          status="info"
          dismissible
          id="experiment-findings-intro"
          mx="3"
          mb="3"
        >
          Findings are the dimension values where the effect stands out from the
          rest of that dimension. GrowthBook checks pre-computed dimensions on
          every update and only shows the values that are clearly different.
        </Callout>
      )}
    </>
  ) : null;

  // Named so the empty state says which filter did the hiding.
  const hasMetricsFilter = !!metricsFilter?.length;
  const hasTagFilter = !!metricTagFilter?.length;
  const activeFilterNames =
    hasMetricsFilter && hasTagFilter
      ? "Metrics and Tags filters"
      : hasMetricsFilter
        ? "Metrics filter"
        : "Tags filter";

  // The run found something, but the View Options filters hide all of it.
  // Saying "no findings" here would blame the analysis for the filter.
  const hiddenByFilters =
    (hasMetricsFilter || hasTagFilter) &&
    (findings?.rows?.length ?? 0) > 0 &&
    visibleFindings.length === 0;

  if (!tables.length) {
    return (
      <Box mb="3">
        {header}
        {hiddenByFilters ? (
          <Box className={resultsTableStyles.sectionCard} py="7" px="4">
            <EmptyStateMessage
              icon={<PiChartBar />}
              title={`No findings match your ${activeFilterNames}`}
              description={`Every metric with a finding is hidden by the ${activeFilterNames} in View Options. Clear them to see this experiment's findings.`}
            />
          </Box>
        ) : (
          <FindingsEmptyState ran={findings?.status === "done"} />
        )}
      </Box>
    );
  }

  const groups = RESULT_GROUPS.map((resultGroup) => ({
    resultGroup,
    rows: tables
      .filter((t) => t.resultGroup === resultGroup)
      .flatMap((t) => t.rows)
      .filter((row) => !row.isChildRow || expandNonFindings),
  })).filter((g) => g.rows.length > 0);

  const unreportedLoadErrors = !expandNonFindings
    ? []
    : checkedDimensionIds.filter(
        (dimensionId) =>
          !!breakdowns.getError(
            dimensionId,
            breakdownSnapshotId(dimensionId),
          ) && !visibleFindings.some((row) => row.dimensionId === dimensionId),
      );

  const rowDimensionName = (row: ExperimentTableRow) => {
    const name = row.dimensionId
      ? getDimensionDisplayName(row.dimensionId, resolveDimensionName)
      : "";
    return name && name !== "None" ? name : "";
  };

  // The row's own onClick is mouse-only, so the label is also the row's
  // keyboard affordance, the same way a funnel step's slice link is.
  const openable = (row: ExperimentTableRow, content: ReactNode) =>
    openFindingDrilldown ? (
      <Link
        color="inherit"
        underline="none"
        className={resultsTableStyles.rowLabelLink}
        onClick={() => openFindingDrilldown(row)}
      >
        {content}
      </Link>
    ) : (
      content
    );

  const dimensionLabel = (row: ExperimentTableRow, label: ReactNode) => {
    const name = rowDimensionName(row);
    if (typeof label !== "string") {
      return openable(
        row,
        <Text size="sm" weight="semibold" truncate>
          {name ? `${name}: ` : ""}
          {label}
        </Text>,
      );
    }
    return openable(
      row,
      <TruncatedText
        text={name ? `${name}: ${label}` : label}
        size="sm"
        weight="semibold"
        // The button is already the tab stop.
        focusable={!openFindingDrilldown}
      />,
    );
  };

  const renderLabel = ({
    label,
    row,
  }: {
    label: ReactNode;
    row: ExperimentTableRow;
  }) => {
    if (row.isChildRow) {
      // Same indent as a finding: ordering and the toggle separate them, not
      // a parent/child relationship they do not have.
      return (
        <Box pl={`${REDESIGN_DIMENSION_VALUE_INDENT}px`}>
          {dimensionLabel(row, label)}
        </Box>
      );
    }
    if (row.labelOnly) {
      return (
        <Box pl={`${METRIC_NAME_INDENT}px`}>
          <Text size="sm" weight="semibold">
            {label}
          </Text>
        </Box>
      );
    }
    if (!row.dimensionId) {
      return (
        <Box pl={`${REDESIGN_DIMENSION_VALUE_INDENT}px`}>
          {openable(
            row,
            <Text size="sm" weight="semibold">
              {label}
            </Text>,
          )}
        </Box>
      );
    }
    const dimensionId = row.dimensionId;
    const snapshotId = breakdownSnapshotId(dimensionId);
    return (
      <Flex align="center" gap="1" pl={`${REDESIGN_DIMENSION_VALUE_INDENT}px`}>
        {dimensionLabel(row, label)}
        {/* Only where non-findings are listed too; alone it marks every row. */}
        {expandNonFindings && (
          <Badge label="Finding" color="gray" variant="soft" size="sm" />
        )}
        {expandNonFindings && breakdowns.isLoading(dimensionId, snapshotId) && (
          <LoadingSpinner />
        )}
        {expandNonFindings &&
          !!breakdowns.getError(dimensionId, snapshotId) && (
            <HelperText status="error" size="sm">
              {breakdowns.getError(dimensionId, snapshotId)}
            </HelperText>
          )}
      </Flex>
    );
  };

  const baselineName =
    variations[findingsBaselineRow]?.name ?? "the first variation";

  return (
    <Box mb="3">
      {header}
      {differsFromPage && (
        <Callout status="info" mx="3" mb="3">
          Findings are relative changes against {baselineName}, measured when
          the update ran. Changing the baseline, the difference type or the
          stats engine does not re-compute them.
        </Callout>
      )}
      {unreportedLoadErrors.length > 0 && (
        <Callout status="warning" mx="3" mb="3">
          Couldn&apos;t load the values of{" "}
          {unreportedLoadErrors
            .map((id) => getDimensionDisplayName(id, resolveDimensionName))
            .join(", ")}
          , so they aren&apos;t listed below.
        </Callout>
      )}
      {groups.map((group) => (
        <Fragment key={group.resultGroup}>
          <ResultsTable
            id={`${tableIdPrefix}${experimentId}_findings_${group.resultGroup}`}
            experimentId={experimentId}
            redesign={{ showValue: false }}
            rows={group.rows}
            onRowClick={openFindingDrilldown}
            resultGroup={group.resultGroup}
            noStickyHeader={noStickyHeader}
            columnsFilter={findingsColumns}
            labelHeader={
              hideGroupHeader ? "" : RESULT_GROUP_LABELS[group.resultGroup]
            }
            tableRowAxis="dimension"
            renderLabelColumn={({ label, row }) => renderLabel({ label, row })}
            variations={variations}
            variationFilter={variationFilter}
            setVariationFilter={setVariationFilter}
            baselineRow={findingsBaselineRow}
            significanceThresholds={significanceThresholds}
            statsEngine={findingsStatsEngine}
            pValueCorrection={pValueCorrection}
            sequentialTestingEnabled={sequentialTestingEnabled}
            differenceType={findingsDifferenceType}
            status={status}
            phase={phase}
            isLatestPhase={isLatestPhase}
            startDate={startDate}
            endDate={endDate}
            dateCreated={reportDate}
            isTabActive={isTabActive}
            snapshot={snapshot}
            analysis={analysis}
          />
        </Fragment>
      ))}
    </Box>
  );
}
