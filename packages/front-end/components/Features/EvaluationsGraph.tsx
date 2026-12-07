import { useState } from "react";
import EChartsReact from "echarts-for-react";
import escape from "lodash/escape";
import stringify from "json-stringify-pretty-compact";
import { PiCheck } from "react-icons/pi";
import { FeatureValueType } from "shared/types/feature";
import { Box, Flex } from "@radix-ui/themes";
import {
  FeatureUsageRange,
  FeatureUsageResultRow,
  FEATURE_USAGE_OTHER_VALUE,
} from "shared/validators";
import { ago, datetime } from "shared/dates";
import { enumerateProductAnalyticsDateBuckets } from "shared/enterprise";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import {
  cssColorToHex,
  getChartThemeColors,
} from "@/components/DataViz/chart-theme";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import LinkButton from "@/ui/LinkButton";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import LoadingSpinner from "@/components/LoadingSpinner";
import Tooltip from "@/ui/Tooltip";
import TruncatedText from "@/ui/TruncatedText";
import ManagedWarehouseNoEventsCallout from "@/components/ManagedWarehouse/ManagedWarehouseNoEventsCallout";
import { FEATURE_USAGE_ANCHOR_ID } from "@/components/Settings/EditDataSource/anchorIds";
import { formatDateByGranularity } from "@/enterprise/components/ProductAnalytics/util";
import {
  Breakdown,
  ChartType,
  DEFAULT_RULE_ID,
  FeatureUsageResponse,
  getBreakdownKey,
  getSourceLabel,
  useFeatureUsageGraph,
} from "./FeatureUsageGraphContext";
import styles from "./EvaluationsGraph.module.scss";

const RANGE_LABELS: Record<FeatureUsageRange, string> = {
  "1d": "Past 24 hours",
  "7d": "Past 7 days",
  "30d": "Past 30 days",
};

const compactNumber = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

// Values past this many are grouped as "Other values"
const MAX_SERIES = 8;
// An internal key, so a real value can't collide with the grouped series
const OTHER = FEATURE_USAGE_OTHER_VALUE;
const OTHER_LABEL = "Other values";

// No green or red, which would read as good and bad; violet is for true
const VALUE_COLORS = [
  "var(--blue-9)",
  "var(--cyan-9)",
  "var(--amber-9)",
  "var(--orange-9)",
  "var(--pink-9)",
  "var(--indigo-9)",
  "var(--teal-9)",
];

const BREAKDOWN_LABELS: Record<Breakdown, string> = {
  value: "Value",
  source: "Value source",
  rule: "Rule",
};

// The default value is gray in every breakdown, like false
function seriesColor(key: string, index: number) {
  if (key === "true") return cssColorToHex("var(--violet-9)");
  if (key === "false" || key === "defaultValue" || key === DEFAULT_RULE_ID) {
    return cssColorToHex("var(--gray-7)");
  }
  if (key === OTHER) return cssColorToHex("var(--gray-8)");
  return cssColorToHex(VALUE_COLORS[index % VALUE_COLORS.length]);
}

// The UTC hour or day a time falls in, like Product Analytics' bucket keys
function bucketKey(iso: string, bucket: "hour" | "day") {
  return iso.slice(0, bucket === "hour" ? 13 : 10);
}

/** Every hour or day in the range, so empty buckets show as 0. */
function getBuckets(
  result: NonNullable<FeatureUsageResponse["result"]>,
): string[] {
  return enumerateProductAnalyticsDateBuckets({
    resolvedGranularity: result.bucket,
    rangeStart: new Date(result.start),
    rangeEnd: new Date(result.end ?? result.dateUpdated),
  });
}

// Only rows in the drawn buckets, so the headline matches the bars
function getTotal(result: NonNullable<FeatureUsageResponse["result"]>) {
  const keys = new Set(
    getBuckets(result).map((b) => bucketKey(b, result.bucket)),
  );
  return result.rows
    .filter((r) => keys.has(bucketKey(r.t, result.bucket)))
    .reduce((sum, r) => sum + r.evaluations, 0);
}

