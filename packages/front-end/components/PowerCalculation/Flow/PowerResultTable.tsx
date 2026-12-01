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
  TableRowHeaderCell,
} from "@/ui/Table";
import Text from "@/ui/Text";
import { formatInteger, formatPercent } from "./powerFlowUtils";

type Mode = "power" | "mde";

// Metric by day: the power each metric has reached, or the smallest effect it
// can detect, as the experiment runs.
export default function PowerResultTable({
  metrics,
  results,
}: {
  metrics: PowerCalculationInterface["metrics"];
  results: PowerCalculationSuccessResults;
}) {
  const [mode, setMode] = useState<Mode>("power");
  const target = formatPercent(POWER_CALCULATION_TARGET_POWER);

  return (
    <Box>
      <Flex align="center" justify="between" gap="3" mb="3" wrap="wrap">
        <SegmentedControl
          aria-label="Result shown"
          value={mode}
          setValue={setMode}
          options={[
            { value: "power", label: "Power" },
            { value: "mde", label: "MDE" },
          ]}
        />
        <Text color="text-mid">
          {mode === "power"
            ? `The chance of detecting each metric's expected effect. The first day at ${target} is highlighted.`
            : `The smallest effect each metric can detect with ${target} power.`}
        </Text>
      </Flex>
      <Table variant="surface" size="sm">
        <TableHeader>
          <TableRow>
            <TableColumnHeader>Metric</TableColumnHeader>
            {results.weeks.map((week, i) => (
              <TableColumnHeader key={i} justify="end">
                <Box>Day {(i + 1) * 7}</Box>
                <Text size="sm" color="text-mid" weight="regular">
                  {formatInteger(week.users)} users
                </Text>
              </TableColumnHeader>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Object.entries(metrics).map(([id, metric]) => {
            const firstPowered = results.sampleSizeAndRuntime[id]?.weeks;
            return (
              <TableRow key={id}>
                <TableRowHeaderCell>{metric.name}</TableRowHeaderCell>
                {results.weeks.map((week, i) => {
                  const cell = week.metrics[id];
                  const value =
                    mode === "power" ? cell?.power : cell?.effectSize;
                  const highlighted = firstPowered === i + 1;
                  return (
                    <TableCell
                      key={i}
                      justify="end"
                      style={
                        highlighted
                          ? {
                              backgroundColor: "var(--violet-a3)",
                              fontWeight: 600,
                            }
                          : undefined
                      }
                    >
                      {typeof value === "number" && Number.isFinite(value)
                        ? formatPercent(value)
                        : "–"}
                    </TableCell>
                  );
                })}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Box>
  );
}
