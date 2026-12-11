import { useState } from "react";
import { PiCheck } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import { ago, datetime } from "shared/dates";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import Frame from "@/ui/Frame";
import SectionFrame from "@/components/SectionFrame";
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
import { Breakdown, useFeatureUsageGraph } from "./FeatureUsageGraphContext";
import {
  compactNumber,
  getSeries,
  getTotal,
  percent,
  RANGE_LABELS,
} from "./featureUsageGraphUtil";
import EvaluationsChart from "./EvaluationsChart";
import styles from "./EvaluationsGraph.module.scss";

const BREAKDOWN_LABELS: Record<Breakdown, string> = {
  value: "Value",
  source: "Value source",
  rule: "Rule",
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
    ranges,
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
                    {compactNumber.format(s.total)} ·{" "}
                    {percent(s.total, seriesTotal)}
                  </Text>
                </Flex>
              </button>
            );
          })}
          <DropdownMenu
            trigger={<MoreMenuTrigger label="Chart options" />}
            menuPlacement="end"
            variant="soft"
            menuWidth={240}
          >
            <DropdownMenuLabel>Time range</DropdownMenuLabel>
            {ranges.map((r) =>
              menuItem(
                r === "1h" ? `${RANGE_LABELS[r]} (live)` : RANGE_LABELS[r],
                r === range,
                () => setRange(r),
              ),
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
    </SectionFrame>
  );
}