/** Strings in quotes and JSON tidied, as the old usage graph showed values. */
function formatValue(value: string, valueType: FeatureValueType) {
  if (valueType === "string") return `"${value}"`;
  if (valueType === "json") {
    try {
      return stringify(JSON.parse(value));
    } catch (e) {
      // Not valid JSON, so shown as sent
    }
  }
  return value || '""';
}

const percent = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : "0%";

/**
 * One series per value, value source or rule, most evaluations first. Values
 * past the most common are grouped as Other; rules no longer on the flag are
 * left out, like the old usage graph.
 */
function getSeries(
  rows: FeatureUsageResultRow[],
  bucket: "hour" | "day",
  breakdown: Breakdown,
  ruleLabels: Map<string, string>,
  valueType: FeatureValueType,
) {
  const keyed = rows.flatMap((r) => {
    const key = getBreakdownKey(r, breakdown);
    if (breakdown === "rule" && !ruleLabels.has(key)) return [];
    return [{ key, t: bucketKey(r.t, bucket), evaluations: r.evaluations }];
  });
  const totals = new Map<string, number>();
  keyed.forEach((r) =>
    totals.set(r.key, (totals.get(r.key) ?? 0) + r.evaluations),
  );
  const ranked = [...totals.entries()]
    .filter(([k]) => k !== OTHER)
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);
  const shown =
    ranked.length > MAX_SERIES ? ranked.slice(0, MAX_SERIES - 1) : ranked;
  const counts = new Map<string, Map<string, number>>();
  keyed.forEach((r) => {
    const key = shown.includes(r.key) ? r.key : OTHER;
    const byTime = counts.get(key) ?? new Map<string, number>();
    byTime.set(r.t, (byTime.get(r.t) ?? 0) + r.evaluations);
    counts.set(key, byTime);
  });
  const label = (key: string) =>
    key === OTHER
      ? breakdown === "value"
        ? OTHER_LABEL
        : "Other"
      : breakdown === "source"
        ? getSourceLabel(key)
        : breakdown === "rule"
          ? (ruleLabels.get(key) ?? key)
          : formatValue(key, valueType);
  return [...shown, ...(counts.has(OTHER) ? [OTHER] : [])].map((key, i) => {
    const byTime = counts.get(key) ?? new Map<string, number>();
    return {
      value: key,
      label: label(key),
      color: seriesColor(key, i),
      total: [...byTime.values()].reduce((sum, n) => sum + n, 0),
      counts: byTime,
    };
  });
}

type Series = ReturnType<typeof getSeries>;

/** Rounds up to 1, 2, 2.5 or 5 times a power of 10, for the y-axis top. */
function niceCeil(n: number): number {
  const power = 10 ** Math.floor(Math.log10(n));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * power >= n) ?? 10;
  return step * power;
}

