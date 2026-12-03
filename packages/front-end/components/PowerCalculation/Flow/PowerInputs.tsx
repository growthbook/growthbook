import { ReactNode, useState } from "react";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PiArrowClockwise, PiArrowLeft, PiInfo } from "react-icons/pi";
import {
  PowerCalculationInterface,
  PowerCalculationMetricValues,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import Drawer from "@/ui/Drawer";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import { usePopulationSource } from "./PopulationSentence";
import {
  formatInteger,
  formatNumber,
  formatPercent,
  parseNumberInput,
} from "./powerFlowUtils";

type ValueKey = keyof PowerCalculationMetricValues;
type MetricType = "binomial" | "mean";

const VALUE_COLUMNS: Record<
  MetricType,
  { key: ValueKey; label: string; percent: boolean }[]
> = {
  binomial: [
    { key: "conversionRate", label: "Conversion rate", percent: true },
  ],
  mean: [
    { key: "mean", label: "Mean", percent: false },
    { key: "standardDeviation", label: "Standard deviation", percent: false },
  ],
};

const FIELD_WIDTH = "100px";
const NAME_COLUMN_WIDTH = 269;
const PRIOR_COLUMN_WIDTH = 180;

// Marks a value the user has changed from what was measured.
function EditedDot() {
  return (
    <span
      title="Edited"
      style={{
        width: 6,
        height: 6,
        borderRadius: "50%",
        background: "var(--amber-9)",
        flexShrink: 0,
      }}
    />
  );
}

// A number as it reads in a field: short, with no float noise.
const toFieldValue = (v: number, percent: boolean, integer: boolean) =>
  integer
    ? String(Math.round(v))
    : String(+(percent ? v * 100 : v).toPrecision(4));

/**
 * A field that shows the value in use: the override if there is one, else
 * what was measured. Typing a different number saves an override; clearing
 * the field goes back to the measured value. An overridden field is marked
 * and shows the measured value beside it.
 */
function ValueField({
  label,
  override,
  measured,
  percent = false,
  integer = false,
  size = "md",
  width = FIELD_WIDTH,
  save,
}: {
  label: string;
  override: number | undefined;
  measured: number | undefined;
  percent?: boolean;
  integer?: boolean;
  size?: "md" | "lg";
  width?: string;
  save: (value: number | null) => void;
}) {
  const inUse = override ?? measured;
  const shown =
    inUse === undefined ? "" : toFieldValue(inUse, percent, integer);
  const [value, setValue] = useState(shown);
  // Follow the stored value whenever a save changes it.
  const [seenShown, setSeenShown] = useState(shown);
  if (seenShown !== shown) {
    setSeenShown(shown);
    setValue(shown);
  }

  const overridden = override !== undefined && measured !== undefined;

  return (
    <Flex align="center" gap="2">
      <Box width={width} position="relative">
        {overridden ? (
          <Flex
            position="absolute"
            style={{ left: -12, top: "50%", transform: "translateY(-50%)" }}
          >
            <EditedDot />
          </Flex>
        ) : null}
        <TextField
          aria-label={label}
          type="number"
          step="any"
          min={0}
          size={size}
          value={value}
          append={percent ? "%" : undefined}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => {
            if (value === shown) return;
            const parsed = parseNumberInput(value);
            if (parsed === null) {
              // Cleared: back to the measured value, if there is one.
              if (override !== undefined && measured !== undefined) save(null);
              else setValue(shown);
              return;
            }
            save(percent ? parsed / 100 : parsed);
          }}
        />
      </Box>
      {overridden ? (
        <Text
          size={size === "lg" ? "md" : "sm"}
          color="text-low"
          whiteSpace="nowrap"
        >
          measured{" "}
          {percent
            ? formatPercent(measured)
            : integer
              ? formatInteger(measured)
              : formatNumber(measured)}
        </Text>
      ) : null}
    </Flex>
  );
}

