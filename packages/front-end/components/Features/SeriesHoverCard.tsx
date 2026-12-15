import { Box, Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import ValueDisplay from "./ValueDisplay";
import { compactNumber, percent, Series } from "./featureUsageGraphUtil";
import styles from "./EvaluationsGraph.module.scss";

/**
 * A legend item's details: where its value comes from, how often it was
 * served, and for JSON the full value with what it changes from the default
 * value highlighted. By rule or by source, the values it served. For Other,
 * what it groups.
 */
export default function SeriesHoverCard({
  series,
  total,
}: {
  series: Series[number];
  total: number;
}) {
  const { json } = series;

  return (
    <Flex direction="column" gap="2" maxWidth="360px">
      <Flex direction="column" gap="1">
        <Text weight="medium">{series.detail ?? series.label}</Text>
        <Text size="sm" color="text-mid">
          {compactNumber.format(series.total)}{" "}
          {series.total === 1 ? "evaluation" : "evaluations"} (
          {percent(series.total, total)})
        </Text>
      </Flex>
      {series.grouped && <CountList items={series.grouped} total={total} />}
      {series.values && (
        <Flex direction="column" gap="1">
          <Text size="sm" weight="medium" color="text-mid">
            Values served
          </Text>
          <CountList items={series.values} total={series.total} />
        </Flex>
      )}
      {json && (
        <ValueDisplay
          value={json.value}
          type="json"
          highlightPaths={json.changedPaths}
          fullStyle={{ maxHeight: 240, overflowY: "auto", maxWidth: "100%" }}
        />
      )}
    </Flex>
  );
}

/** Labels with their counts and share of `total`, most evaluated first. */
function CountList({
  items,
  total,
}: {
  items: { label: string; total: number }[];
  total: number;
}) {
  return (
    <Flex direction="column" gap="1" className={styles.groupedList}>
      {items.map((g, i) => (
        <Flex key={i} justify="between" align="center" gap="3">
          <TruncatedText text={g.label} maxWidth={220} size="sm" />
          <Flex gap="2" flexShrink="0">
            <Text size="sm" weight="semibold">
              {compactNumber.format(g.total)}
            </Text>
            <Box width="36px">
              <Text size="sm" color="text-mid" align="right" as="div">
                {percent(g.total, total)}
              </Text>
            </Box>
          </Flex>
        </Flex>
      ))}
    </Flex>
  );
}
