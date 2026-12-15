import { Box, Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import ValueDisplay from "./ValueDisplay";
import { compactNumber, percent, Series } from "./featureUsageGraphUtil";
import styles from "./EvaluationsGraph.module.scss";

/**
 * A legend item's details: where its value comes from, how often it was
 * served, and for JSON the full value with what it changes from the default
 * value highlighted. For Other, what it groups.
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
      {series.grouped && (
        <Flex direction="column" gap="1" className={styles.groupedList}>
          {series.grouped.map((g, i) => (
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
