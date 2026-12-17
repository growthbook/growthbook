import {
  AnimationEvent,
  ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import clsx from "clsx";
import {
  PiChartBar,
  PiChartLine,
  PiSquareSplitHorizontal,
  PiSquareSplitVertical,
  PiXSquare,
} from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import { ago, datetime } from "shared/dates";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import track from "@/services/track";
import { Select, SelectItem } from "@/ui/Select";
import SegmentedControl from "@/ui/SegmentedControl";
import Frame from "@/ui/Frame";
import SectionFrame from "@/components/SectionFrame";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import LinkButton from "@/ui/LinkButton";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import { CollapseTrigger } from "@/ui/Collapse";
import LoadingSpinner from "@/components/LoadingSpinner";
import { AreaChartIcon } from "@/components/Icons";
import Tooltip from "@/ui/Tooltip";
import { Popover } from "@/ui/Popover";
import { MoreMenuTrigger } from "@/ui/DropdownMenu";
import ManagedWarehouseNoEventsCallout from "@/components/ManagedWarehouse/ManagedWarehouseNoEventsCallout";
import { FEATURE_USAGE_ANCHOR_ID } from "@/components/Settings/EditDataSource/anchorIds";
import {
  Breakdown,
  ChartType,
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
import useHoverCard from "./useHoverCard";
import styles from "./EvaluationsGraph.module.scss";

type LegendPosition = "below" | "side" | "hidden";

// The card width at which the Environments cards below lose their third
// column: three 240px cards and their 12px gaps, plus the card's 24px padding
// and border
const NARROW_CARD_WIDTH = 3 * 240 + 2 * 12 + 2 * 24 + 2;

/** Whether the element is narrower than minWidth, kept up to date as it resizes. */
function useNarrowerThan(minWidth: number) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    if (!element) return;
    const update = () =>
      setNarrow(element.getBoundingClientRect().width < minWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, minWidth]);
  return [setElement, narrow] as const;
}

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

/**
 * A legend item with a card: on hover or keyboard focus with a mouse, on a tap
 * on a touch screen. Anchored rather than a trigger, so a mouse click on an
 * item that does something else (Other) only does that.
 */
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

