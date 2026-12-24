import { ReactNode, useMemo } from "react";
import { Box, Flex } from "@radix-ui/themes";
import EChartsReact from "echarts-for-react";
import { format as formatDate } from "date-fns";
import { PiArrowLeft } from "react-icons/pi";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import {
  cssColorToHex,
  getChartThemeColors,
} from "@/components/DataViz/chart-theme";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import TruncatedText from "@/ui/TruncatedText";
import { CounterfactualPoint, ExperimentImpactRow } from "./impactData";
import styles from "./Impact.module.scss";

// Matches the grid padding so the React lanes line up with the plot
const PLOT_LEFT = 64;
const PLOT_RIGHT = 16;
const MAX_LANES = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

// Buckets are UTC days and months, so label them in UTC
function utcDay(d: Date, year = false): string {
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(year ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

function periodLabel(p: CounterfactualPoint): string {
  const start = utcDay(p.date);
  if (!p.end || p.end.getTime() - p.date.getTime() <= DAY_MS) return start;
  return `${start} – ${utcDay(new Date(p.end.getTime() - 1))}`;
}

export type ImpactLane = {
  id: string;
  name: string;
  start: Date;
  end: Date | null;
  kind: "shipped" | "rolledBack" | "running";
  row: ExperimentImpactRow | null;
};

function withAlpha(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function Stat({
  value,
  label,
  color,
}: {
  value: ReactNode;
  label: string;
  color?: string;
}) {
  return (
    <Box>
      <Text as="div" size="xl" weight="semibold">
        <span style={{ color }}>{value}</span>
      </Text>
      <Text size="sm" color="text-low">
        {label}
      </Text>
    </Box>
  );
}

function LegendItem({ swatch, label }: { swatch: ReactNode; label: string }) {
  return (
    <Flex align="center" gap="1">
      {swatch}
      <Text size="sm" color="text-mid">
        {label}
      </Text>
    </Flex>
  );
}

function monthTicks(start: Date, end: Date): Date[] {
  const ticks: Date[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth() + 1, 1);
  while (cursor <= end) {
    ticks.push(new Date(cursor));
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return ticks;
}

export default function ImpactChart({
  title,
  points,
  lift,
  liftCI,
  meanTotal,
  estimable,
  lanes,
  window,
  debiased,
  formatValue,
  formatAnnual,
}: {
  title: string;
  points: CounterfactualPoint[];
  lift: number;
  liftCI: number;
  meanTotal: number;
  estimable: boolean;
  lanes: ImpactLane[];
  window: { startDate: Date; endDate: Date };
  debiased: boolean;
  formatValue: (v: number) => string;
  formatAnnual: (v: number) => string;
}) {
  const { theme } = useAppearanceUITheme();
  const { textColor, gridLineColor, tooltipBackgroundColor } =
    getChartThemeColors(theme);
  const colors = useMemo(
    () => ({
      violet: cssColorToHex("var(--violet-9)"),
      gray: cssColorToHex("var(--gray-9)"),
      red: cssColorToHex("var(--red-9)"),
      band: theme === "dark" ? "rgba(255,255,255,0.08)" : "rgba(0,0,51,0.06)",
    }),
    [theme],
  );

  const shownLanes = useMemo(
    () =>
      [...lanes]
        .sort(
          (a, b) =>
            Math.abs(b.row?.annualValue ?? 0) -
            Math.abs(a.row?.annualValue ?? 0),
        )
        .slice(0, MAX_LANES)
        .sort((a, b) => a.start.getTime() - b.start.getTime()),
    [lanes],
  );

  const option = useMemo(() => {
    const xs = points.map((p) => p.date.getTime());
    const shipDates = shownLanes.flatMap((l) =>
      l.kind === "shipped" && l.end ? [l.end.getTime()] : [],
    );
    const hidden = {
      type: "line" as const,
      symbol: "none",
      lineStyle: { opacity: 0 },
      silent: true,
    };
    return {
      animation: false,
      grid: { left: PLOT_LEFT, right: PLOT_RIGHT, top: 12, bottom: 8 },
      tooltip: {
        trigger: "axis",
        appendTo: "body",
        backgroundColor: tooltipBackgroundColor,
        textStyle: { color: textColor },
        formatter: (params: { dataIndex: number }[]) => {
          const p = points[params?.[0]?.dataIndex ?? 0];
          if (!p) return "";
          return [
            `<strong>${utcDay(p.date, true)}</strong>`,
            `Actual: ${formatValue(p.actual)}`,
            `Without experiments: ${formatValue(p.without)}`,
          ].join("<br/>");
        },
      },
      xAxis: {
        type: "time",
        min: window.startDate.getTime(),
        max: window.endDate.getTime(),
        axisLabel: { show: false },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: gridLineColor } },
      },
      yAxis: {
        type: "value",
        scale: true,
        axisLabel: {
          color: textColor,
          formatter: (v: number) => formatValue(v),
        },
        splitLine: { lineStyle: { color: gridLineColor } },
      },
      series: [
        {
          ...hidden,
          name: "lower",
          stack: "interval",
          data: points.map((p, i) => [xs[i], p.lower]),
        },
        {
          ...hidden,
          name: "interval",
          stack: "interval",
          areaStyle: { color: colors.band },
          data: points.map((p, i) => [xs[i], p.upper - p.lower]),
        },
        // Stacked from the lower line, since lower-is-better gains are negative
        {
          ...hidden,
          name: "base",
          stack: "gain",
          data: points.map((p, i) => [xs[i], Math.min(p.actual, p.without)]),
        },
        {
          ...hidden,
          name: "gain",
          stack: "gain",
          areaStyle: { color: withAlpha(colors.violet, 0.16) },
          data: points.map((p, i) => [xs[i], Math.abs(p.actual - p.without)]),
        },
        {
          name: "Without experiments",
          type: "line",
          symbol: "none",
          lineStyle: { color: colors.gray, width: 1.5, type: "dashed" },
          data: points.map((p, i) => [xs[i], p.without]),
        },
        {
          name: "Actual",
          type: "line",
          symbol: "none",
          lineStyle: { color: textColor, width: 2 },
          data: points.map((p, i) => [xs[i], p.actual]),
          markLine: {
            silent: true,
            symbol: "none",
            label: { show: false },
            lineStyle: { color: colors.violet, type: "dashed", opacity: 0.35 },
            data: shipDates.map((x) => ({ xAxis: x })),
          },
        },
      ],
    };
  }, [
    points,
    shownLanes,
    window,
    colors,
    textColor,
    gridLineColor,
    tooltipBackgroundColor,
    formatValue,
  ]);

  const span = window.endDate.getTime() - window.startDate.getTime();
  const pct = (d: Date) =>
    Math.min(
      Math.max((d.getTime() - window.startDate.getTime()) / span, 0),
      1,
    ) * 100;
  const headline =
    [...points].reverse().find((p) => p.complete !== false) ??
    points[points.length - 1];

  return (
    <Frame mb="4" py="4" px="4">
      <Heading as="h3" size="sm" mb="3">
        {title} — Actual vs. Without Experiments
      </Heading>
      <Flex gap="6" mb="3" wrap="wrap">
        <Stat
          value={formatValue(headline.actual)}
          label={`Actual, ${periodLabel(headline)}`}
        />
        {estimable && (
          <>
            <Stat
              value={formatValue(headline.without)}
              label="Without experiments (est.)"
              color="var(--gray-11)"
            />
            <Stat
              value={`${lift >= 0 ? "+" : ""}${(lift * 100).toFixed(1)}%`}
              label={`From experiments · ±${(liftCI * 100).toFixed(1)}%`}
              color="var(--violet-11)"
            />
          </>
        )}
      </Flex>
      {!estimable && (
        <Text as="p" size="sm" color="text-mid" mb="2">
          This metric&apos;s average daily total is zero or less, so the effect
          of experiments on it can&apos;t be estimated.
        </Text>
      )}
      <EChartsReact option={option} notMerge style={{ height: 260 }} />
      <Box
        mt="2"
        style={{ marginLeft: PLOT_LEFT, marginRight: PLOT_RIGHT }}
        role="group"
        aria-label="Experiment runs"
      >
        {shownLanes.map((lane) => {
          const left = pct(lane.start);
          const right = pct(lane.end ?? window.endDate);
          const color = lane.kind === "rolledBack" ? colors.red : colors.violet;
          const row = lane.row;
          const labelOnLeft = left > 100 - right;
          const status =
            lane.kind === "running"
              ? "running"
              : lane.kind === "shipped"
                ? "shipped"
                : "rolled back";
          return (
            <Tooltip
              key={lane.id}
              content={
                <Box>
                  <div>
                    <strong>{lane.name}</strong>
                  </div>
                  {lane.kind === "running" ? (
                    <div>Running since {formatDate(lane.start, "MMM d")}</div>
                  ) : (
                    <div>
                      {lane.kind === "shipped" ? "Shipped" : "Rolled back"}{" "}
                      {lane.end ? formatDate(lane.end, "MMM d, yyyy") : ""}
                    </div>
                  )}
                  {row?.relativeLift !== null &&
                    row?.relativeLift !== undefined && (
                      <div>Lift: {(row.relativeLift * 100).toFixed(1)}%</div>
                    )}
                  {row?.dailyImpact !== null &&
                    row?.dailyImpact !== undefined &&
                    meanTotal > 0 && (
                      <div>
                        Contribution to the overall metric:{" "}
                        {((row.dailyImpact / meanTotal) * 100).toFixed(2)}%
                      </div>
                    )}
                  {row?.annualValue !== null &&
                    row?.annualValue !== undefined && (
                      <div>
                        {lane.kind === "rolledBack"
                          ? `${formatAnnual(Math.abs(row.annualValue))}/yr ${
                              row.annualValue >= 0 ? "avoided" : "forgone"
                            }`
                          : `${formatAnnual(row.annualValue)}/yr`}
                      </div>
                    )}
                </Box>
              }
            >
              <Box
                className={styles.lane}
                tabIndex={0}
                aria-label={`${lane.name}, ${status}`}
              >
                <div
                  className={styles.laneBar}
                  style={{
                    left: `${left}%`,
                    width: `${Math.max(right - left, 0.5)}%`,
                    background:
                      lane.kind === "running"
                        ? withAlpha(colors.violet, 0.2)
                        : withAlpha(color, 0.35),
                  }}
                />
                {lane.start < window.startDate && (
                  <span className={styles.laneStart}>
                    <PiArrowLeft size={12} aria-hidden />
                  </span>
                )}
                {lane.kind !== "running" && (
                  <span
                    className={`${styles.laneMarker} ${styles[lane.kind]}`}
                    style={{ left: `calc(${right}% - 4px)`, background: color }}
                  />
                )}
                <span
                  className={styles.laneLabel}
                  style={
                    labelOnLeft
                      ? {
                          right: `calc(${100 - left}% + 6px)`,
                          maxWidth: `calc(${left}% - 6px)`,
                        }
                      : {
                          left: `calc(${right}% + 8px)`,
                          maxWidth: `calc(${100 - right}% - 8px)`,
                        }
                  }
                >
                  <TruncatedText
                    text={lane.name}
                    size="sm"
                    color="text-mid"
                    focusable={false}
                  />
                </span>
              </Box>
            </Tooltip>
          );
        })}
        <Box className={styles.ticks} mt="1">
          {monthTicks(window.startDate, window.endDate).map((d) => (
            <span
              key={d.getTime()}
              className={styles.tick}
              style={{ left: `${pct(d)}%` }}
            >
              <Text size="sm" color="text-low">
                {formatDate(d, "MMM d")}
              </Text>
            </span>
          ))}
        </Box>
      </Box>
      {lanes.length > shownLanes.length && (
        <Text as="div" size="sm" color="text-low">
          Showing the {shownLanes.length} largest of {lanes.length} experiments
        </Text>
      )}
      <Flex gap="4" wrap="wrap" mt="3">
        <LegendItem
          swatch={
            <span
              className={styles.swatchLine}
              style={{ background: textColor }}
            />
          }
          label="Actual"
        />
        <LegendItem
          swatch={<span className={styles.swatchDashed} />}
          label="Without experiments"
        />
        <LegendItem
          swatch={
            <span
              className={styles.swatchArea}
              style={{ background: withAlpha(colors.violet, 0.3) }}
            />
          }
          label="Gain from experiments"
        />
        <LegendItem
          swatch={
            <span
              className={styles.swatchRun}
              style={{ background: withAlpha(colors.violet, 0.2) }}
            />
          }
          label="Running"
        />
        <LegendItem
          swatch={
            <span
              className={`${styles.swatchMarker} ${styles.shipped}`}
              style={{ background: colors.violet }}
            />
          }
          label="Shipped"
        />
        <LegendItem
          swatch={
            <span
              className={`${styles.swatchMarker} ${styles.rolledBack}`}
              style={{ background: colors.red }}
            />
          }
          label="Rolled back"
        />
      </Flex>
      <Text as="p" size="sm" color="text-low" mt="3" mb="0">
        Each shipped experiment&apos;s effect ramps in from its start date to
        its ship date, then holds, which assumes the lift persists. Effects use
        the {debiased ? "de-biased" : "raw measured"} scaled impact, as a share
        of the metric&apos;s average daily total. The shaded band is the 95%
        interval. Rolled-back experiments count as avoided loss and don&apos;t
        change the estimate.
      </Text>
    </Frame>
  );
}
