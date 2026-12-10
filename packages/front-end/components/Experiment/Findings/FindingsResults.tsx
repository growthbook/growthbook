import {
  Fragment,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Box, Flex, IconButton } from "@radix-ui/themes";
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
import track, { parseSnapshotDimension } from "@/services/track";
import ResultsTable, {
  REDESIGN_CHILD_INDENT,
  REDESIGN_DIMENSION_CHEVRON_INDENT,
  REDESIGN_DIMENSION_VALUE_INDENT,
  RESULTS_TABLE_COLUMNS,
} from "@/components/Experiment/ResultsTable";
import ResultsRowCaret from "@/components/Experiment/ResultsRowCaret";
import resultsTableStyles from "@/components/Experiment/ResultsTable.module.scss";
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
import { ResolvedDimensionFindings } from "@/types/dimension-findings";
import useFindingsRows from "./useFindingsRows";
import useDimensionBreakdownSnapshot from "./useDimensionBreakdownSnapshot";
import FindingsEmptyState from "./FindingsEmptyState";

const RESULT_GROUP_LABELS = {
  goal: "Goal Metrics",
  secondary: "Secondary Metrics",
  guardrail: "Guardrail Metrics",
} as const;

const RESULT_GROUPS = ["goal", "secondary", "guardrail"] as const;

const METRIC_NAME_INDENT = 6;

const FINDINGS_DIMENSION_COLUMN_WIDTH = 160;

export type FindingsResultsProps = {
  experimentId: string;
  findings: ResolvedDimensionFindings | null;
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
  editMetrics?: () => void;
  metricsFilter?: string[];
  metricTagFilter?: string[];
  metricIdFilter?: string;
  expandAll?: boolean;
  hideGroupHeader?: boolean;
  // Off inside the metric drilldown, which is where a row click would lead.
  enableDrilldown?: boolean;
  // Set where the table scrolls inside something other than the page.
  noStickyHeader?: boolean;
  // Drops the leading metric-name column, for a view already scoped to one
  // metric.
  hideMetricColumn?: boolean;
};

