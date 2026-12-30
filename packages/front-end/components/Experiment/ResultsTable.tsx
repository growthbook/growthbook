import clsx from "clsx";
import React, {
  CSSProperties,
  ReactElement,
  ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FaSortUp, FaSortDown, FaSort } from "react-icons/fa";
import { ExperimentReportVariation } from "shared/types/report";
import { ExperimentStatus } from "shared/types/experiment";
import {
  ExperimentSnapshotAnalysis,
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotInterface,
  SnapshotMetric,
} from "shared/types/experiment-snapshot";
import {
  DifferenceType,
  PValueCorrection,
  SignificanceThresholds,
  StatsEngine,
} from "shared/types/stats";
import {
  DEFAULT_P_VALUE_THRESHOLD,
  DEFAULT_STATS_ENGINE,
} from "shared/constants";
import { getValidDate } from "shared/dates";
import { MetricTimeSeries } from "shared/validators";
import { Box, Flex } from "@radix-ui/themes";
import {
  ExperimentMetricDefinition,
  ExperimentSortBy,
  SetExperimentSortBy,
  funnelStepMetricId,
  isFactMetric,
  isScalableClusterSubUnitMetric,
  SampleSizeSource,
} from "shared/experiments";
import { useAuth } from "@/services/auth";
import {
  ExperimentTableRow,
  getComputeErrorMessage,
  getEffectLabel,
  getRowResults,
  RowResults,
  useDomain,
} from "@/services/experiments";
import { useIsOverflowingX } from "@/hooks/useIsOverflowing";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import { useCurrency } from "@/hooks/useCurrency";
import PValueColumn from "@/components/Experiment/PValueColumn";
import ChangeColumn from "@/components/Experiment/ChangeColumn";
import QuickEditButton from "@/components/QuickEdit";
import OverflowText from "@/components/Experiment/TabbedPage/OverflowText";
import TimeSeriesButton from "@/components/TimeSeriesButton";
import { QueryStatusData } from "@/components/Queries/RunQueriesButton";
import { useDefinitions } from "@/services/DefinitionsContext";
import Tooltip from "@/components/Tooltip/Tooltip";
import { SSRPolyfills } from "@/hooks/useSSRPolyfills";
import HelperText from "@/ui/HelperText";
import NewMetricRowStatus from "@/components/Experiment/NewMetricRowStatus";
import VariationLabel from "@/ui/VariationLabel";
import { useMetricDrilldownContext } from "@/components/MetricDrilldown/useMetricDrilldownContext";
import { getTimeSeriesGraphVariations } from "@/services/timeSeriesVariations";
import { DrilldownTooltip, isInteractiveElement } from "./DrilldownTooltip";
import AlignedGraph from "./AlignedGraph";
import ExperimentMetricTimeSeriesGraphWrapper from "./ExperimentMetricTimeSeriesGraphWrapper";
import ChanceToWinColumn from "./ChanceToWinColumn";
import MetricValueColumn from "./MetricValueColumn";
import PercentGraph from "./PercentGraph";
import styles from "./ResultsTable.module.scss";
import BaselineChooserColumnLabel from "./BaselineChooserColumnLabel";
import DifferenceTypeChooserChangeColumnLabel from "./DifferenceTypeChooserChangeColumnLabel";
import DimensionValueChooserColumnLabel from "./DimensionValueChooserColumnLabel";
import VariationChooserColumnLabel from "./VariationChooserColumnLabel";

export type ResultsTableProps = {
  id: string;
  experimentId: string;
  significanceThresholds: SignificanceThresholds;
  variations: ExperimentReportVariation[];
  variationFilter?: number[];
  setVariationFilter?: (variationFilter: number[]) => void;
  dimensionValues?: string[];
  dimensionValuesFilter?: string[];
  setDimensionValuesFilter?: (dimensionValuesFilter: string[]) => void;
  baselineRow?: number;
  status?: ExperimentStatus;
  queryStatusData?: QueryStatusData;
  isLatestPhase: boolean;
  phase: number;
  startDate: string;
  endDate: string;
  rows: ExperimentTableRow[];
  onRowClick?: ((row: ExperimentTableRow) => void) | null;
  dimension?: string;
  tableRowAxis: "metric" | "dimension";
  labelHeader: ReactElement | string;
  editMetrics?: () => void;
  onViewNewMetricsUpdateQueries?: () => void;
  resultGroup?: "goal" | "secondary" | "guardrail";
  renderLabelColumn: ({
    label,
    metric,
    row,
    maxRows,
    location,
  }: {
    label: string | ReactElement;
    metric: ExperimentMetricDefinition;
    row: ExperimentTableRow;
    maxRows?: number;
    numDimensions?: number;
    location?: "goal" | "secondary" | "guardrail";
  }) => string | ReactElement;
  dateCreated: Date;
  statsEngine: StatsEngine;
  pValueCorrection?: PValueCorrection;
  differenceType: DifferenceType;
  sequentialTestingEnabled?: boolean;
  isTabActive: boolean;
  noStickyHeader?: boolean;
  noTooltip?: boolean;
  isBandit?: boolean;
  isGoalMetrics?: boolean;
  ssrPolyfills?: SSRPolyfills;
  showTimeSeriesButton?: boolean;
  isHoldout?: boolean;
  columnsFilter?: Array<(typeof RESULTS_TABLE_COLUMNS)[number]>;
  sortBy?: ExperimentSortBy;
  setSortBy?: SetExperimentSortBy;
  sortDirection?: "asc" | "desc" | null;
  setSortDirection?: (d: "asc" | "desc" | null) => void;
  setBaselineRow?: (baselineRow: number) => void;
  snapshot?: ExperimentSnapshotInterface;
  analysis?: ExperimentSnapshotAnalysis;
  setAnalysisSettings?: (
    settings: ExperimentSnapshotAnalysisSettings | null,
  ) => void;
  mutate?: () => Promise<unknown>;
  setDifferenceType?: (differenceType: DifferenceType) => void;
  totalMetricsCount?: number;
  visibleTimeSeriesRowIds?: string[];
  onVisibleTimeSeriesRowIdsChange?: (ids: string[]) => void;
  timeSeriesMessage?: string;
  preloadedTimeSeries?: MetricTimeSeries;
  dimensionId?: string;
  dimensionValue?: string;
  valueColumnWidth?: number;
  labelMaxWidth?: number;
  // When the underlying analysis uses one-sided intervals (e.g. safe
  // rollouts), render CIs as one-sided: a single bound + open side, with the
  // domain/range anchored at 0 rather than the fake (±Infinity) bound.
  oneSided?: boolean;
  sampleSizeFrom?: SampleSizeSource;
  redesign?: { showValue: boolean };
  // Holds the dimension column to this width rather than letting it take
  // what the graph has spare, for a table whose values are short.
  dimensionColumnMaxWidth?: number;
};

export const ROW_HEIGHT = 46;
const METRIC_LABEL_ROW_HEIGHT = 56;
const LABEL_ONLY_ROW_HEIGHT = 36;
const SPACER_ROW_HEIGHT = 6;

const REDESIGN_ROW_HEIGHT = 52;
const REDESIGN_HEADER_HEIGHT = 36;
const COMFORTABLE_GRAPH_WIDTH = 360;
const REDESIGN_LABEL_ONLY_ROW_HEIGHT = 33;
const REDESIGN_SHOW_ALL_ROW_HEIGHT = 36;

export const REDESIGN_DIMENSION_VALUE_INDENT = 22;
export const REDESIGN_DIMENSION_CHEVRON_INDENT = 8;
export const REDESIGN_SLICE_INDENT = 38;
export const REDESIGN_CHILD_INDENT = 41;

export const RESULTS_TABLE_COLUMNS = [
  "Metric & Variation Names",
  "Baseline Average",
  "Variation Averages",
  "Chance to Win",
  "CI Graph",
  "Lift",
] as const;

export enum RowError {
  QUANTILE_AGGREGATION_ERROR = "QUANTILE_AGGREGATION_ERROR",
}