function CollapsedChart({
  ariaLabel,
  onClick,
  chart,
  card,
}: {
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

// The tooltip's trigger fills the segment, not just its icon
function SegmentIcon({ tip, children }: { tip: string; children: ReactNode }) {
  return (
    <Tooltip content={tip}>
      <span className={styles.segmentIcon}>{children}</span>
    </Tooltip>
  );
}

/**
 * How often the Feature Flag is served, at the top of Overview, stacked by
 * value, value source or rule. Reads FeatureUsageGraphProvider.
 */
export default function EvaluationsGraph() {
  const settings = useOrgSettings();
  const graph = useFeatureUsageGraph();
  const [open, setOpen] = useLocalStorage("evaluations-graph-open", true);
  const [controlsOpen, setControlsOpen] = useLocalStorage(
    "evaluations-graph-controls-open",
    false,
  );
  // The controls stay mounted until their fade-out ends
  const [controlsClosing, setControlsClosing] = useState(false);
  const controlsClass = controlsClosing
    ? styles.controlsOut
    : styles.controlsIn;
  const onControlsAnimationEnd = (e: AnimationEvent) => {
    if (e.target !== e.currentTarget || !controlsClosing) return;
    setControlsClosing(false);
    setControlsOpen(false);
  };
  const [legendPosition, setLegendPosition] = useLocalStorage<LegendPosition>(
    "evaluations-graph-legend",
    "below",
  );
  const [measureCard, narrow] = useNarrowerThan(NARROW_CARD_WIDTH);
  // A narrow card has no room beside the chart, so a side legend goes below
  const sideLegend = legendPosition === "side" && !narrow;
  const showLegend = legendPosition !== "hidden";
  const shownLegendPosition = (position: LegendPosition) =>
    narrow && position === "side" ? "below" : position;
  const chartBody = useRef<HTMLDivElement>(null);
  // Shown on the control while the old layout fades out
  const [pendingLegend, setPendingLegend] = useState<LegendPosition | null>(
    null,
  );
  // Fades out, switches the layout while hidden, then fades back in
  const changeLegendPosition = (next: LegendPosition) => {
    if (next === (pendingLegend ?? legendPosition)) return;
    track("Feature Overview Evaluations Graph: Legend Position Changed", {
      from: pendingLegend ?? legendPosition,
      to: next,
    });
    const body = chartBody.current;
    if (
      !body ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      setLegendPosition(next);
      return;
    }
    setPendingLegend(next);
    const fadeOut = body.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 120,
      easing: "ease-in",
      fill: "forwards",
    });
    fadeOut.finished
      .then(() => {
        setLegendPosition(next);
        setPendingLegend(null);
        requestAnimationFrame(() => {
          body.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 200,
            easing: "ease-out",
          });
          fadeOut.cancel();
        });
      })
      // Rejects only when the fade is cancelled
      .catch(() => undefined);
  };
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
  if (!graph) return null;
  const {
    source,
    ranges,
    range,
    setRange,
    chartType,
    setChartType,
    showAllSeries,
    setShowAllSeries,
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
  const canCollapse =
    showAllSeries &&
    series.filter((s) => s.value !== OTHER).length > COLLAPSED_SERIES;
  const seriesTotal = series.reduce((sum, s) => sum + s.total, 0);
  const total = result ? getTotal(result) : null;
  const headline = [
    RANGE_LABELS[range],
    ...(range === "1h" ? ["Live"] : []),
    ...(total !== null
      ? [
          `${compactNumber.format(total)} in ${
            environments.length ? environments.join(", ") : "all environments"
          }`,
        ]
      : []),
  ].join(" · ");
  const queryError = data?.error;

  // A narrow card is most likely on a phone, so it gets larger touch targets
  const controlSize = narrow ? "md" : "sm";
  const selectClass = narrow ? styles.fullWidthSelect : undefined;
  const environmentPicker = (
    <FeatureUsageEnvironmentPicker
      source={source}
      size={controlSize}
      triggerClassName={selectClass}
      onChange={() =>
        track("Feature Overview Evaluations Graph: Environment Changed")
      }
    />
  );
  const rangeSelect = (
    <Tooltip content="Time range">
      <Select
        size={controlSize}
        triggerClassName={selectClass}
        aria-label="Time range"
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
    </Tooltip>
  );
  const breakdownSelect =
    breakdowns.length > 1 ? (
      <Tooltip content="Break down by">
        <Select
          size={controlSize}
          triggerClassName={selectClass}
          aria-label="Break down by"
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
      </Tooltip>
    ) : null;
  const controlsShown = controlsOpen && !controlsClosing;
  const controlsLabel = controlsShown ? "Hide chart options" : "Chart options";
  const controlsToggle = (
    <Tooltip content={controlsLabel}>
      <MoreMenuTrigger
        label={controlsLabel}
        // A menu trigger's open state, so it's shaded as an open ⋮ menu is
        data-state={controlsShown ? "open" : "closed"}
        aria-expanded={controlsShown}
        onClick={() => {
          track("Feature Overview Evaluations Graph: Options Toggled", {
            open: !controlsShown,
          });
          if (controlsOpen) setControlsClosing(true);
          else setControlsOpen(true);
        }}
      />
    </Tooltip>
  );
  const legendControl = (
    <SegmentedControl<LegendPosition>
      size={controlSize}
      aria-label="Legend position"
      value={shownLegendPosition(pendingLegend ?? legendPosition)}
      setValue={changeLegendPosition}
      options={[
        {
          value: "below",
          label: (
            <SegmentIcon tip="Legend below the chart">
              <PiSquareSplitVertical aria-hidden />
            </SegmentIcon>
          ),
          ariaLabel: "Legend below the chart",
        },
        ...(narrow
          ? []
          : [
              {
                value: "side" as const,
                label: (
                  <SegmentIcon tip="Legend beside the chart">
                    <PiSquareSplitHorizontal aria-hidden />
                  </SegmentIcon>
                ),
                ariaLabel: "Legend beside the chart",
              },
            ]),
        {
          value: "hidden",
          label: (
            <SegmentIcon tip="No legend">
              <PiXSquare aria-hidden />
            </SegmentIcon>
          ),
          ariaLabel: "No legend",
        },
      ]}
    />
  );
  const chartTypeControl = (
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
  );

  return (
    <div ref={measureCard}>
      <SectionFrame
        title={
          <CollapseTrigger
            open={open}
            onOpenChange={(next) => {
              // Collapsing unmounts the controls before their fade-out ends
              if (controlsClosing) {
                setControlsClosing(false);
                setControlsOpen(false);
              }
              if (next)
                track("Feature Overview Evaluations Graph: Expanded", {
                  source: "caret",
                });
              else track("Feature Overview Evaluations Graph: Collapsed");
              setOpen(next);
            }}
            caret="start"
          >
            Evaluations
          </CollapseTrigger>
        }
        collapsed={!open}
        titleAddon={
          // No room beside the title and actions on a narrow card
          !narrow && (
            <Tooltip
              content={
                result?.ranAt
                  ? `${datasource.name} · Updated ${ago(result.ranAt)} (${datetime(result.ranAt)})`
                  : datasource.name
              }
            >
              <span
                tabIndex={0}
                aria-label={`${headline}, from ${datasource.name}`}
              >
                <Text size="sm" color="text-mid">
                  {headline}
                </Text>
              </span>
            </Tooltip>
          )
        }
        actions={
          !open ? (
            result?.rows.length && !queryError ? (
              <CollapsedChart
                ariaLabel={`Show the Evaluations graph: ${headline}`}
                onClick={() => {
                  track("Feature Overview Evaluations Graph: Expanded", {
                    source: "small chart",
                  });
                  setOpen(true);
                }}
                chart={
                  <EvaluationsChart
                    result={result}
                    series={series}
                    chartType={chartType}
                    mini
                  />
                }
                card={
                  <EvaluationsSummary
                    title={`Evaluations · ${RANGE_LABELS[range].toLowerCase()}, ${
                      environments.length
                        ? environments.join(", ")
                        : "all environments"
                    }`}
                    series={series}
                    rules={seriesRules}
                  />
                }
              />
            ) : null
          ) : (
            <Flex align="center" gap="2" wrap="wrap" justify="end">
              {controlsOpen && !narrow && (
                <Flex
                  align="center"
                  gap="2"
                  wrap="wrap"
                  justify="end"
                  className={controlsClass}
                  onAnimationEnd={onControlsAnimationEnd}
                >
                  <Flex align="center" gap="2" wrap="wrap">
                    {environmentPicker}
                    {rangeSelect}
                  </Flex>
                  <Flex align="center" gap="2" wrap="wrap">
                    {breakdownSelect}
                    {chartTypeControl}
                    {legendControl}
                  </Flex>
                </Flex>
              )}
              {controlsToggle}
            </Flex>
          )
        }
      >
        {narrow && controlsOpen && (
          <Box
            className={`${styles.narrowControls} ${controlsClass}`}
            mb="3"
            onAnimationEnd={onControlsAnimationEnd}
          >
            {environmentPicker}
            {rangeSelect}
            {breakdownSelect}
            {chartTypeControl}
            {legendControl}
          </Box>
        )}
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
                ref={chartBody}
                minWidth="0"
                overflow="hidden"
                className={sideLegend ? styles.chartWithSideLegend : undefined}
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
                {showLegend && (
                  <Box
                    className={
                      sideLegend ? styles.legendColumn : styles.legendGrid
                    }
                    mt={sideLegend ? "0" : "3"}
                  >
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
                      // Beside the chart the numbers form a right-aligned
                      // column; below it they follow each name
                      const label = sideLegend ? (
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
                      ) : (
                        <Flex align="center" gap="2" minWidth="0">
                          {name}
                          <Text size="sm" color="text-low" whiteSpace="nowrap">
                            {compactNumber.format(s.total)} ·{" "}
                            {percent(s.total, seriesTotal)}
                          </Text>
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
                            className={clsx(styles.legendItem, styles.expands)}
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
                )}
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
      </SectionFrame>
    </div>
  );
}
