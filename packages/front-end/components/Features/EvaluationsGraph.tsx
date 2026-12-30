import { ReactNode, Ref, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { PiArrowsInSimple, PiChartBar, PiChartLine } from "react-icons/pi";
import { Box, Flex, Separator } from "@radix-ui/themes";
import { ago, datetime } from "shared/dates";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import useNarrowerThan from "@/hooks/useNarrowerThan";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import track from "@/services/track";
import { viewTransitionProps } from "@/services/viewTransition";
import { Select, SelectItem } from "@/ui/Select";
import SegmentedControl from "@/ui/SegmentedControl";
import Frame from "@/ui/Frame";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import LinkButton from "@/ui/LinkButton";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import LoadingSpinner from "@/components/LoadingSpinner";
import { AreaChartIcon } from "@/components/Icons";
import Tooltip from "@/ui/Tooltip";
import ScrollArea from "@/ui/ScrollArea";
import { Popover } from "@/ui/Popover";
import ManagedWarehouseNoEventsCallout from "@/components/ManagedWarehouse/ManagedWarehouseNoEventsCallout";
import { FEATURE_USAGE_ANCHOR_ID } from "@/components/Settings/EditDataSource/anchorIds";
import {
  Breakdown,
  ChartType,
  FeatureUsageGraphState,
  useFeatureUsageGraph,
} from "./FeatureUsageGraphContext";
import {
  COLLAPSED_SERIES,
  compactNumber,
  getSeries,
  getTotal,
  OTHER,
  percent,
  RANGE_LABELS,
  swatchBackground,
} from "./featureUsageGraphUtil";
import EvaluationsChart from "./EvaluationsChart";
import EvaluationsSummary from "./EvaluationsSummary";
import FeatureUsageEnvironmentPicker from "./FeatureUsageEnvironmentPicker";
import SeriesHoverCard from "./SeriesHoverCard";
import RuleName from "./RuleName";
import { ViewOptionsTrigger } from "./RuleViewOptions";
import OverviewSection from "./OverviewSection";
import useHoverCard from "./useHoverCard";
import styles from "./EvaluationsGraph.module.scss";

// The full graph and the small chart share it, so one morphs into the other
const GRAPH_TRANSITION = viewTransitionProps("evaluations-graph");

// Below this width the legend goes under the chart, and the summary under the
// title
const NARROW_WIDTH = 760;

const BREAKDOWN_LABELS: Record<Breakdown, string> = {
  value: "By value",
  source: "By value source",
  rule: "By rule",
};

// A gray stand-in for the chart, behind the setup prompt
function GhostChart() {
  const heights = [40, 55, 35, 70, 60, 80, 50, 65, 75, 45, 85, 60, 70, 55];
  return (
    <Flex align="end" gap="2" height="160px" aria-hidden>
      {heights.map((h, i) => (
        <Box
          key={i}
          flexGrow="1"
          className={styles.ghostBar}
          style={{ height: `${h}%` }}
        />
      ))}
    </Flex>
  );
}

function SetupPrompt({ setupHref }: { setupHref: string }) {
  const [hidden, setHidden] = useLocalStorage(
    "callout:feature-usage-setup",
    false,
  );
  if (hidden) return null;

  return (
    <Frame>
      <Box position="relative">
        <GhostChart />
        <Flex
          position="absolute"
          inset="0"
          direction="column"
          align="center"
          justify="center"
          gap="3"
          p="4"
        >
          <Box p="4" className={styles.setupCard}>
            <Text as="p" mb="3">
              See how often this Feature Flag is served, by value. It needs a
              feature usage query on your Data Source.
            </Text>
            <Flex gap="2" justify="center">
              <LinkButton href={setupHref}>
                Set up a feature usage query
              </LinkButton>
              <Button variant="ghost" onClick={() => setHidden(true)}>
                Hide
              </Button>
            </Flex>
          </Box>
        </Flex>
      </Box>
    </Frame>
  );
}

// Anchored rather than a trigger, so clicking Other only expands it
function LegendCardItem({
  label,
  ariaLabel,
  onClick,
  card,
}: {
  label: ReactNode;
  ariaLabel: string;
  onClick?: () => void;
  card: ReactNode;
}) {
  const { open, setOpen, triggerProps, cardProps } = useHoverCard(200);
  const touch = useRef(false);
  // A press on the item counts as outside the card, but the click decides
  const pressedItem = useRef(false);
  const openAtTap = useRef(false);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        // Consumed here, so a press that never becomes a click can't stick
        if (!next && pressedItem.current) {
          pressedItem.current = false;
          return;
        }
        setOpen(next);
      }}
      // The card is read-only, so focus stays on the legend item
      onOpenAutoFocus={(e) => e.preventDefault()}
      onCloseAutoFocus={(e) => e.preventDefault()}
      anchorOnly
      side="bottom"
      trigger={
        <button
          type="button"
          className={clsx(styles.legendItem, onClick && styles.expands)}
          aria-label={ariaLabel}
          {...triggerProps}
          onPointerEnter={(e) => {
            touch.current = e.pointerType === "touch";
          }}
          onPointerDown={(e) => {
            touch.current = e.pointerType === "touch";
            pressedItem.current = true;
            openAtTap.current = open;
          }}
          onPointerCancel={() => {
            pressedItem.current = false;
          }}
          // Touch screens send a mouse enter with each tap
          onMouseEnter={() => {
            if (!touch.current) triggerProps.onMouseEnter();
          }}
          onClick={() => {
            pressedItem.current = false;
            if (onClick) onClick();
            else if (touch.current) setOpen(!openAtTap.current);
          }}
        >
          {label}
        </button>
      }
      content={<div {...cardProps}>{card}</div>}
    />
  );
}

