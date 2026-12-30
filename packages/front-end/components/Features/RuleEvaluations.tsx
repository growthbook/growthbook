import { useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { stemRuleId } from "shared/util";
import { Popover } from "@/ui/Popover";
import useMediaQuery from "@/hooks/useMediaQuery";
import EvaluationsChart from "./EvaluationsChart";
import EvaluationsSummary from "./EvaluationsSummary";
import useHoverCard from "./useHoverCard";
import {
  getBreakdownKey,
  useFeatureUsageGraph,
} from "./FeatureUsageGraphContext";
import { getSeries, percent, RANGE_LABELS } from "./featureUsageGraphUtil";
import styles from "./EvaluationsGraph.module.scss";

export default function RuleEvaluations({
  ruleId,
  name,
}: {
  /** The rule's ID, or DEFAULT_RULE_ID for the default value. */
  ruleId: string;
  /** How the rule is named in the chart's label, such as "rule 2". */
  name: string;
}) {
  const graph = useFeatureUsageGraph();
  // On touch screens the larger chart is a picture; it has no hover to answer
  const noHover = useMediaQuery("(hover: none)");
  // Hovering previews the card; a click (or Enter) pins it open with a larger
  // chart, and focus inside, until a click outside, Escape or another click.
  const [pinned, setPinned] = useState(false);
  const { open, setOpen, triggerProps, cardProps } = useHoverCard(200, {
    stayOpen: pinned,
  });
  // Keyboard users open it with Enter, which pins it and moves focus inside
  const { onMouseEnter, onMouseLeave } = triggerProps;
  const result = graph?.data?.result;
  const valueSeries = graph?.ruleValueSeries;
  const key = stemRuleId(ruleId);
  // Each value keeps one color on every rule, whatever the graph shows
  const series = useMemo(() => {
    if (!result || !valueSeries) return [];
    const colors = new Map(valueSeries.map((s) => [s.value, s.color]));
    const labels = new Map(valueSeries.map((s) => [s.value, s.label]));
    const rows = result.rows.filter((r) => getBreakdownKey(r, "rule") === key);
    return getSeries(
      rows,
      result.bucket,
      "value",
      graph.ruleLabels,
      graph.valueType,
      {
        colors,
        labels,
        defaultValue: graph.defaultValue,
        maxSeries: Infinity,
      },
    );
    // graph's other fields only change along with valueSeries
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, valueSeries, key]);
  if (!graph?.canBreakDownByRule || !result) return null;
  const { chartType, range, source } = graph;

  const total = series.reduce((sum, s) => sum + s.total, 0);
  const where = source.environments.length
    ? source.environments.join(", ")
    : "all environments";
  const summary = `${RANGE_LABELS[range]}, ${where}`;
  const flagTotal = result.rows.reduce((sum, r) => sum + r.evaluations, 0);
  const share = flagTotal > 0 ? `${percent(total, flagTotal)} of all` : null;

  const chart = (
    <Box className={styles.ruleChartGraph} aria-hidden>
      <EvaluationsChart
        result={result}
        series={series}
        chartType={chartType}
        mini
      />
    </Box>
  );
  const label = `Evaluations served by ${name}, ${summary.toLowerCase()}: ${total.toLocaleString()}${share ? `, ${share}` : ""}`;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setPinned(false);
      }}
      // Only a pinned card takes focus, so a hover doesn't pull it away
      onOpenAutoFocus={(e) => {
        if (!pinned) e.preventDefault();
      }}
      side="bottom"
      align="end"
      // The chart's hover tooltip matches this padding and row layout
      contentStyle={
        pinned
          ? { width: 440, maxWidth: "90vw", padding: "12px 14px" }
          : { minWidth: 220, maxWidth: 320, padding: "12px 14px" }
      }
      maxHeight={480}
      showArrow={false}
      trigger={
        <button
          type="button"
          className={styles.ruleChart}
          onMouseEnter={onMouseEnter}
          onMouseLeave={onMouseLeave}
          onClick={(e) => {
            // Replaces the popover's own toggle, so a click on a card the
            // hover opened pins it rather than closing it
            e.preventDefault();
            setPinned(!pinned);
            setOpen(!pinned);
          }}
          aria-label={label}
        >
          {chart}
        </button>
      }
      content={
        <Flex direction="column" gap="2" {...cardProps}>
          {pinned && (
            <Box mb="2">
              <EvaluationsChart
                result={result}
                series={series}
                chartType={chartType}
                noTooltip={noHover}
              />
            </Box>
          )}
          <EvaluationsSummary
            title={[`Evaluations · ${summary.toLowerCase()}`, share]
              .filter(Boolean)
              .join(" · ")}
            series={series}
          />
        </Flex>
      }
    />
  );
}