function EvaluationsChart({
  result,
  series,
  chartType,
}: {
  result: NonNullable<FeatureUsageResponse["result"]>;
  series: Series;
  chartType: ChartType;
}) {
  const { theme } = useAppearanceUITheme();
  const { textColor, tooltipBackgroundColor } = getChartThemeColors(theme);
  const axisLabelColor = cssColorToHex("var(--gray-11)");
  const buckets = getBuckets(result);
  const keys = buckets.map((b) => bucketKey(b, result.bucket));
  const maxTotal = niceCeil(
    Math.max(
      1,
      ...keys.map((k) =>
        series.reduce((sum, s) => sum + (s.counts.get(k) ?? 0), 0),
      ),
    ),
  );
  // Only the first, middle and last dates are labeled
  const labeled = new Set([
    0,
    Math.floor(buckets.length / 2),
    buckets.length - 1,
  ]);
  // In UTC, like Product Analytics
  const formatBucket = (iso: string) =>
    formatDateByGranularity(new Date(iso), result.bucket, "utc", {
      compact: true,
      showYear: false,
    });
  // Top of the stack first, as the bars read; each row's share of its bucket
  const formatTooltip = (params: unknown) => {
    const points = Array.isArray(params) ? params : [params];
    const index = (points[0] as { dataIndex?: number } | undefined)?.dataIndex;
    if (index === undefined) return "";
    const key = keys[index];
    const bucketTotal = series.reduce(
      (sum, s) => sum + (s.counts.get(key) ?? 0),
      0,
    );
    const rows = [...series]
      .reverse()
      .map((s) => {
        const n = s.counts.get(key) ?? 0;
        return `<div style="display:flex;align-items:center;gap:8px">
          <span style="width:10px;height:10px;border-radius:2px;background:${s.color}"></span>
          <span style="flex:1;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escape(s.label)}</span>
          <strong style="margin-left:12px">${compactNumber.format(n)}</strong>
          <span style="width:36px;text-align:right;opacity:0.7">${percent(n, bucketTotal)}</span>
        </div>`;
      })
      .join("");
    return `<div style="margin-bottom:6px">${escape(
      formatDateByGranularity(new Date(buckets[index]), result.bucket, "utc", {
        compact: false,
        showYear: false,
      }),
    )} (UTC)</div>${rows}`;
  };

  return (
    <EChartsReact
      key={`${theme}-${chartType}`}
      notMerge
      option={{
        // Describes the chart to screen readers
        aria: { enabled: true },
        grid: { top: 6, right: 0, bottom: 20, left: 36 },
        tooltip: {
          appendTo: "body",
          trigger: "axis",
          backgroundColor: tooltipBackgroundColor,
          textStyle: { color: textColor },
          formatter: formatTooltip,
          axisPointer: { type: chartType === "bar" ? "shadow" : "line" },
        },
        xAxis: {
          type: "category",
          data: buckets,
          boundaryGap: chartType === "bar",
          axisTick: { show: false },
          axisLine: { lineStyle: { color: cssColorToHex("var(--gray-5)") } },
          axisLabel: {
            color: axisLabelColor,
            fontSize: 11,
            interval: (i: number) => labeled.has(i),
            formatter: formatBucket,
          },
        },
        // Just 0 and the busiest bucket
        yAxis: {
          type: "value",
          min: 0,
          max: maxTotal,
          interval: maxTotal,
          splitLine: { show: false },
          axisLabel: {
            color: axisLabelColor,
            fontSize: 11,
            formatter: (v: number) => compactNumber.format(v),
          },
        },
        series: series.map((s) => ({
          name: s.label,
          type: chartType === "bar" ? "bar" : "line",
          stack: "evaluations",
          ...(chartType === "area"
            ? {
                areaStyle: { opacity: 1 },
                symbol: "none",
                lineStyle: { width: 0 },
              }
            : { barCategoryGap: "10%" }),
          itemStyle: { color: s.color },
          data: keys.map((k) => s.counts.get(k) ?? 0),
        })),
      }}
      // echarts-for-react sets an inline 300px height, which a class can't override
      style={{ width: "100%", height: 100 }}
    />
  );
}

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
  // Series colors read CSS variables, so a theme change has to re-render them
  useAppearanceUITheme();
  if (!graph) return null;
  const {
    valueType,
    source,
    range,
    setRange,
    chartType,
    setChartType,
    breakdowns,
    breakdown,
    setBreakdown,
    ruleLabels,
    unavailable,
    data,
    error,
  } = graph;
  const {
    projectDataSources,
    candidates,
    datasource,
    setDatasourceId,
    environments,
    setEnvironments,
    canFilterEnvironments,
    datasourceEnvironments,
    environmentOptions,
  } = source;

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

  const result = data?.result ?? null;
  const series = result
    ? getSeries(result.rows, result.bucket, breakdown, ruleLabels, valueType)
    : [];
  const hiddenKeys =
    hidden.breakdown === breakdown ? hidden.keys : new Set<string>();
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
    ...(total !== null
      ? [
          `${compactNumber.format(total)} in ${
            environments.length ? environments.join(", ") : "all environments"
          }`,
        ]
      : []),
  ].join(" · ");
  const queryError = data?.error;

  // Labels include Data Source names, which can be long
  const menuItem = (label: string, on: boolean, pick: () => void) => (
    <DropdownMenuItem key={label} onClick={pick}>
      <Flex justify="between" align="center" gap="3" width="100%">
        <TruncatedText text={label} maxWidth={260} focusable={false} />
        {on && <PiCheck aria-hidden />}
      </Flex>
    </DropdownMenuItem>
  );

  return (
    <Frame>
      <Flex justify="between" align="center" gap="3" wrap="wrap" mb="2">
        <Flex align="baseline" gap="4">
          <Heading as="h2" size="md" mb="0">
            Evaluations
          </Heading>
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
        </Flex>
        <Flex align="center" gap="4" wrap="wrap">
          {/* Top of the stack first, as the bars read */}
          {[...series].reverse().map((s) => {
            const off = hiddenKeys.has(s.value);
            return (
              <button
                key={s.value}
                type="button"
                className={styles.legendItem}
                aria-pressed={!off}
                aria-label={`${off ? "Show" : "Hide"} ${s.label}`}
                onClick={() => toggleSeries(s.value)}
                style={{ opacity: off ? 0.4 : 1 }}
              >
                <Flex align="center" gap="2">
                  <Box
                    width="10px"
                    height="10px"
                    flexShrink="0"
                    className={styles.swatch}
                    style={{ background: off ? "var(--gray-6)" : s.color }}
                  />
                  <TruncatedText
                    text={s.label}
                    maxWidth={180}
                    focusable={false}
                  />
                  <Text size="sm" color="text-low">
                    {percent(s.total, seriesTotal)}
                  </Text>
                </Flex>
              </button>
            );
          })}
          <DropdownMenu
            trigger={<MoreMenuTrigger size="sm" label="Chart options" />}
            menuPlacement="end"
            menuWidth={240}
          >
            <DropdownMenuLabel>Time range</DropdownMenuLabel>
            {(Object.keys(RANGE_LABELS) as FeatureUsageRange[]).map((r) =>
              menuItem(RANGE_LABELS[r], r === range, () => setRange(r)),
            )}
            {breakdowns.length > 1 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Break down by</DropdownMenuLabel>
                {breakdowns.map((b) =>
                  menuItem(BREAKDOWN_LABELS[b], b === breakdown, () =>
                    setBreakdown(b),
                  ),
                )}
              </>
            )}
            {candidates.length > 1 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Data Source</DropdownMenuLabel>
                {candidates.map((d) =>
                  menuItem(d.name, d.id === datasource.id, () =>
                    setDatasourceId(d.id),
                  ),
                )}
              </>
            )}
            {canFilterEnvironments && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Environments</DropdownMenuLabel>
                {menuItem(
                  datasourceEnvironments.length
                    ? `All (${datasourceEnvironments.join(", ")})`
                    : "All Environments",
                  !environments.length,
                  () => setEnvironments([]),
                )}
                {/* Several can be picked on Diagnostics; shown so a choice is checked */}
                {environments.length > 1 &&
                  menuItem(environments.join(", "), true, () => undefined)}
                {environmentOptions.map((e) =>
                  menuItem(
                    e,
                    environments.length === 1 && environments[0] === e,
                    () => setEnvironments([e]),
                  ),
                )}
              </>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Chart type</DropdownMenuLabel>
            {menuItem("Stacked bars", chartType === "bar", () =>
              setChartType("bar"),
            )}
            {menuItem("Stacked area", chartType === "area", () =>
              setChartType("area"),
            )}
          </DropdownMenu>
        </Flex>
      </Flex>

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
              {queryError}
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
              {environments.length > 0 && (
                <Link onClick={() => setEnvironments([])}>
                  Show all environments
                </Link>
              )}
            </Flex>
          ) : null}
        </>
      )}
    </Frame>
  );
}
