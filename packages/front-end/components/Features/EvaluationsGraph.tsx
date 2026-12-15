import {
  cloneElement,
  Fragment,
  HTMLAttributes,
  ReactElement,
  ReactNode,
  useMemo,
  useState,
} from "react";
import { PiChartBar, PiChartLine } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import { ago, datetime } from "shared/dates";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import { Select, SelectItem } from "@/ui/Select";
import SegmentedControl from "@/ui/SegmentedControl";
import Frame from "@/ui/Frame";
import SectionFrame from "@/components/SectionFrame";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import LinkButton from "@/ui/LinkButton";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import LoadingSpinner from "@/components/LoadingSpinner";
import Tooltip from "@/ui/Tooltip";
import { Popover } from "@/ui/Popover";
import TruncatedText from "@/ui/TruncatedText";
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
} from "./featureUsageGraphUtil";
import EvaluationsChart from "./EvaluationsChart";
import FeatureUsageEnvironmentPicker from "./FeatureUsageEnvironmentPicker";
import SeriesHoverCard from "./SeriesHoverCard";
import useHoverCard from "./useHoverCard";
import styles from "./EvaluationsGraph.module.scss";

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
 * A legend item's card, on hover or keyboard focus. Anchored rather than a
 * trigger, so a click still only hides or shows the series.
 */
function LegendHoverCard({
  trigger,
  content,
}: {
  trigger: ReactElement<HTMLAttributes<HTMLElement>>;
  content: ReactNode;
}) {
  const { open, setOpen, triggerProps, cardProps } = useHoverCard(200);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      // The card is read-only, so focus stays on the legend item
      onOpenAutoFocus={(e) => e.preventDefault()}
      onCloseAutoFocus={(e) => e.preventDefault()}
      anchorOnly
      side="bottom"
      trigger={cloneElement(trigger, triggerProps)}
      content={<div {...cardProps}>{content}</div>}
    />
  );
}

/**
 * How often the Feature Flag is served, at the top of Overview, stacked by
 * value, value source or rule. Reads FeatureUsageGraphProvider.
 */
export default function EvaluationsGraph() {
  const settings = useOrgSettings();
  const graph = useFeatureUsageGraph();
  // Series hidden from the legend, cleared when the breakdown changes
  const [hidden, setHidden] = useState<{
    breakdown: Breakdown | null;
    keys: Set<string>;
  }>({ breakdown: null, keys: new Set() });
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
  const keptKeys =
    hidden.breakdown === breakdown ? hidden.keys : new Set<string>();
  // A filter change can leave only hidden values, so show them all then
  const hiddenKeys = series.every((s) => keptKeys.has(s.value))
    ? new Set<string>()
    : keptKeys;
  const visibleSeries = series.filter((s) => !hiddenKeys.has(s.value));
  const seriesTotal = series.reduce((sum, s) => sum + s.total, 0);
  // Hides or shows a series, but never hides all of them
  const toggleSeries = (key: string) => {
    const keys = new Set(hiddenKeys);
    if (keys.has(key)) keys.delete(key);
    else if (visibleSeries.length > 1) keys.add(key);
    else return;
    setHidden({ breakdown, keys });
  };
  const total = result ? getTotal(result) : null;
  const headline = [
    // The buckets and labels are in UTC, like Product Analytics
    `${RANGE_LABELS[range]} (UTC)`,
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

  return (
    <SectionFrame
      title="Evaluations"
      titleAddon={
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
      }
      actions={
        <Flex align="center" gap="2" wrap="wrap" justify="end">
          <Flex align="center" gap="2" wrap="wrap">
            <FeatureUsageEnvironmentPicker source={source} />
            <Select
              size="sm"
              aria-label="Time range"
              value={range}
              setValue={(r) => {
                const picked = ranges.find((x) => x === r);
                if (picked) setRange(picked);
              }}
            >
              {ranges.map((r) => (
                <SelectItem key={r} value={r}>
                  {r === "1h" ? `${RANGE_LABELS[r]} (live)` : RANGE_LABELS[r]}
                </SelectItem>
              ))}
            </Select>
          </Flex>
          <Flex align="center" gap="2" wrap="wrap">
            {breakdowns.length > 1 && (
              <Select
                size="sm"
                aria-label="Break down by"
                value={breakdown}
                setValue={(b) => {
                  const picked = breakdowns.find((x) => x === b);
                  if (picked) setBreakdown(picked);
                }}
              >
                {breakdowns.map((b) => (
                  <SelectItem key={b} value={b}>
                    {BREAKDOWN_LABELS[b]}
                  </SelectItem>
                ))}
              </Select>
            )}
            <SegmentedControl<ChartType>
              size="sm"
              aria-label="Chart type"
              value={chartType}
              setValue={setChartType}
              options={[
                {
                  value: "bar",
                  label: <PiChartBar aria-hidden />,
                  ariaLabel: "Stacked bars",
                },
                {
                  value: "area",
                  label: <PiChartLine aria-hidden />,
                  ariaLabel: "Stacked area",
                },
              ]}
            />
          </Flex>
        </Flex>
      }
    >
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
            <Box minWidth="0" overflow="hidden">
              <EvaluationsChart
                result={data.result}
                series={visibleSeries}
                chartType={chartType}
              />
              {/* Most evaluated first, with Other last */}
              <Box className={styles.legendGrid} mt="3">
                {series.map((s) => {
                  const off = hiddenKeys.has(s.value);
                  // Other expands to every series instead of hiding
                  const expands = s.value === OTHER && groupedCount > 0;
                  const legendItem = (
                    <button
                      type="button"
                      className={styles.legendItem}
                      aria-pressed={expands ? undefined : !off}
                      aria-label={
                        expands
                          ? `Show ${s.label}`
                          : `${off ? "Show" : "Hide"} ${s.label}`
                      }
                      onClick={() =>
                        expands ? setShowAllSeries(true) : toggleSeries(s.value)
                      }
                      style={{ opacity: off ? 0.4 : 1 }}
                    >
                      <Flex align="center" gap="2">
                        <Box
                          width="10px"
                          height="10px"
                          flexShrink="0"
                          className={styles.swatch}
                          style={{
                            background: off ? "var(--gray-6)" : s.color,
                          }}
                        />
                        <TruncatedText
                          text={s.label}
                          maxWidth={180}
                          focusable={false}
                        />
                        <Text size="sm" color="text-low">
                          {compactNumber.format(s.total)} ·{" "}
                          {percent(s.total, seriesTotal)}
                        </Text>
                      </Flex>
                    </button>
                  );
                  if (!s.json && !s.detail && !s.grouped && !s.values) {
                    return <Fragment key={s.value}>{legendItem}</Fragment>;
                  }
                  return (
                    <LegendHoverCard
                      key={s.value}
                      trigger={legendItem}
                      content={
                        <SeriesHoverCard series={s} total={seriesTotal} />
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
  );
}
