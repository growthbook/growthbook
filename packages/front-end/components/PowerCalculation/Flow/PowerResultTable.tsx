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
import Text from "@/ui/Text";
import PowerOverTimeChart, { getMetricColor } from "./PowerOverTimeChart";
import { formatCompact, formatPercent } from "./powerFlowUtils";

type Mode = "power" | "mde";

const HIGHLIGHT = "var(--violet-a3)";

// Metric by day: the power each metric has reached, or the smallest effect it
// can detect, as the experiment runs, as a table and as lines. The column
// where every metric is powered is shaded; each metric's own first powered day
// is bold.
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
    <Box
      p="4"
      style={{
        border: "1px solid var(--gray-a5)",
        borderRadius: "var(--radius-4)",
      }}
    >
      <Flex direction="column" gap="4">
        <Flex align="start" justify="between" gap="3">
          <Box>
            <Text as="div" weight="semibold" color="text-high">
              {mode === "power" ? "Power" : "Minimum detectable effect"}
            </Text>
            <Text size="sm" color="text-mid">
              {mode === "mde" ? (
                `The smallest effect each metric can detect with ${target} power`
              ) : allPoweredWeek !== undefined ? (
                <>
                  {target} power for every metric from{" "}
                  <Text weight="semibold" color="text-high">
                    day {allPoweredWeek * 7}
                  </Text>
                </>
              ) : (
                `Not every metric reaches ${target} power within ${results.weeks.length * 7} days`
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
              <TableColumnHeader>Metric</TableColumnHeader>
              {results.weeks.map((week, i) => (
                <TableColumnHeader
                  key={i}
                  justify="end"
                  title={`Day ${(i + 1) * 7}: ${week.users.toLocaleString()} users`}
                  style={{
                    whiteSpace: "nowrap",
                    background:
                      allPoweredWeek === i + 1 ? HIGHLIGHT : undefined,
                  }}
                >
                  <Box>{(i + 1) * 7}</Box>
                  <Text size="sm" color="text-low" weight="regular">
                    {formatCompact(week.users)}
                  </Text>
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
                      {/* The metric's line colour in the chart below. */}
                      <span
                        style={{
                          width: 6,
                          height: 2,
                          flexShrink: 0,
                          background: getMetricColor(index),
                        }}
                      />
                      <Text color="text-high" whiteSpace="nowrap">
                        {metric.name}
                      </Text>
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
    </Box>
  );
}
