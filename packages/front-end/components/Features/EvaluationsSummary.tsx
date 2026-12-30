import { Box, Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import { RuleNumbers } from "./FeatureUsageGraphContext";
import RuleName from "./RuleName";
import { percent, Series, swatchBackground } from "./featureUsageGraphUtil";
import styles from "./EvaluationsGraph.module.scss";

export default function EvaluationsSummary({
  title,
  series,
  rules,
}: {
  title: string;
  series: Series;
  /** Rule numbers, when the series are rules. */
  rules?: RuleNumbers;
}) {
  const total = series.reduce((sum, s) => sum + s.total, 0);
  // A single value's share is always 100%, which reads as a share of all traffic
  const showShares = series.length > 1;
  return (
    <>
      <Text size="sm" color="text-mid">
        {title}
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
                style={{ background: swatchBackground(s) }}
              />
              <RuleName
                label={s.label}
                rule={rules?.get(s.value)}
                maxWidth={200}
                size="sm"
              />
            </Flex>
            <Flex gap="2" flexShrink="0">
              <Text size="sm" weight="semibold">
                {s.total.toLocaleString()}
              </Text>
              {showShares && (
                <Box width="36px">
                  <Text size="sm" color="text-mid" align="right" as="div">
                    {percent(s.total, total)}
                  </Text>
                </Box>
              )}
            </Flex>
          </Flex>
        ))
      )}
    </>
  );
}
