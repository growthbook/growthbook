import { SnapshotMetric } from "shared/types/experiment-snapshot";
import React, { DetailedHTMLProps, HTMLAttributes } from "react";
import {
  ExperimentMetricDefinition,
  hasEnoughData,
  isStatSig,
} from "shared/experiments";
import {
  DifferenceType,
  SignificanceThresholds,
  StatsEngine,
} from "shared/types/stats";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import { SSRPolyfills } from "@/hooks/useSSRPolyfills";
import { RowResults } from "@/services/experiments";
import AlignedGraph from "./AlignedGraph";
import { StatusLabels } from "./ExperimentResultTooltipContent/ExperimentResultTooltipContent";
import { useResultPopover } from "./useResultPopover";

interface Props
  extends DetailedHTMLProps<HTMLAttributes<SVGPathElement>, SVGPathElement> {
  metric: ExperimentMetricDefinition;
  significanceThresholds: SignificanceThresholds;
  baseline: SnapshotMetric;
  stats: SnapshotMetric;
  domain: [number, number];
  barType?: "pill" | "violin";
  barFillType?: "gradient" | "significant" | "color";
  barFillColor?: string;
  significant?: boolean;
  disabled?: boolean;
  graphWidth?: number;
  height?: number;
  fillRowHeight?: boolean;
  className?: string;
  isHovered?: boolean;
  percent?: boolean;
  onMouseMove?: (e: React.MouseEvent<SVGPathElement>) => void;
  onMouseLeave?: (e: React.MouseEvent<SVGPathElement>) => void;
  onClick?: (e: React.MouseEvent<SVGPathElement, MouseEvent>) => void;
  rowStatus?: string;
  ssrPolyfills?: SSRPolyfills;
  differenceType?: DifferenceType;
  resultsStatus?: RowResults["resultsStatus"];
  statsEngine?: StatsEngine;
  suspiciousChange?: boolean;
  suspiciousThreshold: number;
  notEnoughData?: boolean;
  minSampleSize?: number;
  minPercentChange?: number;
  currentMetricTotal?: number;
  pValueAdjustmentEnabled?: boolean;
  statusLabels?: StatusLabels;
  oneSided?: boolean;
}

export default function PercentGraph({
  metric,
  significanceThresholds,
  baseline,
  stats,
  domain,
  barType: _barType,
  barFillType = "gradient",
  barFillColor,
  significant,
  disabled,
  graphWidth,
  height,
  fillRowHeight,
  className,
  isHovered = false,
  percent = true,
  onMouseMove,
  onMouseLeave,
  onClick,
  rowStatus,
  ssrPolyfills,
  differenceType = "relative",
  resultsStatus = "",
  statsEngine = "frequentist",
  suspiciousChange = false,
  suspiciousThreshold,
  notEnoughData,
  minSampleSize = 0,
  minPercentChange = 0,
  currentMetricTotal = 0,
  pValueAdjustmentEnabled,
  statusLabels,
  oneSided = false,
}: Props) {
  const id = React.useId();
  const { metricDefaults: _metricDefaults } = useOrganizationMetricDefaults();

  const metricDefaults =
    ssrPolyfills?.useOrganizationMetricDefaults()?.metricDefaults ||
    _metricDefaults;
  const { bayesianConfidenceLevels, pValueThreshold } = significanceThresholds;
  const { ciUpper, ciLower } = bayesianConfidenceLevels;

  // The caller has already decided this, and may have sized the row by its
  // denominator; only recompute when nothing was passed.
  const enoughData =
    notEnoughData !== undefined
      ? !notEnoughData
      : hasEnoughData(baseline, stats, metric, metricDefaults);

  const barType = _barType ? _barType : stats.uplift?.dist ? "violin" : "pill";

  const showGraph = !disabled && metric && enoughData;

  if (significant === undefined) {
    if (barType === "pill") {
      // frequentist
      significant = showGraph
        ? isStatSig(stats.pValueAdjusted ?? stats.pValue ?? 1, pValueThreshold)
        : false;
    } else {
      significant = showGraph
        ? (stats.chanceToWin ?? 0) > ciUpper ||
          (stats.chanceToWin ?? 0) < ciLower
        : false;
    }
  }

  const showPopover = showGraph && stats?.ci;

  const { Trigger } = useResultPopover({
    enabled: !!showPopover,
    positioning: "element",
    pointsAtMean: true,
    data: {
      stats,
      metric,
      pValueThreshold,
      significant: significant ?? false,
      resultsStatus,
      differenceType,
      statsEngine,
      ssrPolyfills,
      suspiciousChange,
      suspiciousThreshold,
      notEnoughData: !enoughData,
      minSampleSize,
      minPercentChange,
      currentMetricTotal,
      pValueAdjustmentEnabled,
      statusLabels,
    },
  });

  return (
    <Trigger style={{ display: "flex" }}>
      <AlignedGraph
        ci={showGraph ? (stats?.ciAdjusted ?? stats.ci) : [0, 0]}
        id={id}
        domain={domain}
        uplift={showGraph ? stats.uplift : undefined}
        expected={showGraph ? stats.expected : undefined}
        barType={barType}
        barFillType={barFillType}
        barFillColor={barFillColor}
        axisOnly={!showGraph}
        showAxis={false}
        significant={significant}
        graphWidth={graphWidth}
        height={height}
        fillRowHeight={fillRowHeight}
        inverse={!!metric?.inverse}
        className={className}
        isHovered={isHovered}
        percent={percent}
        oneSided={oneSided}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
        onClick={onClick}
        rowStatus={rowStatus}
      />
    </Trigger>
  );
}