function useGraphSeries(graph: FeatureUsageGraphState | null) {
  // Series colors read CSS variables, so a theme change has to rebuild them
  const { theme } = useAppearanceUITheme();
  const graphResult = graph?.data?.result ?? null;
  const allSeries = useMemo(() => {
    if (!graph) return [];
    if (graph.breakdown === "value") return graph.valueSeries ?? [];
    if (!graphResult) return [];
    return getSeries(
      graphResult.rows,
      graphResult.bucket,
      graph.breakdown,
      graph.ruleLabels,
      graph.valueType,
      {
        defaultValue: graph.defaultValue,
        maxSeries: graph.showAllSeries ? Infinity : COLLAPSED_SERIES,
      },
    );
    // theme: colors are resolved when the series are built
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    graph?.breakdown,
    graph?.valueSeries,
    graphResult,
    graph?.ruleLabels,
    graph?.valueType,
    graph?.defaultValue,
    graph?.showAllSeries,
    theme,
  ]);
  // Other's named series, which clicking it splits out
  const groupedCount =
    allSeries
      .find((s) => s.value === OTHER)
      ?.grouped?.filter((g) => g.key !== OTHER).length ?? 0;
  // Other is named for what clicking it shows, in the legend and tooltips
  const series = allSeries.map((s) =>
    s.value === OTHER && groupedCount > 0
      ? { ...s, label: `${groupedCount} more` }
      : s,
  );
  return { series, groupedCount };
}

function environmentsLabel(environments: string[], none: string) {
  return environments.length ? environments.join(", ") : none;
}

function getHeadline(graph: FeatureUsageGraphState) {
  const result = graph.data?.result;
  return [
    RANGE_LABELS[graph.range],
    ...(graph.range === "1h" ? ["Live"] : []),
    ...(result
      ? [
          `${compactNumber.format(getTotal(result))} in ${environmentsLabel(
            graph.source.environments,
            "all environments",
          )}`,
        ]
      : []),
    // Names what the series are, which the options menu hides
    BREAKDOWN_LABELS[graph.breakdown].toLowerCase(),
  ].join(" · ");
}

// Minimizing a prompt, message or error would hide it
function hasSmallChart(graph: FeatureUsageGraphState) {
  return (
    !!graph.source.datasource &&
    !graph.unavailable &&
    !graph.data?.error &&
    !!graph.data?.result?.rows.length
  );
}

function isLoading(graph: FeatureUsageGraphState) {
  return (
    !!graph.source.datasource &&
    !graph.unavailable &&
    !graph.data &&
    !graph.error
  );
}