export default function ResultsTable({
  id,
  experimentId,
  significanceThresholds,
  isLatestPhase,
  phase,
  status,
  queryStatusData,
  rows,
  dimension,
  dimensionValues,
  dimensionValuesFilter,
  setDimensionValuesFilter,
  tableRowAxis,
  labelHeader,
  editMetrics,
  onViewNewMetricsUpdateQueries,
  variations,
  variationFilter,
  setVariationFilter,
  baselineRow = 0,
  startDate,
  endDate,
  renderLabelColumn,
  onRowClick,
  resultGroup,
  dateCreated,
  statsEngine,
  pValueCorrection,
  differenceType,
  sequentialTestingEnabled = false,
  isTabActive,
  noStickyHeader,
  noTooltip,
  isBandit,
  ssrPolyfills,
  showTimeSeriesButton: showTimeSeriesButtonProp = false,
  columnsFilter,
  isHoldout,
  sortBy,
  setSortBy,
  sortDirection,
  setSortDirection,
  setBaselineRow,
  snapshot,
  analysis,
  setAnalysisSettings,
  mutate,
  setDifferenceType,
  totalMetricsCount,
  visibleTimeSeriesRowIds: visibleTimeSeriesRowIdsProp,
  onVisibleTimeSeriesRowIdsChange,
  timeSeriesMessage,
  preloadedTimeSeries,
  dimensionId,
  dimensionValue,
  valueColumnWidth = 130,
  labelMaxWidth = 75,
  oneSided = false,
  sampleSizeFrom,
  redesign,
  dimensionColumnMaxWidth,
}: ResultsTableProps) {
  // A baseline switch can leave every compared variation filtered out.
  const noVariationShown =
    !!redesign &&
    variations.every(
      (_, index) => index === baselineRow || variationFilter?.includes(index),
    );
  if (noVariationShown || variationFilter?.includes(baselineRow)) {
    variationFilter = noVariationShown
      ? []
      : variationFilter?.filter((v) => v !== baselineRow);
  }

  // Detect drilldown context for automatic row click handling
  const drilldownContext = useMetricDrilldownContext();
  const effectiveOnRowClick =
    onRowClick === null
      ? undefined
      : (onRowClick ?? drilldownContext?.openDrilldown);

  const SortButton = ({ column }: { column: "significance" | "change" }) => {
    if (!setSortBy || !setSortDirection) return null;

    const isActive = sortBy === column;

    const handleClick = () => {
      if (!isActive) {
        // Not currently sorting by this column, set to default direction
        setSortBy(column);
        if (column === "change") {
          // Change: desc, asc, null
          setSortDirection("desc");
        } else if (column === "significance") {
          // Significance: frequentist (desc, asc, null), bayesian (asc, desc, null)
          setSortDirection(statsEngine === "frequentist" ? "desc" : "asc");
        }
      } else {
        // Currently sorting by this column, cycle through directions
        if (column === "change") {
          // Change: desc -> asc -> null
          if (sortDirection === "desc") {
            setSortDirection("asc");
          } else if (sortDirection === "asc") {
            setSortBy(null);
          }
        } else if (column === "significance") {
          // Significance: frequentist (desc -> asc -> null), bayesian (asc -> desc -> null)
          if (statsEngine === "frequentist") {
            if (sortDirection === "desc") {
              setSortDirection("asc");
            } else if (sortDirection === "asc") {
              setSortBy(null);
            }
          } else {
            if (sortDirection === "asc") {
              setSortDirection("desc");
            } else if (sortDirection === "desc") {
              setSortBy(null);
            }
          }
        }
      }
    };

    const getTooltipText = () => {
      if (isActive) {
        return `Sorted by ${column} ${sortDirection === "desc" ? "(desc)" : "(asc)"}`;
      }
      return `Sort by ${column}`;
    };

    const getIcon = () => {
      if (!isActive) return <FaSort size={15} />;
      return sortDirection === "desc" ? (
        <FaSortDown size={15} />
      ) : (
        <FaSortUp size={15} />
      );
    };

    return (
      <Tooltip
        usePortal={true}
        innerClassName={"text-left"}
        body={getTooltipText()}
        style={{ display: "inline-flex", alignItems: "center" }}
      >
        <a
          role="button"
          onClick={handleClick}
          style={{
            marginLeft: "2px",
            color: isActive ? "var(--blue-10)" : "var(--gray-a8)",
            userSelect: "none",
            display: "inline-flex",
            alignItems: "center",
            lineHeight: 0,
          }}
        >
          {getIcon()}
        </a>
      </Tooltip>
    );
  };
  const columnsToDisplay = columnsFilter?.length
    ? columnsFilter
    : RESULTS_TABLE_COLUMNS;
  const showMetricNameColumn = columnsToDisplay.includes(
    "Metric & Variation Names",
  );

  const { getExperimentMetricById, getFactTableById } = useDefinitions();

  const _useOrganizationMetricDefaults = useOrganizationMetricDefaults();
  const { metricDefaults, getMinSampleSizeForMetric } =
    ssrPolyfills?.useOrganizationMetricDefaults?.() ||
    _useOrganizationMetricDefaults;

  const _displayCurrency = useCurrency();
  const _orgSettings = useOrgSettings();

  const { bayesianConfidenceLevels, pValueThreshold } = significanceThresholds;
  const { ciUpper, ciLower } = bayesianConfidenceLevels;
  const displayCurrency = ssrPolyfills?.useCurrency?.() || _displayCurrency;
  const orgSettings = ssrPolyfills?.useOrgSettings?.() || _orgSettings;

  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const [measuredGraphWidth, setMeasuredGraphWidth] = useState(800);
  const [tableCellScale, setTableCellScale] = useState(1);
  const [leadAndGraphWidth, setLeadAndGraphWidth] = useState(0);
  const [visibleWidth, setVisibleWidth] = useState<number | null>(null);
  const overflowing = useIsOverflowingX(tableContainerRef);

  const { isAuthenticated } = useAuth();

  const isControlled = visibleTimeSeriesRowIdsProp !== undefined;
  const [internalVisibleTimeSeriesRowIds, setInternalVisibleTimeSeriesRowIds] =
    useState<string[]>(visibleTimeSeriesRowIdsProp ?? []);

  const visibleTimeSeriesRowIds = isControlled
    ? visibleTimeSeriesRowIdsProp
    : internalVisibleTimeSeriesRowIds;

  // Track which rows were initially visible to skip animation for them
  // This will be cleared when user toggles so animation works for user interactions
  const initiallyVisibleRowIdsRef = useRef(
    new Set(visibleTimeSeriesRowIdsProp),
  );

  const toggleVisibleTimeSeriesRowId = (rowId: string) => {
    // Clear the initially visible set on first user toggle so animations work
    if (initiallyVisibleRowIdsRef.current.size > 0) {
      initiallyVisibleRowIdsRef.current.clear();
    }

    const newIds = visibleTimeSeriesRowIds.includes(rowId)
      ? visibleTimeSeriesRowIds.filter((id) => id !== rowId)
      : [...visibleTimeSeriesRowIds, rowId];

    if (isControlled && onVisibleTimeSeriesRowIdsChange) {
      onVisibleTimeSeriesRowIdsChange(newIds);
    } else {
      setInternalVisibleTimeSeriesRowIds(newIds);
    }
  };

  // Ensure we close all of them if dimension changes
  useEffect(() => {
    if (isControlled) {
      return;
    }
    setInternalVisibleTimeSeriesRowIds([]);
  }, [tableRowAxis, isControlled]);

  function onResize() {
    if (!tableContainerRef?.current?.clientWidth) return;
    const tableWidth = tableContainerRef.current?.clientWidth as number;
    const firstRowCells = tableContainerRef.current?.querySelectorAll(
      "#main-results thead tr:first-child th:not(.graph-cell)",
    );
    let totalCellWidth = 0;
    let leadCellWidth = 0;
    for (let i = 0; i < firstRowCells.length; i++) {
      totalCellWidth += firstRowCells[i].clientWidth;
      if (firstRowCells[i].classList.contains("lead-col")) {
        leadCellWidth += firstRowCells[i].clientWidth;
      }
    }
    const graphWidth = tableWidth - totalCellWidth;
    setVisibleWidth(tableWidth);
    setMeasuredGraphWidth(Math.max(graphWidth, 200));
    setLeadAndGraphWidth(graphWidth + leadCellWidth);
    setTableCellScale(Math.max(Math.min(1, tableWidth / 1000), 0.85));
  }

  useEffect(() => {
    globalThis.window?.addEventListener("resize", onResize, false);
    return () =>
      globalThis.window?.removeEventListener("resize", onResize, false);
  }, []);

  // Watch for table container resizes (e.g., sidebar opening/closing), and the
  // table's own once its graph column is resized to fit.
  useEffect(() => {
    if (!tableContainerRef.current) return;
    const resizeObserver = new ResizeObserver(() => onResize());
    resizeObserver.observe(tableContainerRef.current);
    const table = tableContainerRef.current.querySelector("table");
    if (table) resizeObserver.observe(table);
    return () => resizeObserver.disconnect();
  }, []);

  useLayoutEffect(onResize, []);
  useEffect(onResize, [isTabActive, columnsFilter, redesign?.showValue]);

  const orderedVariations: ExperimentReportVariation[] = useMemo(() => {
    const sorted = [...variations].sort((a, b) => {
      if (a.index === baselineRow) return -1;
      return a.index - b.index;
    });
    // fix browser .sort() quirks. manually move the control row to top:
    const baselineIndex = sorted.findIndex((v) => v.index === baselineRow);
    if (baselineIndex > -1) {
      const baseline = sorted[baselineIndex];
      sorted.splice(baselineIndex, 1);
      sorted.unshift(baseline);
    }
    return sorted;
  }, [variations, baselineRow]);

  const showVariations = orderedVariations.map(
    (v) => !variationFilter?.includes(v.index),
  );
  const timeSeriesVariations = getTimeSeriesGraphVariations(orderedVariations);
  const filteredVariations = orderedVariations.filter(
    (v) => !variationFilter?.includes(v.index),
  );
  const compactResults = filteredVariations.length <= 2;
  // The redesign showing 3+ variations: a row per compared variation, named in
  // its own column beside the metric's.
  const rowsLayout = !!redesign && !compactResults;
  // Filtered down to two, a 3+ variation table drops the variation column and
  // the metric name takes its width, so the columns after it stay in place.
  const variationFolded = !!redesign && compactResults && variations.length > 2;
  const rowsWidths = rowsLayout || variationFolded;
  const dimensionColumn = !!redesign && tableRowAxis === "dimension";
  const leadColumnCount = (rowsLayout ? 1 : 0) + (dimensionColumn ? 1 : 0);
  const showValue = redesign?.showValue ?? true;
  const showBaselineColumn =
    columnsToDisplay.includes("Baseline Average") && showValue;
  const showVariationColumn =
    columnsToDisplay.includes("Variation Averages") && showValue;
  const variationRowHeight = redesign
    ? REDESIGN_ROW_HEIGHT
    : compactResults
      ? ROW_HEIGHT + 10
      : ROW_HEIGHT;
  const headerHeight = redesign ? REDESIGN_HEADER_HEIGHT : 45;
  // Every column a layout adds narrows the ones beside it, unless the table
  // fits them at full width (520 together) beside a comfortable graph. Without
  // the variation column (460) they narrow only to keep the graph's minimum.
  const crowded =
    dimensionColumn &&
    showValue &&
    leadAndGraphWidth <
      (rowsWidths ? 520 + COMFORTABLE_GRAPH_WIDTH : 460 + 200);
  // What a lead column may take from the graph: its width beyond `graphKeeps`.
  const graphSpare = (leadWidth: number, graphKeeps: number, most: number) =>
    Math.min(Math.max(leadAndGraphWidth - leadWidth - graphKeeps, 0), most);
  const variationColumnWidth = crowded ? 104 : 120;
  const leadVariationWidth = rowsWidths ? variationColumnWidth : 0;
  const baseLabelColumnWidth = !redesign
    ? 260
    : crowded
      ? 184
      : dimensionColumn && !rowsWidths
        ? 260
        : showValue || dimensionColumn
          ? 240
          : 300;
  // Without the value columns the graph is far wider than it needs to be, so
  // the metric name takes some of that. Dropped entirely where the column is
  // not rendered, so the graph takes its width rather than leaving a gap.
  const labelColumnWidth = !showMetricNameColumn
    ? 0
    : baseLabelColumnWidth +
      (!showValue && !dimensionColumn
        ? graphSpare(baseLabelColumnWidth + leadVariationWidth, 560, 200)
        : 0) +
      (variationFolded ? leadVariationWidth : 0);
  const baseDimensionColumnWidth = crowded ? 128 : rowsWidths ? 160 : 200;
  const fixedLeadWidth =
    labelColumnWidth + (rowsLayout ? leadVariationWidth : 0);
  // Dimension values and the slices under them run long, so their column
  // takes what the graph has beyond a comfortable width.
  // A table whose values are short caps it instead, leaving that width to
  // the graph.
  // Same condition as headerVariation below, which is declared after this.
  const dimensionChooserInHeader =
    dimensionColumn &&
    !!redesign &&
    compactResults &&
    !showValue &&
    !showMetricNameColumn;
  const dimensionColumnWidth = Math.min(
    baseDimensionColumnWidth +
      graphSpare(
        fixedLeadWidth + baseDimensionColumnWidth,
        COMFORTABLE_GRAPH_WIDTH,
        160,
      ),
    dimensionColumnMaxWidth ?? Infinity,
  );
  // Sized with the columns before it, not measured after them: a graph drawn
  // at its old width beside a wider column overflows the table.
  const graphCellWidth =
    dimensionColumn || !showValue
      ? Math.max(
          Math.floor(
            leadAndGraphWidth -
              (fixedLeadWidth + (dimensionColumn ? dimensionColumnWidth : 0)) *
                tableCellScale,
          ),
          200,
        )
      : measuredGraphWidth;
  const valueWidth = redesign ? 122 : valueColumnWidth;
  const chooserLabelMaxWidth = redesign
    ? Math.max(labelMaxWidth, Math.floor(valueWidth * tableCellScale) - 36)
    : labelMaxWidth;
  const columnCount =
    columnsToDisplay.filter(
      (col) => col !== "Baseline Average" && col !== "Variation Averages",
    ).length +
    (showBaselineColumn ? 1 : 0) +
    (showVariationColumn ? 1 : 0) +
    leadColumnCount;
  // With two variations and no value columns, nothing else names the
  // variation the rows compare.
  const headerVariation =
    redesign && compactResults && !showValue
      ? filteredVariations.find((v) => v.index !== baselineRow)
      : undefined;
  // A narrow cell can't fit the title's "Metrics" beside the variation.
  const title =
    headerVariation &&
    typeof labelHeader === "string" &&
    labelColumnWidth * tableCellScale < 300
      ? labelHeader.replace(/ Metrics$/, "")
      : labelHeader;

  const domain = useDomain(
    filteredVariations,
    rows,
    differenceType,
    oneSided,
    sampleSizeFrom,
  );

  const rowsResults: (RowResults | "query error" | RowError | null)[][] =
    useMemo(() => {
      const rr: (RowResults | "query error" | RowError | null)[][] = [];
      rows.map((row, i) => {
        rr.push([]);
        const baseline = row.variations[baselineRow] || {
          value: 0,
          cr: 0,
          users: 0,
        };
        orderedVariations.map((v) => {
          let skipVariation = false;
          if (variationFilter?.length && variationFilter?.includes(v.index)) {
            skipVariation = true;
          }
          if (v.index === baselineRow) {
            skipVariation = true;
          }
          if (skipVariation) {
            rr[i].push(null);
            return;
          }
          if (
            queryStatusData?.status === "partially-succeeded" &&
            queryStatusData?.failedNames?.includes(row.metric.id) &&
            !getComputeErrorMessage(row.variations[v.index])
          ) {
            rr[i].push("query error");
            return;
          }

          if (row.error) {
            rr[i].push(row.error);
            return;
          }

          const stats = row.variations[v.index] || {
            value: 0,
            cr: 0,
            users: 0,
          };

          const denominator =
            !isFactMetric(row.metric) && row.metric.denominator
              ? ((ssrPolyfills?.getExperimentMetricById?.(
                  row.metric.denominator,
                ) ||
                  getExperimentMetricById(row.metric.denominator)) ??
                undefined)
              : undefined;
          const rowResults = getRowResults({
            stats,
            baseline,
            metric: row.metric,
            denominator,
            metricDefaults,
            minSampleSize: getMinSampleSizeForMetric(row.metric),
            statsEngine,
            differenceType,
            ciUpper,
            ciLower,
            pValueThreshold,
            snapshotDate: getValidDate(dateCreated),
            phaseStartDate: getValidDate(startDate),
            isLatestPhase,
            experimentStatus: status,
            sampleSizeFrom,
            clusterSettings: snapshot?.settings,
          });
          rr[i].push(rowResults);
        });
      });
      return rr;
    }, [
      rows,
      orderedVariations,
      baselineRow,
      variationFilter,
      metricDefaults,
      getMinSampleSizeForMetric,
      statsEngine,
      differenceType,
      ciUpper,
      ciLower,
      pValueThreshold,
      dateCreated,
      startDate,
      isLatestPhase,
      status,
      queryStatusData,
      ssrPolyfills,
      getExperimentMetricById,
      sampleSizeFrom,
      snapshot?.settings,
    ]);

  const noRows = rows.length === 0;
  const hasUnfilteredMetrics = (totalMetricsCount ?? 0) > 0;

  const changeTitle = getEffectLabel(differenceType);

  const hasGoalMetrics = rows.some((r) => r.resultGroup === "goal");
  const appliedPValueCorrection = hasGoalMetrics
    ? (pValueCorrection ?? null)
    : null;

  const drilldownEnabled = !!effectiveOnRowClick && !noTooltip;

  const baselineChooser = (
    <BaselineChooserColumnLabel
      variations={variations}
      baselineRow={baselineRow}
      setBaselineRow={setBaselineRow}
      snapshot={snapshot}
      analysis={analysis}
      setAnalysisSettings={setAnalysisSettings}
      mutate={mutate}
      dropdownEnabled={!isHoldout && snapshot?.dimension !== "pre:date"}
      isHoldout={isHoldout}
      labelMaxWidth={chooserLabelMaxWidth}
    />
  );
  const variationChooser = (
    <VariationChooserColumnLabel
      variations={variations}
      variationFilter={variationFilter ?? []}
      setVariationFilter={setVariationFilter}
      baselineRow={baselineRow}
      dropdownEnabled={!isHoldout && snapshot?.dimension !== "pre:date"}
      isHoldout={isHoldout}
      labelMaxWidth={chooserLabelMaxWidth}
    />
  );

  const variationCell = (v: ExperimentReportVariation, rowSpan = 1) => (
    <td
      className={clsx(styles.variationCell, {
        [styles.singleRow]: rowSpan === 1,
      })}
      rowSpan={rowSpan > 1 ? rowSpan : undefined}
    >
      <div className={rowSpan > 1 ? styles.stickyName : undefined}>
        <VariationLabel number={v.index} name={v.name} size="md" />
      </div>
    </td>
  );

  const renderResultCells = ({
    row,
    i,
    j,
    stats,
    baseline,
    rowResults,
    additionalButton,
  }: {
    row: ExperimentTableRow;
    i: number;
    j: number;
    stats: SnapshotMetric;
    baseline: SnapshotMetric;
    rowResults: RowResults;
    additionalButton?: ReactElement | null;
  }) => {
    const scaledImpactUnavailable =
      !!snapshot?.settings &&
      isScalableClusterSubUnitMetric(row.metric, snapshot.settings) &&
      !!stats.errorMessage;
    const hideScaledImpact =
      (!rowResults.scaledImpactEligible || scaledImpactUnavailable) &&
      differenceType === "scaled";
    const scaledImpactMessage = scaledImpactUnavailable
      ? "Scaled impact unavailable. Try updating results."
      : undefined;

    const resultsHighlightClassname = clsx(rowResults.resultsStatus, {
      "non-significant": !rowResults.significant,
    });

    return (
      <>
        {showBaselineColumn && (
          <>
            {j > 0 ? (
              <MetricValueColumn
                metric={row.metric}
                stats={baseline}
                users={baseline?.users || 0}
                className="value baseline"
                showRatio={!isBandit}
                displayCurrency={displayCurrency}
                getExperimentMetricById={
                  ssrPolyfills?.getExperimentMetricById ||
                  getExperimentMetricById
                }
                getFactTableById={
                  ssrPolyfills?.getFactTableById || getFactTableById
                }
              />
            ) : (
              <td />
            )}
          </>
        )}
        {showVariationColumn && (
          <MetricValueColumn
            metric={row.metric}
            stats={stats}
            users={stats?.users || 0}
            className="value"
            showRatio={!isBandit}
            displayCurrency={displayCurrency}
            getExperimentMetricById={
              ssrPolyfills?.getExperimentMetricById || getExperimentMetricById
            }
            getFactTableById={
              ssrPolyfills?.getFactTableById || getFactTableById
            }
          />
        )}
        {columnsToDisplay.includes("Chance to Win") && (
          <>
            {j > 0 ? (
              statsEngine === "bayesian" ? (
                <ChanceToWinColumn
                  stats={stats}
                  baseline={baseline}
                  rowResults={rowResults}
                  showSuspicious={true}
                  showPercentComplete={false}
                  showTimeRemaining={true}
                  hideScaledImpact={hideScaledImpact}
                  scaledImpactMessage={scaledImpactMessage}
                  className={clsx("results-ctw", resultsHighlightClassname)}
                  metric={row.metric}
                  pValueThreshold={pValueThreshold}
                  differenceType={differenceType}
                  statsEngine={statsEngine}
                  ssrPolyfills={ssrPolyfills}
                  minSampleSize={getMinSampleSizeForMetric(row.metric)}
                />
              ) : (
                <PValueColumn
                  stats={stats}
                  rowResults={rowResults}
                  pValueCorrection={
                    row.resultGroup === "goal" ? pValueCorrection : undefined
                  }
                  showSuspicious={true}
                  showPercentComplete={false}
                  showTimeRemaining={true}
                  showUnadjustedPValue={false}
                  hideScaledImpact={hideScaledImpact}
                  scaledImpactMessage={scaledImpactMessage}
                  className={clsx("results-pval", resultsHighlightClassname)}
                  metric={row.metric}
                  pValueThreshold={pValueThreshold}
                  differenceType={differenceType}
                  statsEngine={statsEngine}
                  ssrPolyfills={ssrPolyfills}
                  minSampleSize={getMinSampleSizeForMetric(row.metric)}
                  pValueAdjustmentEnabled={!!appliedPValueCorrection}
                />
              )
            ) : (
              <td></td>
            )}
          </>
        )}
        {columnsToDisplay.includes("CI Graph") && (
          <td className="graph-cell">
            {j > 0 ? (
              <PercentGraph
                significanceThresholds={significanceThresholds}
                barType={statsEngine === "frequentist" ? "pill" : undefined}
                barFillType={
                  statsEngine === "frequentist" ? "significant" : "gradient"
                }
                disabled={hideScaledImpact}
                significant={rowResults.significant}
                baseline={baseline}
                domain={domain}
                oneSided={oneSided}
                metric={row.metric}
                stats={stats}
                id={`${id}_violin_row${i}_var${j}_${
                  row.resultGroup
                }_${encodeURIComponent(dimension ?? "d-none")}`}
                graphWidth={graphCellWidth}
                height={variationRowHeight}
                fillRowHeight={!!redesign}
                percent={differenceType === "relative"}
                differenceType={differenceType}
                className={clsx(resultsHighlightClassname, "overflow-hidden")}
                rowStatus={
                  statsEngine === "frequentist"
                    ? rowResults.resultsStatus
                    : undefined
                }
                resultsStatus={rowResults.resultsStatus}
                statsEngine={statsEngine}
                ssrPolyfills={ssrPolyfills}
                suspiciousChange={rowResults.suspiciousChange}
                suspiciousThreshold={rowResults.suspiciousThreshold}
                notEnoughData={!rowResults.enoughData}
                minSampleSize={getMinSampleSizeForMetric(row.metric)}
                minPercentChange={rowResults.minPercentChange}
                currentMetricTotal={rowResults.currentMetricTotal}
                pValueAdjustmentEnabled={!!appliedPValueCorrection}
              />
            ) : (
              <AlignedGraph
                id={`${id}_axis`}
                domain={domain}
                significant={true}
                showAxis={false}
                percent={differenceType === "relative"}
                axisOnly={true}
                graphWidth={graphCellWidth}
                height={32}
                fillRowHeight={!!redesign}
                ssrPolyfills={ssrPolyfills}
              />
            )}
          </td>
        )}
        {columnsToDisplay.includes("Lift") && (
          <>
            {j > 0 ? (
              <ChangeColumn
                metric={row.metric}
                pValueThreshold={pValueThreshold}
                stats={stats}
                rowResults={rowResults}
                differenceType={differenceType}
                statsEngine={statsEngine}
                className={clsx(resultsHighlightClassname, "pr-3")}
                ssrPolyfills={ssrPolyfills}
                additionalButton={additionalButton}
                minSampleSize={getMinSampleSizeForMetric(row.metric)}
                pValueAdjustmentEnabled={!!appliedPValueCorrection}
              />
            ) : (
              <td></td>
            )}
          </>
        )}
      </>
    );
  };

  // The redesign's dimension breakdown: each metric is one block of rows, its
  // dimension values listed under each compared variation.
  const renderDimensionGroups = ({
    onRowMouseMove,
    onRowMouseLeave,
    cancelTooltip,
  }: {
    onRowMouseMove: (e: React.MouseEvent) => void;
    onRowMouseLeave: () => void;
    cancelTooltip: () => void;
  }) => {
    const groups: {
      name: ExperimentTableRow;
      values: { row: ExperimentTableRow; i: number }[];
      showAll?: ExperimentTableRow;
    }[] = [];
    rows.forEach((row, i) => {
      if (row.labelOnly && !row.showAllValues) {
        groups.push({ name: row, values: [] });
        return;
      }
      const group = groups[groups.length - 1];
      if (!group) return;
      if (row.showAllValues) {
        group.showAll = row;
      } else if (!row.isHiddenByFilter) {
        group.values.push({ row, i });
      }
    });
    const compared = orderedVariations
      .map((v, j) => ({ v, j }))
      .filter(({ v, j }) => showVariations[j] && v.index !== baselineRow);
    const dataColumnCount =
      (showBaselineColumn ? 1 : 0) +
      (showVariationColumn ? 1 : 0) +
      (columnsToDisplay.includes("Chance to Win") ? 1 : 0);

    return groups.map((group, g) => {
      const entries = (rowsLayout ? compared : compared.slice(0, 1)).flatMap(
        ({ v, j }) => {
          const values = group.values.filter(
            ({ row }) =>
              !row.variationIndexes || row.variationIndexes.includes(v.index),
          );
          return values.map((value, k) => ({
            ...value,
            v,
            j,
            firstOfVariation: k === 0,
            // This variation's own row count, which is the whole group only
            // when no row names the variations it belongs to.
            variationRowCount: values.length,
          }));
        },
      );
      const metricRowSpan =
        Math.max(entries.length, 1) + (group.showAll ? 1 : 0);
      // Dropped with its header, for a table already scoped to one metric.
      const metricCell = showMetricNameColumn ? (
        <td
          className={clsx("variation", styles.nameCell, {
            [styles.singleRow]: metricRowSpan === 1,
          })}
          rowSpan={metricRowSpan}
        >
          <div className={styles.stickyName}>
            {renderLabelColumn({
              label: group.name.label,
              metric: group.name.metric,
              row: group.name,
              maxRows: 2,
              location: resultGroup,
            })}
          </div>
        </td>
      ) : null;
      return (
        <tbody
          key={`${id}-${group.name.metric.id}-${g}`}
          className="results-group-row"
        >
          {entries.length === 0 ? (
            <tr style={{ height: variationRowHeight }}>
              {metricCell}
              <td colSpan={columnCount - (metricCell ? 1 : 0)} />
            </tr>
          ) : null}
          {entries.map(
            ({ row, i, v, j, firstOfVariation, variationRowCount }, n) => {
              const rowResults = rowsResults[i]?.[j];
              const stats = row.variations[v.index] || {
                value: 0,
                cr: 0,
                users: 0,
              };
              const baseline = row.variations[baselineRow] || {
                value: 0,
                cr: 0,
                users: 0,
              };
              const computeError =
                getComputeErrorMessage(stats) ||
                getComputeErrorMessage(baseline);
              const issue = row.newMetricState ? (
                <NewMetricRowStatus
                  state={row.newMetricState}
                  onViewQueries={onViewNewMetricsUpdateQueries}
                />
              ) : rowResults === "query error" ? (
                "Query error"
              ) : rowResults === RowError.QUANTILE_AGGREGATION_ERROR ? (
                "Quantile metrics not available for pre-computed dimensions. Use a custom report instead."
              ) : computeError && !stats.users ? (
                computeError
              ) : null;
              const rowOnClick =
                effectiveOnRowClick && !row.newMetricState
                  ? effectiveOnRowClick
                  : undefined;
              return (
                <tr
                  key={`${row.sliceId ?? ""}-${i}-${j}`}
                  className={clsx("results-variation-row", {
                    // The overall result is what the values below it are
                    // compared against, so it is not shaded as one of them.
                    [styles.dimensionRow]: !row.isOverallRow,
                    [styles.overallRow]: row.isOverallRow,
                    [styles.childRow]: row.isChildRow,
                    [styles.variationStart]: firstOfVariation && n > 0,
                    [styles.clickableCells]: !!rowOnClick,
                  })}
                  style={{ height: variationRowHeight }}
                  onClick={
                    rowOnClick
                      ? (e) => {
                          cancelTooltip();
                          if (!isInteractiveElement(e.target as HTMLElement)) {
                            rowOnClick(row);
                          }
                        }
                      : undefined
                  }
                  onMouseMove={rowOnClick ? onRowMouseMove : undefined}
                  onMouseLeave={onRowMouseLeave}
                >
                  {n === 0 ? metricCell : null}
                  {rowsLayout && firstOfVariation
                    ? variationCell(v, variationRowCount)
                    : null}
                  <td className={styles.dimensionCell}>
                    {renderLabelColumn({
                      label: row.label,
                      metric: row.metric,
                      row,
                      location: resultGroup,
                    })}
                  </td>
                  {issue || !rowResults || typeof rowResults !== "object" ? (
                    <>
                      <td colSpan={dataColumnCount}>
                        {typeof issue === "string" ? (
                          <HelperText status="error" size="sm">
                            {issue}
                          </HelperText>
                        ) : (
                          issue
                        )}
                      </td>
                      {columnsToDisplay.includes("CI Graph") && (
                        <td className="graph-cell">
                          <AlignedGraph
                            id={`${id}_axis`}
                            domain={domain}
                            significant={true}
                            showAxis={false}
                            axisOnly={true}
                            graphWidth={graphCellWidth}
                            height={variationRowHeight}
                            fillRowHeight
                            ssrPolyfills={ssrPolyfills}
                          />
                        </td>
                      )}
                      {columnsToDisplay.includes("Lift") && <td />}
                    </>
                  ) : (
                    renderResultCells({
                      row,
                      i,
                      j,
                      stats,
                      baseline,
                      rowResults,
                    })
                  )}
                </tr>
              );
            },
          )}
          {group.showAll ? (
            <tr style={{ height: REDESIGN_SHOW_ALL_ROW_HEIGHT }}>
              {/* The name cell's rowSpan covers this row, where it exists. */}
              <td colSpan={columnCount - (showMetricNameColumn ? 1 : 0)}>
                {renderLabelColumn({
                  label: "",
                  metric: group.showAll.metric,
                  row: group.showAll,
                  location: resultGroup,
                })}
              </td>
            </tr>
          ) : null}
        </tbody>
      );
    });
  };

  return (
    <DrilldownTooltip enabled={drilldownEnabled}>
      {({
        onMouseMove: onRowMouseMove,
        onMouseLeave: onRowMouseLeave,
        onClick: onRowClick_,
      }) => (
        <div
          className={clsx("position-relative", {
            [styles.sectionCard]: !!redesign,
            [styles.spanningNames]: rowsLayout || dimensionColumn,
          })}
        >
          <div
            ref={tableContainerRef}
            className={clsx("experiment-results-wrapper", { overflowing })}
          >
            <div className="w-100" style={{ minWidth: 700 }}>
              <table id="main-results" className="experiment-results table-sm">
                <thead>
                  <tr
                    className="results-top-row"
                    style={{ height: headerHeight }}
                  >
                    {columnsToDisplay.includes("Metric & Variation Names") && (
                      <th
                        className={clsx("axis-col header-label lead-col", {
                          noStickyHeader,
                        })}
                        style={{
                          lineHeight: "15px",
                          width: labelColumnWidth * tableCellScale,
                        }}
                      >
                        <div
                          className="row px-0"
                          style={{
                            flexWrap: headerVariation ? "nowrap" : undefined,
                          }}
                        >
                          <span className="pl-1" />
                          <div
                            className="col-auto px-1"
                            style={{
                              wordBreak: "break-word",
                              overflowWrap: "anywhere",
                            }}
                          >
                            {title}
                          </div>
                          {editMetrics || headerVariation ? (
                            <div
                              className="col d-flex align-items-end px-0"
                              style={{ minWidth: 0 }}
                            >
                              {editMetrics ? (
                                <QuickEditButton
                                  label="Edit metrics"
                                  onClick={editMetrics}
                                  labelTooltip={false}
                                  dimmed
                                  inline
                                />
                              ) : null}
                              {headerVariation ? (
                                // The cell pads its title 2px more than the
                                // column labels this one lines up with. Over
                                // a folded variation column the chooser keeps
                                // that column's place: its width, less the 4px
                                // this cell's padding sets it further left.
                                <Box
                                  ml="auto"
                                  pl="2"
                                  mb="-2px"
                                  minWidth="0"
                                  flexShrink={variationFolded ? "0" : undefined}
                                  style={{
                                    width: variationFolded
                                      ? variationColumnWidth * tableCellScale -
                                        4
                                      : undefined,
                                  }}
                                >
                                  {variationChooser}
                                </Box>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </th>
                    )}

                    {!noRows ? (
                      <>
                        {rowsLayout && (
                          <th
                            style={{
                              width: variationColumnWidth * tableCellScale,
                            }}
                            className={clsx("axis-col label lead-col", {
                              noStickyHeader,
                            })}
                          >
                            {/* The chooser heads the value column when there
                                is one, which outlasts filtering to two. */}
                            {!showVariationColumn && variationChooser}
                          </th>
                        )}
                        {dimensionColumn && (
                          <th
                            style={{
                              width: dimensionColumnWidth * tableCellScale,
                            }}
                            className={clsx("axis-col label lead-col", {
                              noStickyHeader,
                            })}
                          >
                            <Flex align="center" gap="2" minWidth="0">
                              <DimensionValueChooserColumnLabel
                                label={
                                  <OverflowText
                                    maxWidth="100%"
                                    title={dimension}
                                  >
                                    Dimension
                                    {dimension ? ` (${dimension})` : ""}
                                  </OverflowText>
                                }
                                values={dimensionValues ?? []}
                                valuesFilter={dimensionValuesFilter ?? []}
                                setValuesFilter={setDimensionValuesFilter}
                              />
                              {/* The chooser normally heads the metric name
                                  column. Without that column, and with too few
                                  variations for one of their own, this is the
                                  only header left to name and filter them. */}
                              {dimensionChooserInHeader ? (
                                <Box ml="auto" minWidth="0">
                                  {variationChooser}
                                </Box>
                              ) : null}
                            </Flex>
                          </th>
                        )}
                        {showBaselineColumn && (
                          <th
                            style={{ width: valueWidth * tableCellScale }}
                            className={clsx("axis-col label", {
                              noStickyHeader,
                            })}
                          >
                            {baselineChooser}
                          </th>
                        )}
                        {showVariationColumn && (
                          <th
                            style={{ width: valueWidth * tableCellScale }}
                            className={clsx("axis-col label", {
                              noStickyHeader,
                            })}
                          >
                            {variationChooser}
                          </th>
                        )}
                        {columnsToDisplay.includes("Chance to Win") && (
                          <th
                            style={{
                              width:
                                (!redesign
                                  ? 130
                                  : statsEngine === "bayesian" ||
                                      appliedPValueCorrection
                                    ? 124
                                    : 88) * tableCellScale,
                            }}
                            className={clsx("axis-col label nowrap", {
                              noStickyHeader,
                            })}
                          >
                            {statsEngine === "bayesian" ? (
                              <Flex align="center">
                                Chance to Win
                                <SortButton column="significance" />
                              </Flex>
                            ) : sequentialTestingEnabled ||
                              appliedPValueCorrection ? (
                              <Tooltip
                                usePortal={true}
                                innerClassName={"text-left"}
                                body={
                                  <div style={{ lineHeight: 1.5 }}>
                                    {getPValueTooltip(
                                      !!sequentialTestingEnabled,
                                      appliedPValueCorrection,
                                      orgSettings.pValueThreshold ??
                                        DEFAULT_P_VALUE_THRESHOLD,
                                      tableRowAxis,
                                    )}
                                  </div>
                                }
                              >
                                <Flex align="center">
                                  {appliedPValueCorrection ? "Adj. " : ""}
                                  P-value
                                  <SortButton column="significance" />
                                </Flex>
                              </Tooltip>
                            ) : (
                              <Flex align="center">
                                P-value
                                <SortButton column="significance" />
                              </Flex>
                            )}
                          </th>
                        )}
                        {columnsToDisplay.includes("CI Graph") && (
                          <th
                            className={clsx("axis-col graph-cell", {
                              noStickyHeader,
                            })}
                            style={{
                              width:
                                (tableContainerRef?.current?.clientWidth ??
                                  900) < 900
                                  ? graphCellWidth
                                  : undefined,
                              minWidth:
                                (tableContainerRef?.current?.clientWidth ??
                                  900) >= 900
                                  ? graphCellWidth
                                  : undefined,
                            }}
                          >
                            <div className="position-relative">
                              <AlignedGraph
                                id={`${id}_axis`}
                                domain={domain}
                                significant={true}
                                showAxis={true}
                                axisOnly={true}
                                graphWidth={graphCellWidth}
                                percent={differenceType === "relative"}
                                height={headerHeight}
                                fillRowHeight={!!redesign}
                              />
                            </div>
                          </th>
                        )}
                        {columnsToDisplay.includes("Lift") && (
                          <th
                            style={{
                              // Not scaled with the table: the title and its
                              // sort button need all of it.
                              width: !redesign
                                ? 150 * tableCellScale
                                : differenceType === "scaled"
                                  ? 124
                                  : 100,
                            }}
                            className={clsx(
                              "axis-col label text-right text-nowrap",
                              {
                                noStickyHeader,
                              },
                            )}
                          >
                            <Flex className="nowrap" align="center">
                              <div className="flex-1" />
                              <DifferenceTypeChooserChangeColumnLabel
                                changeTitle={changeTitle}
                                differenceType={differenceType}
                                setDifferenceType={setDifferenceType}
                                statsEngine={
                                  statsEngine || DEFAULT_STATS_ENGINE
                                }
                                sequentialTestingEnabled={
                                  sequentialTestingEnabled
                                }
                                pValueCorrection={pValueCorrection ?? null}
                                pValueThreshold={pValueThreshold}
                                snapshot={snapshot}
                                phase={phase}
                                analysis={analysis}
                                setAnalysisSettings={setAnalysisSettings}
                                mutate={mutate}
                              />
                              <SortButton column="change" />
                            </Flex>
                          </th>
                        )}
                      </>
                    ) : (
                      <th
                        className={clsx("axis-col label", { noStickyHeader })}
                        colSpan={
                          columnCount -
                          (columnsToDisplay.includes("Metric & Variation Names")
                            ? 1
                            : 0)
                        }
                      />
                    )}
                  </tr>
                </thead>

                {dimensionColumn
                  ? renderDimensionGroups({
                      onRowMouseMove,
                      onRowMouseLeave,
                      cancelTooltip: onRowClick_,
                    })
                  : null}
                {(dimensionColumn ? [] : rows).map((row, i) => {
                  let showTimeSeriesButton =
                    showTimeSeriesButtonProp &&
                    isAuthenticated &&
                    baselineRow === 0 &&
                    !row.newMetricState &&
                    (tableRowAxis === "metric" ||
                      (tableRowAxis === "dimension" && row.isSliceRow));

                  // Force disabling of time series button for stopped experiments before we added this feature (& therefore data)
                  if (status === "stopped" && endDate <= "2025-04-03") {
                    showTimeSeriesButton = false;
                  }

                  const baseline = row.variations[baselineRow] || {
                    value: 0,
                    cr: 0,
                    users: 0,
                  };
                  let alreadyShownQueryError = false;
                  let alreadyShownQuantileError = false;
                  let alreadyShownComputeError = false;
                  let alreadyShownNewMetricState = false;
                  const rowOnClick =
                    effectiveOnRowClick && !row.newMetricState
                      ? effectiveOnRowClick
                      : undefined;

                  // In a dimension breakdown the same slice repeats under
                  // every dimension value, so the value is part of its id.
                  const rowId = row.sliceId
                    ? `${id}-${row.metric.id}-${
                        row.dimensionValue !== undefined
                          ? `${row.dimensionValue}-`
                          : ""
                      }${row.sliceId}`
                    : `${id}-${row.metric.id}-${i}`;

                  const funnelStepId =
                    row.childRowType === "funnelStep" &&
                    row.funnelStepIndex !== undefined
                      ? funnelStepMetricId(row.metric.id, row.funnelStepIndex)
                      : undefined;

                  const timeSeriesButton = showTimeSeriesButton ? (
                    <TimeSeriesButton
                      onClick={() => toggleVisibleTimeSeriesRowId(rowId)}
                      isActive={visibleTimeSeriesRowIds.includes(rowId)}
                    />
                  ) : null;

                  const includedLabelColumns = columnsToDisplay.filter((col) =>
                    col === "Baseline Average"
                      ? showBaselineColumn
                      : col === "Variation Averages"
                        ? showVariationColumn
                        : [
                            "Metric & Variation Names",
                            "Chance to Win",
                          ].includes(col),
                  );
                  let alreadyShownTimeSeriesButton = false;
                  // The rows layout names the metric once, beside every row
                  // of its variations.
                  const rowIssue =
                    !!row.newMetricState ||
                    !!rowsResults[i]?.some(
                      (r) =>
                        r === "query error" ||
                        r === RowError.QUANTILE_AGGREGATION_ERROR,
                    );
                  const variationRowCount = rowIssue
                    ? 1
                    : (rowsResults[i]?.filter(Boolean).length ?? 0);
                  let nameCellDrawn = false;
                  const nameCell = (rowSpan: number) => {
                    if (!rowsLayout || nameCellDrawn) return null;
                    nameCellDrawn = true;
                    return (
                      <td
                        className={clsx("variation", styles.nameCell, {
                          [styles.singleRow]: rowSpan === 1,
                        })}
                        rowSpan={rowSpan}
                      >
                        <div className={styles.stickyName}>
                          {renderLabelColumn({
                            label: row.label,
                            metric: row.metric,
                            row,
                            maxRows: 2,
                            location: resultGroup,
                          })}
                        </div>
                      </td>
                    );
                  };

                  return (
                    <React.Fragment key={rowId}>
                      {/* Skip rendering data if this row is hidden by dimension level filter */}
                      {!row.isHiddenByFilter && (
                        <>
                          {/* Render the main results tbody */}
                          <tbody
                            className={clsx("results-group-row", {
                              "child-row": row.isChildRow,
                              [styles.clickableRow]: !!rowOnClick,
                            })}
                            key={`${rowId}-tbody`}
                            onClick={
                              rowOnClick
                                ? (e) => {
                                    const target = e.target as HTMLElement;
                                    // Always cancel the drilldown tooltip: prevents stranding a pending tooltip
                                    onRowClick_();
                                    if (!isInteractiveElement(target)) {
                                      rowOnClick(row);
                                    }
                                  }
                                : undefined
                            }
                            onMouseMove={
                              rowOnClick ? onRowMouseMove : undefined
                            }
                            onMouseLeave={onRowMouseLeave}
                          >
                            {(() => {
                              const drawRowProps = {
                                labelColSpan:
                                  includedLabelColumns.length + leadColumnCount,
                                renderLabel: includedLabelColumns.length > 0,
                                renderGraph:
                                  columnsToDisplay.includes("CI Graph"),
                                renderLastColumn:
                                  columnsToDisplay.includes("Lift"),
                                fillRowHeight: !!redesign,
                                label: columnsToDisplay.includes(
                                  "Metric & Variation Names",
                                ) ? (
                                  renderLabelColumn({
                                    label: row.label,
                                    metric: row.metric,
                                    row,
                                    location: resultGroup,
                                  })
                                ) : (
                                  <></>
                                ),
                                graphCellWidth: columnsToDisplay.includes(
                                  "CI Graph",
                                )
                                  ? graphCellWidth
                                  : 0,
                                id,
                                domain,
                                ssrPolyfills,
                              };

                              if (row.labelOnly) {
                                return drawLabelRow({
                                  ...drawRowProps,
                                  rowHeight: redesign
                                    ? REDESIGN_LABEL_ONLY_ROW_HEIGHT
                                    : LABEL_ONLY_ROW_HEIGHT,
                                });
                              }

                              if (!compactResults && !rowsLayout) {
                                return drawEmptyRow({
                                  ...drawRowProps,
                                  className: "results-label-row",
                                  rowHeight: METRIC_LABEL_ROW_HEIGHT,
                                  lastColumnContent:
                                    timeSeriesButton !== null ? (
                                      <Flex justify="end" mr="1">
                                        {timeSeriesButton}
                                      </Flex>
                                    ) : undefined,
                                });
                              }

                              return null;
                            })()}

                            {!row.labelOnly &&
                              orderedVariations.map((v, j) => {
                                const stats = row.variations[v.index] || {
                                  value: 0,
                                  cr: 0,
                                  users: 0,
                                };
                                const rowResults = rowsResults?.[i]?.[j];
                                if (!rowResults) {
                                  return null;
                                }
                                if (row.newMetricState) {
                                  if (alreadyShownNewMetricState) return null;
                                  alreadyShownNewMetricState = true;
                                  return drawEmptyRow({
                                    key: j,
                                    className:
                                      "results-variation-row align-items-center",
                                    labelColSpan: includedLabelColumns.length,
                                    leadingCells: nameCell(1),
                                    renderLabel:
                                      includedLabelColumns.length > 0,
                                    renderGraph:
                                      columnsToDisplay.includes("CI Graph"),
                                    renderLastColumn:
                                      columnsToDisplay.includes("Lift"),
                                    fillRowHeight: !!redesign,
                                    label: (
                                      <>
                                        {compactResults ? (
                                          <div className="position-relative">
                                            {renderLabelColumn({
                                              label: row.label,
                                              metric: row.metric,
                                              row,
                                              location: resultGroup,
                                            })}
                                          </div>
                                        ) : null}
                                        <NewMetricRowStatus
                                          state={row.newMetricState}
                                          onViewQueries={
                                            onViewNewMetricsUpdateQueries
                                          }
                                        />
                                      </>
                                    ),
                                    graphCellWidth: columnsToDisplay.includes(
                                      "CI Graph",
                                    )
                                      ? graphCellWidth
                                      : 0,
                                    rowHeight: variationRowHeight,
                                    id,
                                    domain,
                                    ssrPolyfills,
                                  });
                                }
                                if (
                                  rowResults === "query error" ||
                                  rowResults ===
                                    RowError.QUANTILE_AGGREGATION_ERROR
                                ) {
                                  const isQueryError =
                                    rowResults === "query error";
                                  const alreadyShownError = isQueryError
                                    ? alreadyShownQueryError
                                    : alreadyShownQuantileError;

                                  if (!alreadyShownError) {
                                    if (isQueryError) {
                                      alreadyShownQueryError = true;
                                    } else {
                                      alreadyShownQuantileError = true;
                                    }

                                    return drawEmptyRow({
                                      key: j,
                                      className: clsx(
                                        "results-variation-row align-items-center error-row",
                                        {
                                          "last-before-slice-header":
                                            !row.isSliceRow &&
                                            i < rows.length - 1 &&
                                            rows[i + 1].isSliceRow &&
                                            JSON.stringify(
                                              rows[i + 1].sliceLevels,
                                            ) !==
                                              JSON.stringify(
                                                rows[i]?.sliceLevels || [],
                                              ) &&
                                            j === orderedVariations.length - 1,
                                        },
                                      ),
                                      labelColSpan: includedLabelColumns.length,
                                      leadingCells: nameCell(1),
                                      renderLabel:
                                        includedLabelColumns.length > 0,
                                      renderGraph:
                                        columnsToDisplay.includes("CI Graph"),
                                      renderLastColumn:
                                        columnsToDisplay.includes("Lift"),
                                      fillRowHeight: !!redesign,
                                      label: (
                                        <>
                                          {compactResults ? (
                                            <div className="position-relative">
                                              {renderLabelColumn({
                                                label: row.label,
                                                metric: row.metric,
                                                row,
                                                location: resultGroup,
                                              })}
                                            </div>
                                          ) : null}
                                          <HelperText
                                            status="error"
                                            size="sm"
                                            mx="2"
                                          >
                                            {isQueryError
                                              ? "Query error"
                                              : "Quantile metrics not available for pre-computed dimensions. Use a custom report instead."}
                                          </HelperText>
                                        </>
                                      ),
                                      graphCellWidth: columnsToDisplay.includes(
                                        "CI Graph",
                                      )
                                        ? graphCellWidth
                                        : 0,
                                      rowHeight: variationRowHeight,
                                      id,
                                      domain,
                                      ssrPolyfills,
                                    });
                                  } else {
                                    return null;
                                  }
                                }

                                // Show a whole-row error only when this variation has no data to show
                                const computeError =
                                  getComputeErrorMessage(stats) ||
                                  getComputeErrorMessage(baseline);
                                if (computeError && !stats.users) {
                                  if (alreadyShownComputeError && !rowsLayout) {
                                    return null;
                                  }
                                  alreadyShownComputeError = true;
                                  return drawEmptyRow({
                                    key: j,
                                    className: clsx(
                                      "results-variation-row align-items-center error-row",
                                      {
                                        "last-before-slice-header":
                                          !row.isSliceRow &&
                                          i < rows.length - 1 &&
                                          rows[i + 1].isSliceRow &&
                                          JSON.stringify(
                                            rows[i + 1].sliceLevels,
                                          ) !==
                                            JSON.stringify(
                                              rows[i]?.sliceLevels || [],
                                            ) &&
                                          j === orderedVariations.length - 1,
                                      },
                                    ),
                                    labelColSpan:
                                      includedLabelColumns.length -
                                      (rowsLayout ? 1 : 0),
                                    leadingCells: rowsLayout ? (
                                      <>
                                        {nameCell(variationRowCount)}
                                        {variationCell(v)}
                                      </>
                                    ) : undefined,
                                    renderLabel:
                                      includedLabelColumns.length > 0,
                                    renderGraph:
                                      columnsToDisplay.includes("CI Graph"),
                                    renderLastColumn:
                                      columnsToDisplay.includes("Lift"),
                                    fillRowHeight: !!redesign,
                                    label: (
                                      <>
                                        {compactResults ? (
                                          <div className="position-relative">
                                            {renderLabelColumn({
                                              label: row.label,
                                              metric: row.metric,
                                              row,
                                              location: resultGroup,
                                            })}
                                          </div>
                                        ) : null}
                                        <HelperText
                                          status="error"
                                          size="sm"
                                          mx="2"
                                        >
                                          {computeError}
                                        </HelperText>
                                      </>
                                    ),
                                    graphCellWidth: columnsToDisplay.includes(
                                      "CI Graph",
                                    )
                                      ? graphCellWidth
                                      : 0,
                                    rowHeight: variationRowHeight,
                                    id,
                                    domain,
                                    ssrPolyfills,
                                  });
                                }

                                const showTimeSeriesButtonHere =
                                  compactResults ||
                                  (rowsLayout && !alreadyShownTimeSeriesButton);
                                alreadyShownTimeSeriesButton = true;

                                return (
                                  <tr
                                    className={clsx(
                                      "results-variation-row align-items-center",
                                      {
                                        "last-before-slice-header":
                                          !row.isSliceRow &&
                                          i < rows.length - 1 &&
                                          rows[i + 1].isSliceRow &&
                                          JSON.stringify(
                                            rows[i + 1].sliceLevels,
                                          ) !==
                                            JSON.stringify(
                                              rows[i]?.sliceLevels || [],
                                            ) &&
                                          j === orderedVariations.length - 1,
                                      },
                                    )}
                                    key={j}
                                    style={{
                                      height: variationRowHeight,
                                    }}
                                  >
                                    {rowsLayout ? (
                                      <>
                                        {nameCell(variationRowCount)}
                                        {variationCell(v)}
                                      </>
                                    ) : (
                                      columnsToDisplay.includes(
                                        "Metric & Variation Names",
                                      ) && (
                                        <td
                                          className="variation position-relative"
                                          style={{
                                            width: 220 * tableCellScale,
                                          }}
                                        >
                                          {!compactResults ? (
                                            <div
                                              className={`d-flex align-items-center ml-2 ${
                                                row.isChildRow
                                                  ? "pl-4"
                                                  : dimension
                                                    ? "pl-2" // less padding because no expansion buttons
                                                    : "pl-3"
                                              }`}
                                              style={{
                                                width: 200 * tableCellScale,
                                              }}
                                            >
                                              <VariationLabel
                                                number={v.index}
                                                name={v.name}
                                                size="md"
                                              />
                                            </div>
                                          ) : (
                                            renderLabelColumn({
                                              label: row.label,
                                              metric: row.metric,
                                              row,
                                              maxRows: 3,
                                              location: resultGroup,
                                            })
                                          )}
                                        </td>
                                      )
                                    )}
                                    {renderResultCells({
                                      row,
                                      i,
                                      j,
                                      stats,
                                      baseline,
                                      rowResults,
                                      additionalButton: showTimeSeriesButtonHere
                                        ? timeSeriesButton
                                        : undefined,
                                    })}
                                  </tr>
                                );
                              })}

                            {!row.labelOnly &&
                              visibleTimeSeriesRowIds.includes(rowId) && (
                                <tr
                                  style={
                                    !row.isSliceRow
                                      ? { backgroundColor: "var(--slate-a2)" }
                                      : undefined
                                  }
                                >
                                  <td
                                    colSpan={columnCount}
                                    style={{ padding: 0 }}
                                  >
                                    <div
                                      className={
                                        initiallyVisibleRowIdsRef.current.has(
                                          rowId,
                                        )
                                          ? undefined
                                          : styles.expandAnimation
                                      }
                                    >
                                      <div
                                        className={styles.timeSeriesCell}
                                        style={{
                                          width: visibleWidth ?? undefined,
                                        }}
                                      >
                                        <ExperimentMetricTimeSeriesGraphWrapper
                                          experimentId={experimentId}
                                          phase={phase}
                                          snapshotSettings={snapshot?.settings}
                                          metric={row.metric}
                                          differenceType={differenceType}
                                          variations={timeSeriesVariations}
                                          showVariations={showVariations}
                                          statsEngine={statsEngine}
                                          pValueAdjustmentEnabled={
                                            !!appliedPValueCorrection
                                          }
                                          firstDateToRender={getValidDate(
                                            startDate,
                                          )}
                                          sliceId={row.sliceId}
                                          funnelStepId={funnelStepId}
                                          baselineRow={baselineRow}
                                          unavailableMessage={timeSeriesMessage}
                                          preloadedTimeSeries={
                                            preloadedTimeSeries
                                          }
                                          dimensionId={dimensionId}
                                          dimensionValue={dimensionValue}
                                          oneSided={oneSided}
                                        />
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                          </tbody>
                        </>
                      )}
                    </React.Fragment>
                  );
                })}
              </table>
              {noRows ? (
                <div className="text-muted ml-2 pl-1 py-2">
                  {hasUnfilteredMetrics ? (
                    <em>Some metrics are hidden by filters.</em>
                  ) : (
                    <>
                      <em>No metrics yet</em>
                      <div className="small">
                        Add metrics to start tracking the performance of your
                        experiment.
                      </div>
                    </>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </DrilldownTooltip>
  );
}

function drawLabelRow({
  labelColSpan,
  renderLabel,
  renderGraph,
  renderLastColumn,
  fillRowHeight,
  label,
  graphCellWidth,
  rowHeight = METRIC_LABEL_ROW_HEIGHT,
  id,
  domain,
  ssrPolyfills,
}: {
  labelColSpan: number;
  renderLabel: boolean;
  renderGraph: boolean;
  renderLastColumn: boolean;
  fillRowHeight: boolean;
  label?: string | ReactElement;
  graphCellWidth: number;
  rowHeight?: number;
  id: string;
  domain: [number, number];
  ssrPolyfills?: SSRPolyfills;
}) {
  return (
    <tr style={{ height: rowHeight }} className="results-label-row">
      {renderLabel && (
        <td colSpan={labelColSpan} className="position-relative">
          {label}
        </td>
      )}

      {renderGraph && (
        <td className="graph-cell">
          <AlignedGraph
            id={`${id}_axis`}
            domain={domain}
            significant={true}
            showAxis={false}
            axisOnly={true}
            graphWidth={graphCellWidth}
            height={rowHeight}
            fillRowHeight={fillRowHeight}
            ssrPolyfills={ssrPolyfills}
          />
        </td>
      )}

      {renderLastColumn && <td></td>}
    </tr>
  );
}

function drawEmptyRow({
  key,
  className,
  style,
  label,
  graphCellWidth,
  rowHeight = SPACER_ROW_HEIGHT,
  id,
  domain,
  ssrPolyfills,
  lastColumnContent,
  renderLabel,
  labelColSpan,
  renderGraph,
  renderLastColumn,
  fillRowHeight,
  leadingCells,
}: {
  key?: number | string;
  className?: string;
  style?: CSSProperties;
  label?: string | ReactElement;
  graphCellWidth: number;
  rowHeight?: number;
  id: string;
  domain: [number, number];
  ssrPolyfills?: SSRPolyfills;
  lastColumnContent?: ReactElement;
  renderLabel: boolean;
  labelColSpan: number;
  renderGraph: boolean;
  renderLastColumn: boolean;
  fillRowHeight: boolean;
  leadingCells?: ReactNode;
}) {
  return (
    <tr key={key} style={{ height: rowHeight, ...style }} className={className}>
      {leadingCells}
      {renderLabel && (
        <td colSpan={labelColSpan} className="position-relative">
          {label}
        </td>
      )}

      {renderGraph && (
        <td className="graph-cell">
          <AlignedGraph
            id={`${id}_axis`}
            domain={domain}
            significant={true}
            showAxis={false}
            axisOnly={true}
            graphWidth={graphCellWidth}
            height={rowHeight}
            fillRowHeight={fillRowHeight}
            ssrPolyfills={ssrPolyfills}
          />
        </td>
      )}

      {renderLastColumn && <td>{lastColumnContent}</td>}
    </tr>
  );
}

function getPValueTooltip(
  sequentialTestingEnabled: boolean,
  pValueCorrection: PValueCorrection,
  pValueThreshold: number,
  tableRowAxis: "dimension" | "metric",
) {
  return (
    <>
      {sequentialTestingEnabled && (
        <div className={pValueCorrection ? "mb-3" : ""}>
          Sequential testing is enabled. These are &apos;always valid
          p-values&apos; and robust to peeking. They have a slightly different
          interpretation to normal p-values and can often be 1.000. Nonetheless,
          the interpretation remains that the result is still statistically
          significant if it drops below your threshold ({pValueThreshold}).
        </div>
      )}
      {pValueCorrection && (
        <div>
          The p-values presented below are adjusted for multiple comparisons
          using the {pValueCorrection} method. P-values were adjusted across
          tests for
          {tableRowAxis === "dimension"
            ? " all dimension values, goal metrics, and variations"
            : " all goal metrics and variations"}
          .
        </div>
      )}
    </>
  );
}
