import { useState } from "react";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PiArrowClockwise, PiArrowLeft } from "react-icons/pi";
import {
  PowerCalculationInterface,
  PowerCalculationMetricValues,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Drawer from "@/ui/Drawer";
import Heading from "@/ui/Heading";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Link from "@/ui/Link";
import Switch from "@/ui/Switch";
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
import TruncatedText from "@/ui/TruncatedText";
import FlowCard from "./FlowCard";
import { MeasuredOnBadge, PopulationSourceBadge } from "./PopulationBadges";
import {
  formatInteger,
  formatNumber,
  formatPercent,
  hasOverrides,
  parseNumberInput,
} from "./powerFlowUtils";
import styles from "./PowerFlow.module.scss";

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

// Decorative: what it marks is said in text beside it (the measured value,
// or the Override switch), so it needs no tooltip of its own.
function EditedDot() {
  return <span aria-hidden="true" className={styles.editedDot} />;
}

const toFieldValue = (v: number, percent: boolean, integer: boolean) =>
  integer
    ? String(Math.round(v))
    : String(+(percent ? v * 100 : v).toPrecision(4));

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
          <Flex position="absolute" className={styles.editedDotSlotCentered}>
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

export default function PowerInputs({
  calc,
  update,
  refresh,
  refreshLabel,
  back,
}: {
  calc: PowerCalculationInterface;
  update: (body: UpdatePowerCalculationBody) => Promise<unknown>;
  refresh: () => Promise<unknown>;
  refreshLabel: string;
  back: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const save = (body: UpdatePowerCalculationBody) => {
    setError(null);
    update(body).catch((e) => setError(e.message));
  };

  const isBayesian = calc.statsEngineSettings.type === "bayesian";
  const edited = hasOverrides(calc);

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
                  <TruncatedText text={metric.name} color="text-high" />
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
                        <Flex
                          position="absolute"
                          className={styles.editedDotSlot}
                        >
                          <EditedDot />
                        </Flex>
                      ) : null}
                      <Switch
                        label="Override"
                        value={overridesPrior}
                        onChange={(v) =>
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
                  <TableCell>
                    <Flex direction="column" gap="1">
                      <Text size="sm" color="text-mid">
                        <LabelWithHelp
                          label="Prior mean"
                          help="Prior mean for the relative effect size."
                        />
                      </Text>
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
                      <Text size="sm" color="text-mid">
                        <LabelWithHelp
                          label="Prior standard deviation"
                          help="Prior standard deviation for the relative effect size."
                        />
                      </Text>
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
            <Tooltip content={refreshLabel}>
              <IconButton
                variant="outline"
                color="gray"
                size="2"
                aria-label={refreshLabel}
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
              <PopulationSourceBadge calc={calc} />
              <MeasuredOnBadge />
            </Flex>
            {edited ? (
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

          <FlowCard p="5">
            <Flex align="center" gap="4" wrap="wrap">
              <Text size="lg" weight="semibold" color="text-high">
                Estimated units per week
              </Text>
              <Box pl="3">
                <ValueField
                  label="Estimated units per week"
                  integer
                  size="lg"
                  width="170px"
                  override={calc.overrides.usersPerWeek}
                  measured={calc.measured?.usersPerWeek}
                  save={(value) => save({ overrides: { usersPerWeek: value } })}
                />
              </Box>
            </Flex>
          </FlowCard>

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