export function EvaluationsSmallChart() {
  const graph = useFeatureUsageGraph();
  const { series } = useGraphSeries(graph);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const shown = !!graph && !graph.open && hasSmallChart(graph);
  const takeSwitchFocus = graph?.takeSwitchFocus;
  useEffect(() => {
    if (shown && takeSwitchFocus?.()) buttonRef.current?.focus();
  }, [shown, takeSwitchFocus]);
  if (!shown) return null;
  const result = graph.data?.result;
  if (!result) return null;
  const headline = getHeadline(graph);
  return (
    <Flex {...GRAPH_TRANSITION}>
      <CollapsedChart
        buttonRef={buttonRef}
        ariaLabel={`Show the Evaluations graph: ${headline}`}
        onClick={() => {
          track("Feature Overview Evaluations Graph: Expanded");
          graph.switchOpen(true);
        }}
        chart={
          <EvaluationsChart
            result={result}
            series={series}
            chartType={graph.chartType}
            mini
          />
        }
        card={
          <EvaluationsSummary
            title={`Evaluations · ${RANGE_LABELS[graph.range].toLowerCase()}, ${environmentsLabel(
              graph.source.environments,
              "all environments",
            )}`}
            series={series}
            rules={graph.breakdown === "rule" ? graph.ruleNumbers : undefined}
          />
        }
      />
    </Flex>
  );
}

function CollapsedChart({
  buttonRef,
  ariaLabel,
  onClick,
  chart,
  card,
}: {
  buttonRef?: Ref<HTMLButtonElement>;
  ariaLabel: string;
  onClick: () => void;
  chart: ReactNode;
  card: ReactNode;
}) {
  const { open, setOpen, triggerProps, cardProps } = useHoverCard(200);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      onOpenAutoFocus={(e) => e.preventDefault()}
      onCloseAutoFocus={(e) => e.preventDefault()}
      anchorOnly
      side="bottom"
      align="end"
      contentStyle={{ minWidth: 220, maxWidth: 320, padding: "12px 14px" }}
      maxHeight={480}
      showArrow={false}
      trigger={
        <button
          ref={buttonRef}
          type="button"
          className={styles.ruleChart}
          aria-label={ariaLabel}
          {...triggerProps}
          onClick={() => {
            setOpen(false);
            onClick();
          }}
        >
          <Box className={styles.ruleChartGraph} aria-hidden>
            {chart}
          </Box>
        </button>
      }
      content={
        <Flex direction="column" gap="2" {...cardProps}>
          {card}
        </Flex>
      }
    />
  );
}

function SegmentIcon({ tip, children }: { tip: string; children: ReactNode }) {
  return (
    <Tooltip content={tip}>
      <span className={styles.segmentIcon}>{children}</span>
    </Tooltip>
  );
}