function LabelWithTip({ label, tip }: { label: string; tip: string }) {
  return (
    <Flex align="center" gap="1">
      <Text size="sm" color="text-mid">
        {label}
      </Text>
      <Tooltip content={tip}>
        <Flex style={{ color: "var(--color-text-mid)" }}>
          <PiInfo />
        </Flex>
      </Tooltip>
    </Flex>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <Box
      p="5"
      style={{
        border: "1px solid var(--gray-a5)",
        borderRadius: "var(--radius-4)",
      }}
    >
      {children}
    </Box>
  );
}

/**
 * Lets someone apply what they know (seasonality, a rate they expect to be
 * higher) on top of what was measured, without losing sight of the measured
 * value. Each field saves when focus leaves it.
 */
export default function PowerInputs({
  calc,
  update,
  refresh,
  back,
}: {
  calc: PowerCalculationInterface;
  update: (body: UpdatePowerCalculationBody) => Promise<unknown>;
  refresh: () => Promise<unknown>;
  back: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const source = usePopulationSource(calc.population, calc.datasourceId);

  const save = (body: UpdatePowerCalculationBody) => {
    setError(null);
    update(body).catch((e) => setError(e.message));
  };

  const isBayesian = calc.statsEngineSettings.type === "bayesian";
  const hasOverrides =
    calc.overrides.usersPerWeek !== undefined ||
    Object.keys(calc.overrides.metrics ?? {}).length > 0;

  const resetAll = () =>
    save({
      overrides: {
        usersPerWeek: null,
        metrics: Object.fromEntries(
          Object.keys(calc.overrides.metrics ?? {}).map((id) => [id, null]),
        ),
      },
    });

  const metricsTable = (type: MetricType, title: string) => {
    const metrics = Object.entries(calc.metrics).filter(
      ([, m]) => m.type === type,
    );
    if (!metrics.length) return null;
    const columns = VALUE_COLUMNS[type];
    return (
      <Table variant="surface" size="md">
        <TableHeader>
          <TableRow>
            <TableColumnHeader style={{ width: NAME_COLUMN_WIDTH }}>
              {title}
            </TableColumnHeader>
            <TableColumnHeader>Expected effect size</TableColumnHeader>
            {columns.map((c) => (
              <TableColumnHeader key={c.key}>{c.label}</TableColumnHeader>
            ))}
            {isBayesian ? (
              <TableColumnHeader style={{ width: PRIOR_COLUMN_WIDTH }}>
                Prior
              </TableColumnHeader>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {metrics.flatMap(([id, metric]) => {
            const overridesPrior = metric.overrideMetricLevelSettings;
            const rows = [
              <TableRow key={id} align="center">
                <TableCell>
                  <Text color="text-high">{metric.name}</Text>
                </TableCell>
                <TableCell>
                  <ValueField
                    label={`Expected effect size for ${metric.name}`}
                    percent
                    override={metric.effectSize}
                    measured={undefined}
                    save={(value) => {
                      if (value !== null && value > 0) {
                        save({ metrics: { [id]: { effectSize: value } } });
                      }
                    }}
                  />
                </TableCell>
                {columns.map((c) => (
                  <TableCell key={c.key}>
                    <ValueField
                      label={`${c.label} for ${metric.name}`}
                      percent={c.percent}
                      override={calc.overrides.metrics?.[id]?.[c.key]}
                      measured={calc.measured?.metrics?.[id]?.[c.key]}
                      save={(value) =>
                        save({
                          overrides: { metrics: { [id]: { [c.key]: value } } },
                        })
                      }
                    />
                  </TableCell>
                ))}
                {isBayesian ? (
                  <TableCell>
                    <Flex align="center" gap="2" position="relative">
                      {overridesPrior ? (
                        <Flex position="absolute" style={{ left: -12 }}>
                          <EditedDot />
                        </Flex>
                      ) : null}
                      <Checkbox
                        label="Override"
                        weight="regular"
                        value={overridesPrior}
                        setValue={(v) =>
                          save({
                            metrics: {
                              // A prior typed here is always a proper one.
                              [id]: {
                                overrideMetricLevelSettings: v,
                                overrideProper: v,
                              },
                            },
                          })
                        }
                      />
                    </Flex>
                  </TableCell>
                ) : null}
              </TableRow>,
            ];
            if (isBayesian && overridesPrior) {
              rows.push(
                <TableRow key={`${id}-prior`}>
                  <TableCell />
                  <TableCell>
                    <Flex direction="column" gap="1">
                      <LabelWithTip
                        label="Prior mean"
                        tip="Prior mean for the relative effect size."
                      />
                      <ValueField
                        label={`Prior mean for ${metric.name}`}
                        percent
                        override={metric.overridePriorLiftMean}
                        measured={undefined}
                        save={(value) => {
                          if (value !== null) {
                            save({
                              metrics: {
                                [id]: { overridePriorLiftMean: value },
                              },
                            });
                          }
                        }}
                      />
                    </Flex>
                  </TableCell>
                  <TableCell colSpan={columns.length}>
                    <Flex direction="column" gap="1">
                      <LabelWithTip
                        label="Prior standard deviation"
                        tip="Prior standard deviation for the relative effect size."
                      />
                      <ValueField
                        label={`Prior standard deviation for ${metric.name}`}
                        percent
                        override={metric.overridePriorLiftStandardDeviation}
                        measured={undefined}
                        save={(value) => {
                          if (value !== null && value > 0) {
                            save({
                              metrics: {
                                [id]: {
                                  overridePriorLiftStandardDeviation: value,
                                },
                              },
                            });
                          }
                        }}
                      />
                    </Flex>
                  </TableCell>
                  <TableCell />
                </TableRow>,
              );
            }
            return rows;
          })}
        </TableBody>
      </Table>
    );
  };

  return (
    <>
      <Drawer.Body>
        <Flex direction="column" gap="4">
          <Flex align="center" justify="between">
            <Heading as="h3" size="md" mb="0">
              Traffic and Metric Inputs
            </Heading>
            <Tooltip content="Run the queries again">
              <IconButton
                variant="outline"
                color="gray"
                size="2"
                aria-label="Run the queries again"
                loading={refreshing}
                onClick={() => {
                  setError(null);
                  setRefreshing(true);
                  refresh()
                    .catch((e) => setError(e.message))
                    .finally(() => setRefreshing(false));
                }}
              >
                <PiArrowClockwise />
              </IconButton>
            </Tooltip>
          </Flex>

          <Flex align="center" justify="between">
            <Flex gap="2">
              <Badge
                color="gray"
                label={
                  <span>
                    {source.name}
                    {source.filterCount ? (
                      <span style={{ color: "var(--gray-10)" }}>
                        {" "}
                        {source.filterCount}
                      </span>
                    ) : null}
                  </span>
                }
              />
              <Badge color="gray" label="Measured on last 8 weeks" />
            </Flex>
            {hasOverrides ? (
              <Link size="sm" onClick={resetAll}>
                Reset all
              </Link>
            ) : (
              <Text size="sm" color="text-disabled">
                Reset all
              </Text>
            )}
          </Flex>

          {error ? <Callout status="error">{error}</Callout> : null}

          <Card>
            <Flex align="center" gap="4" wrap="wrap">
              <Text size="lg" weight="semibold" color="text-high">
                Estimated users per week
              </Text>
              <Box pl="3">
                <ValueField
                  label="Estimated users per week"
                  integer
                  size="lg"
                  width="170px"
                  override={calc.overrides.usersPerWeek}
                  measured={calc.measured?.usersPerWeek}
                  save={(value) => save({ overrides: { usersPerWeek: value } })}
                />
              </Box>
            </Flex>
          </Card>

          {metricsTable("binomial", "Conversion metrics")}
          {metricsTable("mean", "Mean metrics")}
        </Flex>
      </Drawer.Body>
      <Drawer.Footer justify="between">
        <Link onClick={back}>
          <Flex align="center" gap="1">
            <PiArrowLeft />
            Back
          </Flex>
        </Link>
        <Button onClick={back}>Done</Button>
      </Drawer.Footer>
    </>
  );
}
