import { useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { stemRuleId } from "shared/util";
import { FEATURE_USAGE_OTHER_VALUE } from "shared/validators";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import TruncatedText from "@/ui/TruncatedText";
import EvaluationsChart from "./EvaluationsChart";
import useHoverCard from "./useHoverCard";
import {
  getBreakdownKey,
  useFeatureUsageGraph,
} from "./FeatureUsageGraphContext";
import { getSeries, percent, RANGE_LABELS } from "./featureUsageGraphUtil";
import styles from "./EvaluationsGraph.module.scss";

/**
 * A small chart of the values one rule served, in a rule's header on
 * Overview. Clicking it lists each value's count and share. Shown when the
 * feature usage query returns a rule ID.
 */
export default function RuleEvaluations({
  ruleId,
  name,
  ownRow = false,
}: {
  /** The rule's ID, or DEFAULT_RULE_ID for the default value. */
  ruleId: string;
  /** How the rule is named in the chart's label, such as "rule 2". */
  name: string;
  /** On a row of its own, aligned right, as under the title on phones. */
  ownRow?: boolean;
}) {
  const graph = useFeatureUsageGraph();
  // Hovering previews the card; a click (or Enter) pins it open, with focus
  // inside, until a click outside, Escape or another click on the chart.
  const [pinned, setPinned] = useState(false);
  const { open, setOpen, triggerProps, cardProps } = useHoverCard(200, {
    stayOpen: pinned,
  });
  // Keyboard users open it with Enter, which pins it and moves focus inside
  const { onMouseEnter, onMouseLeave } = triggerProps;
  const result = graph?.data?.result;
  const valueSeries = graph?.valueSeries;
  const key = stemRuleId(ruleId);
  // Values keep the colors and grouping they have in the Evaluations graph
  const series = useMemo(() => {
    if (!result || !valueSeries) return [];
    const colors = new Map(valueSeries.map((s) => [s.value, s.color]));
    const labels = new Map(valueSeries.map((s) => [s.value, s.label]));
    const rows = result.rows
      .filter((r) => getBreakdownKey(r, "rule") === key)
      .map((r) =>
        colors.has(r.value) ? r : { ...r, value: FEATURE_USAGE_OTHER_VALUE },
      );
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
        // Expanded along with the Evaluations graph
        maxSeries: graph.showAllSeries ? Infinity : undefined,
      },
    );
    // graph's other fields only change along with valueSeries
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, valueSeries, key]);
  if (!graph?.canBreakDownByRule || !result) return null;
  const { featureId, chartType, range, source } = graph;

  const total = series.reduce((sum, s) => sum + s.total, 0);
  const where = source.environments.length
    ? source.environments.join(", ")
    : "all environments";
  const summary = `${RANGE_LABELS[range]}, ${where}`;

  const popover = (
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
      contentStyle={{ minWidth: 220, maxWidth: 320, padding: "12px 14px" }}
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
          aria-label={`Evaluations served by ${name}, ${summary.toLowerCase()}: ${total.toLocaleString()}`}
        >
          <Box className={styles.ruleChartGraph} aria-hidden>
            <EvaluationsChart
              result={result}
              series={series}
              chartType={chartType}
              mini
            />
          </Box>
        </button>
      }
      content={
        <Flex direction="column" gap="2" {...cardProps}>
          <Text size="sm" color="text-mid">
            Evaluations · {summary.toLowerCase()}
          </Text>
          {total === 0 ? (
            <Text size="sm">No evaluations.</Text>
          ) : (
            series.map((s) => (
              <Flex key={s.value} justify="between" align="center" gap="3">
                <Flex align="center" gap="2" minWidth="0">
                  <Box
                    width="10px"
                    height="10px"
                    flexShrink="0"
                    className={styles.swatch}
                    style={{ background: s.color }}
                  />
                  <TruncatedText text={s.label} maxWidth={200} size="sm" />
                </Flex>
                <Flex gap="2" flexShrink="0">
                  <Text size="sm" weight="semibold">
                    {s.total.toLocaleString()}
                  </Text>
                  <Box width="36px">
                    <Text size="sm" color="text-mid" align="right" as="div">
                      {percent(s.total, total)}
                    </Text>
                  </Box>
                </Flex>
              </Flex>
            ))
          )}
          <Box pt="2" className={styles.popoverFooter}>
            <Link href={`/features/${featureId}#diagnostics`}>
              Open in Diagnostics
            </Link>
          </Box>
        </Flex>
      }
    />
  );
  // The row is left out when there's no chart, so it adds no empty space
  return ownRow ? (
    <Flex justify="end" mt="2">
      {popover}
    </Flex>
  ) : (
    popover
  );
}