export default function EvaluationsGraph() {
  const settings = useOrgSettings();
  const graph = useFeatureUsageGraph();
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [measureSection, narrow] = useNarrowerThan(NARROW_WIDTH);
  const optionsRef = useRef<HTMLButtonElement>(null);
  const graphOpen = !!graph?.open;
  const takeSwitchFocus = graph?.takeSwitchFocus;
  useEffect(() => {
    if (graphOpen && takeSwitchFocus?.()) optionsRef.current?.focus();
  }, [graphOpen, takeSwitchFocus]);
  const { series, groupedCount } = useGraphSeries(graph);
  if (!graph) return null;
  // Minimized, it's drawn in the Environments header instead, once loaded
  if (!graph.open && (isLoading(graph) || hasSmallChart(graph))) return null;
  const {
    source,
    ranges,
    range,
    setRange,
    chartType,
    setChartType,
    showAllSeries,
    setShowAllSeries,
    switchOpen,
    breakdowns,
    breakdown,
    setBreakdown,
    unavailable,
    data,
    error,
  } = graph;
  // Rule numbers for series that are rules
  const seriesRules = breakdown === "rule" ? graph.ruleNumbers : undefined;
  const { projectDataSources, datasource, environments } = source;

  const result = data?.result ?? null;

  if (!datasource) {
    // Same choice as Diagnostics: the default Data Source when it's offered
    const setupDataSource =
      projectDataSources.find((d) => d.id === settings.defaultDataSource) ??
      projectDataSources[0];
    return (
      <SetupPrompt
        setupHref={
          setupDataSource
            ? `/datasources/${setupDataSource.id}#${FEATURE_USAGE_ANCHOR_ID}`
            : "/datasources"
        }
      />
    );
  }

  const canCollapse =
    showAllSeries &&
    series.filter((s) => s.value !== OTHER).length > COLLAPSED_SERIES;
  const seriesTotal = series.reduce((sum, s) => sum + s.total, 0);
  const headline = getHeadline(graph);
  const queryError = data?.error;

  // A narrow section is most likely on a phone, so it gets larger tap targets
  const controlSize = narrow ? "md" : "sm";
  const environmentPicker = (
    <FeatureUsageEnvironmentPicker
      source={source}
      size={controlSize}
      label="Environment"
      triggerClassName={styles.fullWidthSelect}
      onChange={() =>
        track("Feature Overview Evaluations Graph: Environment Changed")
      }
    />
  );
  const rangeSelect = (
    <Select
      size={controlSize}
      label="Time range"
      triggerClassName={styles.fullWidthSelect}
      value={range}
      setValue={(r) => {
        const picked = ranges.find((x) => x === r);
        if (!picked || picked === range) return;
        track("Feature Overview Evaluations Graph: Range Changed", {
          from: range,
          to: picked,
        });
        setRange(picked);
      }}
    >
      {ranges.map((r) => (
        <SelectItem key={r} value={r}>
          {r === "1h" ? `${RANGE_LABELS[r]} (live)` : RANGE_LABELS[r]}
        </SelectItem>
      ))}
    </Select>
  );
  const breakdownSelect =
    breakdowns.length > 1 ? (
      <Select
        size={controlSize}
        label="Break down"
        triggerClassName={styles.fullWidthSelect}
        value={breakdown}
        setValue={(b) => {
          const picked = breakdowns.find((x) => x === b);
          if (!picked || picked === breakdown) return;
          track("Feature Overview Evaluations Graph: Breakdown Changed", {
            from: breakdown,
            to: picked,
          });
          setBreakdown(picked);
        }}
      >
        {breakdowns.map((b) => (
          <SelectItem key={b} value={b}>
            {BREAKDOWN_LABELS[b]}
          </SelectItem>
        ))}
      </Select>
    ) : null;
  const chartTypeControl = (
    <Flex direction="column" gap="1">
      <Text as="div" weight="semibold">
        Chart type
      </Text>
      <Box className={styles.fullWidthSegments}>
        <SegmentedControl<ChartType>
          size={controlSize}
          aria-label="Chart type"
          value={chartType}
          setValue={(next) => {
            if (next === chartType) return;
            track("Feature Overview Evaluations Graph: Chart Type Changed", {
              from: chartType,
              to: next,
            });
            setChartType(next);
          }}
          options={[
            {
              value: "bar",
              label: (
                <SegmentIcon tip="Stacked bars">
                  <PiChartBar aria-hidden />
                </SegmentIcon>
              ),
              ariaLabel: "Stacked bars",
            },
            {
              value: "area",
              label: (
                <SegmentIcon tip="Stacked area">
                  <AreaChartIcon />
                </SegmentIcon>
              ),
              ariaLabel: "Stacked area",
            },
            {
              value: "line",
              label: (
                <SegmentIcon tip="Lines">
                  <PiChartLine aria-hidden />
                </SegmentIcon>
              ),
              ariaLabel: "Lines",
            },
          ]}
        />
      </Box>
    </Flex>
  );
  const optionsMenu = (
    <Popover
      open={optionsOpen}
      onOpenChange={(next) => {
        if (next) track("Feature Overview Evaluations Graph: Options Opened");
        setOptionsOpen(next);
      }}
      align="end"
      showArrow={false}
      sideOffset={4}
      aria-label="Chart options"
      contentClassName={styles.optionsMenu}
      trigger={
        <ViewOptionsTrigger ref={optionsRef} tooltip label="Chart options" />
      }
      content={
        <Flex direction="column" gap="4">
          {environmentPicker}
          {rangeSelect}
          {breakdownSelect}
          {chartTypeControl}
          {hasSmallChart(graph) && (
            <>
              <Separator size="4" />
              <Box>
                <Button
                  variant="ghost"
                  icon={<PiArrowsInSimple />}
                  onClick={() => {
                    setOptionsOpen(false);
                    track("Feature Overview Evaluations Graph: Minimized");
                    switchOpen(false);
                  }}
                >
                  Minimize
                </Button>
              </Box>
            </>
          )}
        </Flex>
      }
    />
  );

  // Names the range and environments, which the options may hide
  const headlineText = (
    <Tooltip
      content={
        result?.ranAt
          ? `${datasource.name} · Updated ${ago(result.ranAt)} (${datetime(result.ranAt)})`
          : datasource.name
      }
    >
      <span tabIndex={0} aria-label={`${headline}, from ${datasource.name}`}>
        <Text size="sm" color="text-mid">
          {headline}
        </Text>
      </span>
    </Tooltip>
  );

  return (
    <div ref={measureSection} {...GRAPH_TRANSITION}>
      <OverviewSection
        title="Evaluations"
        headingGap="2"
        // No room beside the title and actions on a narrow section
        titleAddon={!narrow && headlineText}
        actions={optionsMenu}
      >
        {narrow && <Box mb="2">{headlineText}</Box>}
        {unavailable ? (
          <ManagedWarehouseNoEventsCallout />
        ) : error && !data ? (
          <Callout status="error">{error.message}</Callout>
        ) : !data ? (
          <Flex height="100px" align="center" justify="center">
            <LoadingSpinner />
          </Flex>
        ) : (
          <>
            {queryError && (
              <Callout status="error" mb="2">
                {queryError}{" "}
                <Link
                  href={`/datasources/${datasource.id}#${FEATURE_USAGE_ANCHOR_ID}`}
                >
                  View feature usage query
                </Link>
              </Callout>
            )}
            {data.result?.rows.length ? (
              // Lets the chart shrink with the page instead of keeping its first width
              <Box
                minWidth="0"
                overflow="hidden"
                className={narrow ? undefined : styles.chartWithSideLegend}
              >
                <Box minWidth="0">
                  <EvaluationsChart
                    result={data.result}
                    series={series}
                    chartType={chartType}
                    rules={seriesRules}
                  />
                </Box>
                {/* Most evaluated first, with Other last */}
                <Box mt={narrow ? "3" : "0"} minWidth="0">
                  <ScrollArea edgeCue="fade" className={styles.legendScroll}>
                    <Box className={styles.legendColumn}>
                      {series.map((s) => {
                        // Other expands to every series
                        const expands = s.value === OTHER && groupedCount > 0;
                        const hasCard = !!(
                          s.json ||
                          s.detail ||
                          s.grouped ||
                          s.values
                        );
                        const name = (
                          <Flex align="center" gap="2" minWidth="0">
                            <Box
                              width="10px"
                              height="10px"
                              flexShrink="0"
                              className={styles.swatch}
                              style={{ background: swatchBackground(s) }}
                            />
                            <RuleName
                              label={s.label}
                              rule={seriesRules?.get(s.value)}
                              maxWidth={180}
                              focusable={false}
                            />
                          </Flex>
                        );
                        const label = (
                          <Flex align="center" justify="between" gap="3">
                            {name}
                            {/* A fixed-width share keeps the counts lined up */}
                            <Flex flexShrink="0">
                              <Text
                                size="sm"
                                color="text-low"
                                whiteSpace="nowrap"
                              >
                                {compactNumber.format(s.total)} ·
                              </Text>
                              <Box width="36px">
                                <Text
                                  size="sm"
                                  color="text-low"
                                  align="right"
                                  as="div"
                                >
                                  {percent(s.total, seriesTotal)}
                                </Text>
                              </Box>
                            </Flex>
                          </Flex>
                        );
                        if (!expands && !hasCard) {
                          return (
                            <Box key={s.value} className={styles.legendItem}>
                              {label}
                            </Box>
                          );
                        }
                        const ariaLabel = expands ? `Show ${s.label}` : s.label;
                        if (!hasCard) {
                          return (
                            <button
                              key={s.value}
                              type="button"
                              className={clsx(
                                styles.legendItem,
                                styles.expands,
                              )}
                              aria-label={ariaLabel}
                              onClick={() => setShowAllSeries(true)}
                            >
                              {label}
                            </button>
                          );
                        }
                        return (
                          <LegendCardItem
                            key={s.value}
                            label={label}
                            ariaLabel={ariaLabel}
                            onClick={
                              expands ? () => setShowAllSeries(true) : undefined
                            }
                            card={
                              <SeriesHoverCard
                                series={s}
                                total={seriesTotal}
                                rules={seriesRules}
                              />
                            }
                          />
                        );
                      })}
                      {canCollapse && (
                        <Box>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => setShowAllSeries(false)}
                          >
                            Show fewer
                          </Button>
                        </Box>
                      )}
                    </Box>
                  </ScrollArea>
                </Box>
              </Box>
            ) : data.result && !queryError ? (
              <Flex
                height="120px"
                direction="column"
                align="center"
                justify="center"
                gap="1"
              >
                <Text color="text-mid">
                  No evaluations in{" "}
                  {environments.length
                    ? environments.join(", ")
                    : "any environment"}{" "}
                  in the {RANGE_LABELS[range].toLowerCase()}.
                </Text>
              </Flex>
            ) : null}
          </>
        )}
      </OverviewSection>
    </div>
  );
}
