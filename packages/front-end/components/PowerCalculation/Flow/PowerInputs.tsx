import { useState } from "react";
import { Box, Flex, Grid } from "@radix-ui/themes";
import {
  PowerCalculationInterface,
  PowerCalculationMetricValues,
  UpdatePowerCalculationBody,
} from "shared/types/power-calculation";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import Heading from "@/ui/Heading";
import Drawer from "@/ui/Drawer";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import PopulationSummary from "./PopulationSummary";
import {
  formatInteger,
  formatNumber,
  formatPercent,
  parseNumberInput,
  toPercentInput,
} from "./powerFlowUtils";

type ValueKey = keyof PowerCalculationMetricValues;

const VALUE_FIELDS: Record<
  "binomial" | "mean",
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

// An input that shows an override, with the measured value beside it. Empty
// means "use what was measured".
function OverrideField({
  label,
  override,
  measured,
  percent = false,
  integer = false,
  save,
}: {
  label: string;
  override: number | undefined;
  measured: number | undefined;
  percent?: boolean;
  integer?: boolean;
  save: (value: number | null) => void;
}) {
  const toInput = (v: number | undefined) =>
    v === undefined ? "" : percent ? toPercentInput(v) : String(v);
  const [value, setValue] = useState(toInput(override));
  // Follow the stored override whenever a save changes it.
  const [seenOverride, setSeenOverride] = useState(override);
  if (seenOverride !== override) {
    setSeenOverride(override);
    setValue(toInput(override));
  }

  const measuredLabel =
    measured === undefined
      ? null
      : percent
        ? formatPercent(measured)
        : integer
          ? formatInteger(measured)
          : formatNumber(measured);

  return (
    <TextField
      label={label}
      type="number"
      step="any"
      min={0}
      value={value}
      placeholder={
        measured === undefined
          ? undefined
          : percent
            ? toPercentInput(measured)
            : String(integer ? Math.round(measured) : measured)
      }
      append={percent ? "%" : undefined}
      helpText={
        measuredLabel === null
          ? undefined
          : override !== undefined
            ? `Measured ${measuredLabel}`
            : `Using the measured value, ${measuredLabel}`
      }
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => {
        const parsed = parseNumberInput(value);
        const next = parsed === null ? null : percent ? parsed / 100 : parsed;
        if ((next ?? undefined) === override) return;
        save(next);
      }}
    />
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
  back,
}: {
  calc: PowerCalculationInterface;
  update: (body: UpdatePowerCalculationBody) => Promise<unknown>;
  back: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = (body: UpdatePowerCalculationBody) => {
    setError(null);
    setSaving(true);
    update(body)
      .catch((e) => setError(e.message))
      .finally(() => setSaving(false));
  };

  const isBayesian = calc.statsEngineSettings.type === "bayesian";
  const hasOverrides =
    calc.overrides.usersPerWeek !== undefined ||
    Object.keys(calc.overrides.metrics ?? {}).length > 0;

  const metricsOfType = (type: "binomial" | "mean") =>
    Object.entries(calc.metrics).filter(([, m]) => m.type === type);

  const section = (type: "binomial" | "mean", title: string) => {
    const metrics = metricsOfType(type);
    if (!metrics.length) return null;
    return (
      <Box>
        <Heading as="h3" size="sm">
          {title}
        </Heading>
        <Flex direction="column" gap="4" mt="3">
          {metrics.map(([id, metric]) => (
            <Box key={id}>
              <Text as="div" weight="semibold" mb="2">
                {metric.name}
              </Text>
              <Grid columns={{ initial: "1", sm: "3" }} gap="4" align="start">
                <OverrideField
                  label="Expected effect size"
                  percent
                  override={metric.effectSize}
                  measured={undefined}
                  save={(value) => {
                    if (value !== null && value > 0) {
                      save({ metrics: { [id]: { effectSize: value } } });
                    }
                  }}
                />
                {VALUE_FIELDS[type].map((field) => (
                  <OverrideField
                    key={field.key}
                    label={field.label}
                    percent={field.percent}
                    override={calc.overrides.metrics?.[id]?.[field.key]}
                    measured={calc.measured?.metrics?.[id]?.[field.key]}
                    save={(value) =>
                      save({
                        overrides: {
                          metrics: { [id]: { [field.key]: value } },
                        },
                      })
                    }
                  />
                ))}
              </Grid>
              {isBayesian ? (
                <Box mt="3">
                  <Checkbox
                    label="Override the metric's prior"
                    value={metric.overrideMetricLevelSettings}
                    disabled={saving}
                    setValue={(v) =>
                      save({
                        metrics: {
                          [id]: { overrideMetricLevelSettings: v === true },
                        },
                      })
                    }
                  />
                  {metric.overrideMetricLevelSettings ? (
                    <Grid
                      columns={{ initial: "1", sm: "3" }}
                      gap="4"
                      mt="3"
                      align="end"
                    >
                      <OverrideField
                        label="Prior mean"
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
                      <OverrideField
                        label="Prior standard deviation"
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
                      <Checkbox
                        label="Use proper prior"
                        value={metric.overrideProper}
                        disabled={saving}
                        setValue={(v) =>
                          save({
                            metrics: { [id]: { overrideProper: v === true } },
                          })
                        }
                      />
                    </Grid>
                  ) : null}
                </Box>
              ) : null}
            </Box>
          ))}
        </Flex>
      </Box>
    );
  };

  return (
    <>
      <Drawer.Body>
        <Flex direction="column" gap="5">
          <PopulationSummary
            calc={calc}
            action={
              <Button
                variant="ghost"
                size="sm"
                disabled={!hasOverrides || saving}
                onClick={() =>
                  save({
                    overrides: {
                      usersPerWeek: null,
                      metrics: Object.fromEntries(
                        Object.keys(calc.overrides.metrics ?? {}).map((id) => [
                          id,
                          null,
                        ]),
                      ),
                    },
                  })
                }
              >
                Reset all
              </Button>
            }
          />

          <Box maxWidth="320px">
            <OverrideField
              label="Estimated users per week"
              integer
              override={calc.overrides.usersPerWeek}
              measured={calc.measured?.usersPerWeek}
              save={(value) => save({ overrides: { usersPerWeek: value } })}
            />
          </Box>

          {section("binomial", "Conversion Metrics")}
          {section("mean", "Mean Metrics")}

          {error ? <Callout status="error">{error}</Callout> : null}
        </Flex>
      </Drawer.Body>
      <Drawer.Footer>
        <Button onClick={back}>Done</Button>
      </Drawer.Footer>
    </>
  );
}
