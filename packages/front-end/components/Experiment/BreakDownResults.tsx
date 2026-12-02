import { FC, Fragment, useMemo, useState } from "react";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import {
  ExperimentReportResultDimension,
  ExperimentReportVariation,
  MetricSnapshotSettings,
} from "shared/types/report";
import {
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
import {
  ExperimentMetricDefinition,
  ExperimentSortBy,
  SetExperimentSortBy,
  formatDimensionValueForDisplay,
  isFactFunnelMetric,
} from "shared/experiments";
import { NULL_DIMENSION_VALUE } from "shared/constants";
import { CustomMetricSlice } from "shared/validators";
import { FaCaretRight } from "react-icons/fa";
import { PiChartBar } from "react-icons/pi";
import Collapsible from "react-collapsible";
import { useDefinitions } from "@/services/DefinitionsContext";
import { getDimensionDisplayName } from "@/components/Dimensions/DimensionChooser";
import { ExperimentTableRow } from "@/services/experiments";
import ResultsTable, {
  RESULTS_TABLE_COLUMNS,
  REDESIGN_CHILD_INDENT,
  REDESIGN_DIMENSION_CHEVRON_INDENT,
  REDESIGN_DIMENSION_VALUE_INDENT,
  REDESIGN_SLICE_INDENT,
} from "@/components/Experiment/ResultsTable";
import ResultsRowCaret from "@/components/Experiment/ResultsRowCaret";
import Text from "@/ui/Text";
import { QueryStatusData } from "@/components/Queries/RunQueriesButton";
import { getRenderLabelColumn } from "@/components/Experiment/CompactResults";
import FunnelStepLabel from "@/components/Experiment/FunnelStepLabel";
import FunnelStepSliceLink, {
  funnelMetricHasSlices,
} from "@/components/Experiment/FunnelStepSliceLink";
import RadixTooltip from "@/ui/Tooltip";
import { SSRPolyfills } from "@/hooks/useSSRPolyfills";
import {
  DEFAULT_VISIBLE_DIMENSION_VALUES,
  limitDimensionValueRows,
  useExperimentDimensionRows,
} from "@/hooks/useExperimentDimensionRows";
import useOrgSettings from "@/hooks/useOrgSettings";
import {
  DrilldownOptions,
  useMetricDrilldownContext,
} from "@/components/MetricDrilldown/useMetricDrilldownContext";
import StatsAdjustmentBadge, {
  useLargeAdjustmentImpacts,
} from "@/components/MetricDrilldown/StatsAdjustmentBadge";
import Link from "@/ui/Link";
import EmptyStateMessage from "@/components/EmptyStateMessage";
import Callout from "@/ui/Callout";
import TruncatedText from "@/ui/TruncatedText";
import UsersTable from "./UsersTable";

export const includeVariation = (
  d: ExperimentReportResultDimension,
  dimensionValuesFilter?: string[],
): boolean => {
  return (
    !dimensionValuesFilter ||
    dimensionValuesFilter.length === 0 ||
    dimensionValuesFilter.includes(d.name)
  );
};

export const RESULT_GROUP_LABELS = {
  goal: "Goal Metrics",
  secondary: "Secondary Metrics",
  guardrail: "Guardrail Metrics",
} as const;

function getRowDimensionValue(row: ExperimentTableRow): string {
  return row.dimensionValue ?? (typeof row.label === "string" ? row.label : "");
}

const getDimensionRowKey = (row: ExperimentTableRow) =>
  `${row.metric.id}:${getRowDimensionValue(row)}`;

const BreakDownResults: FC<{
  experimentId: string;
  significanceThresholds: SignificanceThresholds;
  results: ExperimentReportResultDimension[];
  queryStatusData?: QueryStatusData;
  variations: ExperimentReportVariation[];
  variationFilter?: number[];
  setVariationFilter?: (variationFilter: number[]) => void;
  baselineRow?: number;
  columnsFilter?: Array<(typeof RESULTS_TABLE_COLUMNS)[number]>;
  goalMetrics: string[];
  secondaryMetrics: string[];
  guardrailMetrics: string[];
  metricOverrides: MetricOverride[];
  idPrefix?: string;
  dimensionId: string;
  dimensionValuesFilter?: string[];
  isLatestPhase: boolean;
  phase: number;
  startDate: string;
  endDate: string;
  reportDate: Date;
  activationMetric?: string;
  status: ExperimentStatus;
  statsEngine: StatsEngine;
  pValueCorrection?: PValueCorrection;
  settingsForSnapshotMetrics?: MetricSnapshotSettings[];
  sequentialTestingEnabled?: boolean;
  showErrorsOnQuantileMetrics?: boolean;
  differenceType: DifferenceType;
  metricTagFilter?: string[];
  metricsFilter?: string[];
  experimentType?: ExperimentType;
  ssrPolyfills?: SSRPolyfills;
  renderMetricName?: (
    metric: ExperimentMetricDefinition,
  ) => React.ReactElement | string;
  noStickyHeader?: boolean;
  sortBy?: ExperimentSortBy;
  setSortBy?: SetExperimentSortBy;
  sortDirection?: "asc" | "desc" | null;
  setSortDirection?: (d: "asc" | "desc" | null) => void;
  customMetricOrder?: string[];
  analysisBarSettings?: {
    variationFilter: number[];
  };
  setBaselineRow?: (baselineRow: number) => void;
  snapshot?: ExperimentSnapshotInterface;
  analysis?: ExperimentSnapshotAnalysis;
  setAnalysisSettings?: (
    settings: ExperimentSnapshotAnalysisSettings | null,
  ) => void;
  mutate?: () => Promise<unknown>;
  setDifferenceType?: (differenceType: DifferenceType) => void;
  customMetricSlices?: CustomMetricSlice[];
  redesign?: { showValue: boolean };
  editMetrics?: () => void;
}> = ({
  experimentId,
  significanceThresholds,
  dimensionId,
  dimensionValuesFilter,
  results,
  queryStatusData,
  variations,
  variationFilter,
  setVariationFilter,
  baselineRow,
  columnsFilter,
  goalMetrics,
  secondaryMetrics,
  metricOverrides,
  idPrefix,
  guardrailMetrics,
  isLatestPhase,
  phase,
  startDate,
  endDate,
  activationMetric,
  status,
  reportDate,
  statsEngine,
  pValueCorrection,
  settingsForSnapshotMetrics,
  sequentialTestingEnabled,
  showErrorsOnQuantileMetrics,
  differenceType,
  metricTagFilter,
  metricsFilter,
  experimentType,
  ssrPolyfills,
  renderMetricName,
  noStickyHeader,
  sortBy,
  setSortBy,
  sortDirection,
  setSortDirection,
  customMetricOrder,
  analysisBarSettings,
  setBaselineRow,
  snapshot,
  analysis,
  setAnalysisSettings,
  mutate,
  setDifferenceType,
  customMetricSlices,
  redesign,
  editMetrics,
}) => {
  const {
    getDimensionById,
    getExperimentMetricById,
    getFactTableById: _getFactTableById,
  } = useDefinitions();
  const getFactTableById = ssrPolyfills?.getFactTableById || _getFactTableById;

  const _settings = useOrgSettings();
  const settings = ssrPolyfills?.useOrgSettings?.() || _settings;

  // Detect drilldown context for automatic row click handling
  const drilldownContext = useMetricDrilldownContext();

  // Funnel step and metric slice child rows nest under their dimension-value
  // parent and stay collapsed until the parent's chevron is toggled. The key matches the
  // `parentRowId` (`metricId:dimensionValue`) each child row carries.
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const toggleExpandedRow = (parentRowId: string) => {
    setExpandedRows((prev) => ({ ...prev, [parentRowId]: !prev[parentRowId] }));
  };

  const [showAllValues, setShowAllValues] = useState<Record<string, boolean>>(
    {},
  );

  // Resolved per metric rather than per row: a step row only links to the
  // drilldown when the funnel actually has slices to show there.
  const funnelSlicesByMetricId = new Map<string, boolean>();
  const hasFunnelSlices = (metric: ExperimentMetricDefinition): boolean => {
    const cached = funnelSlicesByMetricId.get(metric.id);
    if (cached !== undefined) return cached;
    const hasSlices = funnelMetricHasSlices({
      metric,
      customMetricSlices,
      getFactTableById,
    });
    funnelSlicesByMetricId.set(metric.id, hasSlices);
    return hasSlices;
  };

  const dimension =
    getDimensionDisplayName(
      dimensionId,
      (id) =>
        ssrPolyfills?.getDimensionById?.(id)?.name ||
        getDimensionById(id)?.name ||
        undefined,
    ) || "Dimension";

  const { tables } = useExperimentDimensionRows({
    results,
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    metricOverrides,
    ssrPolyfills,
    metricTagFilter,
    metricsFilter,
    sortBy,
    sortDirection,
    customMetricOrder,
    analysisBarSettings,
    settingsForSnapshotMetrics,
    dimensionValuesFilter,
    showErrorsOnQuantileMetrics,
    customMetricSlices,
  });

  const activationMetricObj = activationMetric
    ? ssrPolyfills?.getExperimentMetricById?.(activationMetric) ||
      getExperimentMetricById(activationMetric)
    : undefined;

  const isBandit = experimentType === "multi-armed-bandit";
  const isHoldout = experimentType === "holdout";

  // Wrap drilldown to include dimension info
  const openDimensionDrilldown = drilldownContext
    ? (
        row: ExperimentTableRow,
        options?: Omit<DrilldownOptions, "dimensionInfo">,
      ) => {
        // A label-only row names a metric or reveals held-back values; it has
        // no dimension value to drill into.
        if (row.labelOnly) return;
        const rawValue = getRowDimensionValue(row);
        const value = formatDimensionValueForDisplay(rawValue);
        drilldownContext.openDrilldown(row, {
          ...options,
          dimensionInfo: { id: dimensionId, name: dimension, value, rawValue },
        });
      }
    : undefined;

  // The redesign shows one table per section, with each metric's rows under a
  // label row for its name, and holds back all but the first few dimension
  // values behind "Show all values".
  const displayTables = redesign
    ? (["goal", "secondary", "guardrail"] as const)
        .map((resultGroup) => {
          const sectionTables = tables.filter(
            (t) => t.rows[0]?.resultGroup === resultGroup,
          );
          return {
            resultGroup,
            metric: sectionTables[0]?.metric,
            rows: sectionTables.flatMap<ExperimentTableRow>((t) => {
              const { rows: valueRows, hiddenCount } = showAllValues[
                t.metric.id
              ]
                ? { rows: t.rows, hiddenCount: 0 }
                : limitDimensionValueRows(
                    t.rows,
                    DEFAULT_VISIBLE_DIMENSION_VALUES,
                  );
              return [
                {
                  label: t.metric.name,
                  metric: t.metric,
                  metricOverrideFields: [],
                  variations: [],
                  resultGroup,
                  labelOnly: true,
                  replacedByMetricName: t.rows[0]?.replacedByMetricName,
                },
                ...valueRows,
                ...(hiddenCount
                  ? [
                      {
                        label: "",
                        metric: t.metric,
                        metricOverrideFields: [],
                        variations: [],
                        resultGroup,
                        labelOnly: true,
                        showAllValues: hiddenCount,
                      } as ExperimentTableRow,
                    ]
                  : []),
              ];
            }),
          };
        })
        .flatMap((t) => (t.metric ? [{ ...t, metric: t.metric }] : []))
    : tables.map((t) => ({ ...t, resultGroup: t.rows[0]?.resultGroup }));

  // Built from every row, not the displayed ones: the cut held back by
  // "Show all values" must not change a metric's adjustment impacts.
  const tableRows = useMemo(
    () => tables.flatMap((table) => table.rows),
    [tables],
  );
  const getStatsAdjustmentImpacts = useLargeAdjustmentImpacts({
    rows: tableRows,
    getKey: getDimensionRowKey,
    baselineRow,
    variationFilter,
    statsEngine,
    differenceType,
    significanceThresholds,
    ssrPolyfills,
  });

  return (
    <div className="mb-3">
      <div className="mb-4">
        {dimensionId === "pre:activation" && activationMetricObj && (
          <Callout status="info" mt="1" mx="3">
            Your experiment has an Activation Metric (
            <strong>{activationMetricObj?.name}</strong>
            ). This report lets you compare activated users with those who
            entered into the experiment, but were not activated.
          </Callout>
        )}
        {!isBandit && !redesign && (
          <div className="users">
            <Collapsible
              trigger={
                <Link className="d-inline-flex mx-3 align-items-center">
                  <FaCaretRight className="chevron mr-1" />
                  View dimension breakdown
                </Link>
              }
              transitionTime={100}
            >
              <UsersTable
                dimension={dimension}
                dimensionValuesFilter={dimensionValuesFilter}
                results={results}
                variations={variations}
                settings={settings}
              />
            </Collapsible>
          </div>
        )}
      </div>

      {displayTables.map((table, i) => {
        // Hide child rows (funnel steps, metric slices) whose dimension-value
        // parent is collapsed.
        const visibleRows = table.rows.filter(
          (row) =>
            !row.isChildRow ||
            !row.parentRowId ||
            !!expandedRows[row.parentRowId],
        );
        return (
          <Fragment key={table.metric.id + "_" + i}>
            {redesign ? null : (
              <h4
                className="mt-2 mb-1 d-flex position-relative ml-2"
                style={{ gap: 4 }}
              >
                {table.rows[0]?.resultGroup === "goal"
                  ? "Goal Metric"
                  : table.rows[0]?.resultGroup === "secondary"
                    ? "Secondary Metric"
                    : table.rows[0]?.resultGroup === "guardrail"
                      ? "Guardrail Metric"
                      : null}
              </h4>
            )}
            <ResultsTable
              key={i}
              redesign={redesign}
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
              columnsFilter={columnsFilter}
              rows={visibleRows}
              onRowClick={openDimensionDrilldown}
              dimension={dimension}
              id={
                (idPrefix ? `${idPrefix}_` : "") +
                (redesign && table.resultGroup
                  ? table.resultGroup
                  : table.metric.id)
              }
              tableRowAxis="dimension" // todo: dynamic grouping?
              labelHeader={
                redesign && table.resultGroup ? (
                  RESULT_GROUP_LABELS[table.resultGroup]
                ) : renderMetricName ? (
                  renderMetricName(table.metric)
                ) : (
                  <div style={{ marginBottom: 2 }}>
                    {getRenderLabelColumn({})({
                      label: table.metric.name,
                      metric: table.metric,
                      row: table.rows[0],
                    })}
                  </div>
                )
              }
              editMetrics={redesign ? editMetrics : undefined}
              statsEngine={statsEngine}
              sequentialTestingEnabled={sequentialTestingEnabled}
              pValueCorrection={pValueCorrection}
              differenceType={differenceType}
              setDifferenceType={setDifferenceType}
              renderLabelColumn={({ label, row }) => {
                if (row?.showAllValues) {
                  return (
                    <Box pl={`${REDESIGN_DIMENSION_VALUE_INDENT}px`}>
                      <Link
                        onClick={() =>
                          setShowAllValues((prev) => ({
                            ...prev,
                            [row.metric.id]: true,
                          }))
                        }
                      >
                        Show all values ({row.showAllValues})
                      </Link>
                    </Box>
                  );
                }
                if (row?.childRowType === "funnelStep") {
                  const rawValue =
                    row.dimensionValue ??
                    (typeof row.label === "string" ? row.label : "");
                  return (
                    <Flex justify="between" align="start" width="100%">
                      <FunnelStepLabel
                        label={label}
                        row={row}
                        redesign={!!redesign}
                        // What expands under a dimension value sits a step
                        // further in than the value itself.
                        indent={redesign ? REDESIGN_CHILD_INDENT : undefined}
                      />
                      {hasFunnelSlices(row.metric) && (
                        <FunnelStepSliceLink
                          row={row}
                          dimensionInfo={{
                            id: dimensionId,
                            name: dimension,
                            value: formatDimensionValueForDisplay(rawValue),
                            rawValue,
                          }}
                        />
                      )}
                    </Flex>
                  );
                }
                if (row?.isSliceRow || row?.labelOnly) {
                  return (
                    <div
                      style={{
                        // A slice's own label already indents this far in.
                        paddingLeft:
                          row.isSliceRow && redesign
                            ? REDESIGN_CHILD_INDENT - REDESIGN_SLICE_INDENT
                            : undefined,
                      }}
                    >
                      {getRenderLabelColumn({ redesign: !!redesign })({
                        label,
                        metric: row.metric,
                        row,
                      })}
                    </div>
                  );
                }

                const hasSteps = !!row?.numChildren;
                const parentRowId = `${row?.metric?.id}:${row?.label ?? ""}`;
                const isExpanded = !!expandedRows[parentRowId];
                const childLabel = isFactFunnelMetric(
                  row?.metric ?? table.metric,
                )
                  ? "funnel steps"
                  : "metric slices";
                const statsAdjustmentImpacts = row
                  ? getStatsAdjustmentImpacts(row)
                  : [];
                const rowName =
                  typeof label === "string" && label
                    ? formatDimensionValueForDisplay(label)
                    : "unknown";
                const value = label ? (
                  label === NULL_DIMENSION_VALUE ? (
                    <em>{formatDimensionValueForDisplay(label)}</em>
                  ) : typeof label === "string" ? (
                    <TruncatedText
                      text={label}
                      weight="semibold"
                      color={redesign ? "text-high" : undefined}
                    />
                  ) : (
                    label
                  )
                ) : (
                  <em>unknown</em>
                );
                return (
                  <Flex
                    align="center"
                    gap="1"
                    // Bootstrap's padding would override the indent below.
                    className={redesign ? undefined : "pl-3 font-weight-bold"}
                    style={{
                      color: redesign ? undefined : "var(--color-text-mid)",
                      // Under its metric's name.
                      paddingLeft: redesign
                        ? REDESIGN_DIMENSION_VALUE_INDENT
                        : undefined,
                    }}
                  >
                    {hasSteps ? (
                      <span
                        style={{
                          position: "absolute",
                          left: redesign
                            ? REDESIGN_DIMENSION_CHEVRON_INDENT
                            : 7,
                          top: 0,
                          bottom: 0,
                          display: "flex",
                          alignItems: "center",
                        }}
                      >
                        <RadixTooltip
                          content={
                            isExpanded
                              ? `Collapse ${childLabel}`
                              : `Expand ${childLabel}`
                          }
                          side="top"
                        >
                          <IconButton
                            size="1"
                            variant="ghost"
                            radius="full"
                            aria-label={
                              isExpanded
                                ? `Collapse ${childLabel} for ${rowName}`
                                : `Expand ${childLabel} for ${rowName}`
                            }
                            onClick={() => toggleExpandedRow(parentRowId)}
                          >
                            <ResultsRowCaret
                              open={isExpanded}
                              redesign={!!redesign}
                            />
                          </IconButton>
                        </RadixTooltip>
                      </span>
                    ) : null}
                    <span
                      className={hasSteps && !redesign ? "ml-2" : undefined}
                      style={{ minWidth: 0 }}
                    >
                      {redesign ? (
                        <Flex align="center" style={{ minWidth: 0 }}>
                          <Text
                            weight="regular"
                            color="text-mid"
                            whiteSpace="nowrap"
                          >
                            {dimension}:&nbsp;
                          </Text>
                          {value}
                        </Flex>
                      ) : (
                        value
                      )}
                    </span>
                    {row && statsAdjustmentImpacts.length ? (
                      <StatsAdjustmentBadge
                        impacts={statsAdjustmentImpacts}
                        onClick={
                          openDimensionDrilldown
                            ? () =>
                                openDimensionDrilldown(row, {
                                  initialTab: "debug",
                                })
                            : undefined
                        }
                      />
                    ) : null}
                  </Flex>
                );
              }}
              isTabActive={true}
              isBandit={isBandit}
              ssrPolyfills={ssrPolyfills}
              noStickyHeader={noStickyHeader}
              isHoldout={isHoldout}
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
            {/* The redesign's section card carries its own bottom margin. */}
            {redesign ? null : <Box mb="5" />}
          </Fragment>
        );
      })}
      {redesign && !displayTables.length ? (
        <Box py="6">
          {metricTagFilter?.length || metricsFilter?.length ? (
            <EmptyStateMessage
              icon={<PiChartBar />}
              title="No metrics match your filters"
              description="Every metric is hidden by the filters in View Options. Clear them to see this dimension's results."
            />
          ) : (
            <EmptyStateMessage
              icon={<PiChartBar />}
              title="No results for this dimension"
              description="This dimension has no values with data in the latest analysis. Try another dimension, or update the results."
            />
          )}
        </Box>
      ) : null}
    </div>
  );
};
export default BreakDownResults;
