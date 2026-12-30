import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  POWER_CALCULATION_TARGET_POWER,
  PowerCalculationSuccessResults,
} from "shared/power";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import SegmentedControl from "@/ui/SegmentedControl";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import TruncatedText from "@/ui/TruncatedText";
import Frame from "@/ui/Frame";
import PowerOverTimeChart, { getMetricColor } from "./PowerOverTimeChart";
import { formatCompact, formatPercent, weeksToDays } from "./powerFlowUtils";
import styles from "./PowerFlow.module.scss";

type Mode = "power" | "mde";

const HIGHLIGHT = "var(--violet-a3)";

export default function PowerResultTable({
  metrics,
  results,
}: {
  metrics: PowerCalculationInterface["metrics"];
  results: PowerCalculationSuccessResults;
}) {
  const [mode, setMode] = useState<Mode>("power");
  const target = formatPercent(POWER_CALCULATION_TARGET_POWER);
  const allPoweredWeek = results.weekThreshold;

  return (
    <Frame p="4" mb="0">
      <Flex direction="column" gap="4">
        <Flex align="start" justify="between" gap="3">
          <Box>
            <Heading as="h4" size="xs" mb="0">
              {mode === "power" ? "Power" : "Minimum Detectable Effect"}
            </Heading>
            <Text size="sm" color="text-mid">
              {mode === "mde" ? (
                `The smallest effect each metric can detect with ${target} power`
              ) : allPoweredWeek !== undefined ? (
                <>
                  {target} power for every metric from{" "}
                  <Text weight="semibold" color="text-high">
                    day {weeksToDays(allPoweredWeek)}
                  </Text>
                </>
              ) : (
                `Not every metric reaches ${target} power within ${weeksToDays(results.weeks.length)} days`
              )}
            </Text>
          </Box>
          <SegmentedControl
            aria-label="Result shown"
            size="sm"
            value={mode}
            setValue={setMode}
            options={[
              { value: "power", label: "Power" },
              { value: "mde", label: "MDE" },
            ]}
          />
        </Flex>
        <Table variant="surface" size="sm">
          <TableHeader>
            <TableRow>
              <TableColumnHeader>
                <Flex align="end" justify="between" gap="3">
                  <Box>Metric</Box>
                  <Flex direction="column" align="end">
                    <Box>Day</Box>
                    <Text size="sm" color="text-low" weight="regular">
                      Units
                    </Text>
                  </Flex>
                </Flex>
              </TableColumnHeader>
              {results.weeks.map((week, i) => (
                <TableColumnHeader
                  key={i}
                  justify="end"
                  className={styles.nowrap}
                  style={{
                    background:
                      allPoweredWeek === i + 1 ? HIGHLIGHT : undefined,
                  }}
                >
                  <Tooltip
                    content={`Day ${weeksToDays(i + 1)}: ${week.users.toLocaleString()} units`}
                  >
                    <span tabIndex={0} className={styles.badgeTrigger}>
                      <Flex direction="column" align="end">
                        <Box>{weeksToDays(i + 1)}</Box>
                        <Text size="sm" color="text-low" weight="regular">
                          {formatCompact(week.users)}
                        </Text>
                      </Flex>
                    </span>
                  </Tooltip>
                </TableColumnHeader>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {Object.entries(metrics).map(([id, metric], index) => {
              const firstPowered = results.sampleSizeAndRuntime[id]?.weeks;
              return (
                <TableRow key={id}>
                  <TableCell>
                    <Flex align="center" gap="1">
                      <span
                        className={styles.lineSwatch}
                        style={{ background: getMetricColor(index) }}
                      />
                      <TruncatedText
                        text={metric.name}
                        color="text-high"
                        maxWidth={200}
                      />
                    </Flex>
                  </TableCell>
                  {results.weeks.map((week, i) => {
                    const cell = week.metrics[id];
                    const value =
                      mode === "power" ? cell?.power : cell?.effectSize;
                    const isFirstPowered = firstPowered === i + 1;
                    return (
                      <TableCell
                        key={i}
                        justify="end"
                        style={{
                          background:
                            allPoweredWeek === i + 1 ? HIGHLIGHT : undefined,
                        }}
                      >
                        <Text
                          weight={isFirstPowered ? "semibold" : "regular"}
                          color={isFirstPowered ? "text-high" : "text-mid"}
                        >
                          {typeof value === "number" && Number.isFinite(value)
                            ? formatPercent(value)
                            : "–"}
                        </Text>
                      </TableCell>
                    );
                  })}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <PowerOverTimeChart metrics={metrics} results={results} mode={mode} />
      </Flex>
    </Frame>
  );
}