export default function FindingsResults({
  experimentId,
  findings,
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
  editMetrics,
  metricsFilter,
  metricTagFilter,
  metricIdFilter,
  expandAll = false,
  hideGroupHeader = false,
  enableDrilldown = true,
  noStickyHeader = false,
  hideMetricColumn = false,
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
    (r) => r.chanceToWin !== undefined,
  )
    ? "bayesian"
    : (findings?.rows ?? []).some((r) => r.pValue !== undefined)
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
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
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

  const { tables, findingsByRowId } = useFindingsRows({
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
    getBreakdownResults,
  });

  const { load } = breakdowns;
  useEffect(() => {
    if (!expandAll || !findings) return;
    const seen = new Set<string>();
    visibleFindings.forEach((row) => {
      if (seen.has(row.dimensionId)) return;
      seen.add(row.dimensionId);
      const snapshotId = breakdownSnapshotId(row.dimensionId);
      if (snapshotId && !getSnapshot(row.dimensionId, snapshotId)) {
        load(row.dimensionId, snapshotId);
      }
    });
  }, [
    expandAll,
    findings,
    visibleFindings,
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

  const analyzing = findings?.status === "analyzing";
  const dimensionIds = Object.keys(findings?.dimensions ?? {});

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
    if (analyzing) {
      return (
        <Flex align="center" justify="center" gap="2" py="7">
          <LoadingSpinner />
          <Text color="text-mid">Checking dimensions for findings…</Text>
        </Flex>
      );
    }
    return hiddenByFilters ? (
      <Box className={resultsTableStyles.sectionCard} py="7" px="4">
        <EmptyStateMessage
          icon={<PiChartBar />}
          title={`No findings match your ${activeFilterNames}`}
          description={`Every metric with a finding is hidden by the ${activeFilterNames} in View Options. Clear them to see this experiment's findings.`}
        />
      </Box>
    ) : (
      <FindingsEmptyState dimensionIds={dimensionIds} dimensions={dimensions} />
    );
  }

  const toggleRow = (rowId: string) => {
    const finding = findingsByRowId.get(rowId);
    const opening = !expanded[rowId];
    setExpanded((prev) => ({ ...prev, [rowId]: opening }));
    if (!opening || !finding) return;
    track("Experiment Results: expand finding", {
      dimensionType: parseSnapshotDimension(finding.dimensionId).type,
    });
    const snapshotId = breakdownSnapshotId(finding.dimensionId);
    if (snapshotId && !getSnapshot(finding.dimensionId, snapshotId)) {
      breakdowns.load(finding.dimensionId, snapshotId);
    }
  };

  const groups = RESULT_GROUPS.map((resultGroup) => ({
    resultGroup,
    rows: tables
      .filter((t) => t.resultGroup === resultGroup)
      .flatMap((t) => t.rows)
      // A sibling value only shows while its finding is open.
      .filter(
        (row) =>
          !row.isChildRow ||
          expandAll ||
          (row.parentRowId && expanded[row.parentRowId]),
      ),
  })).filter((g) => g.rows.length > 0);

  const rowDimensionName = (row: ExperimentTableRow) => {
    const dimensionId = row.parentRowId
      ? findingsByRowId.get(row.parentRowId)?.dimensionId
      : undefined;
    const name = dimensionId
      ? getDimensionDisplayName(dimensionId, resolveDimensionName)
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

  // The column is capped at FINDINGS_DIMENSION_COLUMN_WIDTH, so the name and
  // the value go into one TruncatedText: the tooltip then carries the whole
  // label rather than whichever half fit.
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
      return (
        <Box pl={`${REDESIGN_CHILD_INDENT}px`}>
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
    if (!row.parentRowId) {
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
    const rowId = row.parentRowId;
    const open = expandAll || !!expanded[rowId];
    const dimensionId = findingsByRowId.get(rowId)?.dimensionId ?? "";
    // The same dimension can appear under several metrics, so the button
    // names both.
    const otherValuesLabel = `${open ? "Hide" : "Show"} other values of ${
      rowDimensionName(row) || "this dimension"
    } for ${row.metric?.name ?? "this metric"}`;
    return (
      <Flex
        align="center"
        gap="1"
        pl={`${REDESIGN_DIMENSION_CHEVRON_INDENT}px`}
      >
        {!expandAll && (
          <IconButton
            variant="ghost"
            color="gray"
            size="1"
            radius="full"
            className={resultsTableStyles.expandButton}
            aria-expanded={open}
            aria-label={otherValuesLabel}
            onClick={(e) => {
              e.stopPropagation();
              toggleRow(rowId);
            }}
          >
            <ResultsRowCaret open={open} redesign size={11} />
          </IconButton>
        )}
        {dimensionLabel(row, label)}
        {open &&
          breakdowns.isLoading(
            dimensionId,
            breakdownSnapshotId(dimensionId),
          ) && <LoadingSpinner />}
        {open &&
          !!breakdowns.getError(
            dimensionId,
            breakdownSnapshotId(dimensionId),
          ) && (
            <HelperText status="error" size="sm">
              {breakdowns.getError(
                dimensionId,
                breakdownSnapshotId(dimensionId),
              )}
            </HelperText>
          )}
      </Flex>
    );
  };

  const baselineName =
    variations[findingsBaselineRow]?.name ?? "the first variation";

  return (
    <Box mb="3">
      {differsFromPage && (
        <Callout status="info" mx="3" mb="3">
          Findings are relative changes against {baselineName}, measured when
          the update ran. Changing the baseline, the difference type or the
          stats engine does not re-compute them.
        </Callout>
      )}
      {groups.map((group) => (
        <Fragment key={group.resultGroup}>
          <ResultsTable
            id={`${experimentId}_findings_${group.resultGroup}`}
            experimentId={experimentId}
            redesign={{ showValue: false }}
            dimensionColumnMaxWidth={FINDINGS_DIMENSION_COLUMN_WIDTH}
            rows={group.rows}
            onRowClick={openFindingDrilldown}
            resultGroup={group.resultGroup}
            editMetrics={editMetrics}
            noStickyHeader={noStickyHeader}
            columnsFilter={findingsColumns}
            labelHeader={
              hideGroupHeader ? (
                ""
              ) : (
                <Flex align="center" gap="2">
                  {RESULT_GROUP_LABELS[group.resultGroup]}
                  {analyzing && <LoadingSpinner />}
                </Flex>
              )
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
      {analyzing && (
        <Box px="3" py="2">
          <Text size="sm" color="text-low">
            More findings may appear when ready
          </Text>
        </Box>
      )}
    </Box>
  );
}
