import { Box, Grid } from "@radix-ui/themes";
import { config, MetricParams, PartialMetricParams } from "shared/power";
import Field from "@/components/Forms/Field";
import PercentField from "@/components/Forms/PercentField";
import Switch from "@/ui/Switch";
import { PowerCalculationForm } from "@/components/PowerCalculation/PowerCalculationSettingsModal";
import { ensureAndReturn } from "@/types/utils";
import Checkbox from "@/ui/Checkbox";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import { InfoTip } from "@/components/Experiment/TabbedPage/SetupFieldRow";

const sortParams = (params: PartialMetricParams): PartialMetricParams => {
  const overridePrior = {
    overrideMetricLevelSettings: params.overrideMetricLevelSettings,
    overrideProper: params.overrideProper,
    overridePriorLiftMean: params.overridePriorLiftMean,
    overridePriorLiftStandardDeviation:
      params.overridePriorLiftStandardDeviation,
    metricProper: params.metricProper,
    metricPriorLiftMean: params.metricPriorLiftMean,
    metricPriorLiftStandardDeviation: params.metricPriorLiftStandardDeviation,
  };

  if (params.type === "binomial")
    return {
      name: params.name,
      type: params.type,
      effectSize: params.effectSize,
      conversionRate: params.conversionRate,
      ...overridePrior,
    };

  return {
    name: params.name,
    type: params.type,
    effectSize: params.effectSize,
    mean: params.mean,
    standardDeviation: params.standardDeviation,
    ...overridePrior,
  };
};

const displayedMetricParams = [
  "conversionRate",
  "mean",
  "standardDeviation",
  "effectSize",
] as const;

const displayedBayesianParams = [
  "overridePriorLiftMean",
  "overridePriorLiftStandardDeviation",
  "overrideProper",
] as const;

export const InputField = ({
  entry,
  form,
  metricId,
  disabled = false,
  hidden = false,
}: {
  entry: keyof typeof config;
  form: PowerCalculationForm;
  metricId: string;
  disabled?: boolean;
  // Keeps its grid cell, so the fields beside it stay put.
  hidden?: boolean;
}) => {
  const metrics = form.watch("metrics");
  const params = ensureAndReturn(metrics[metricId]);
  const entryValue = isNaN(params[entry]) ? undefined : params[entry];
  const { title, tooltip, ...c } = config[entry];

  const isKeyInvalid = (() => {
    if (entryValue === undefined) return false;
    if (c.type === "boolean") return false;
    if (c.minValue !== undefined && entryValue <= c.minValue) return true;
    if (c.maxValue !== undefined && c.maxValue <= entryValue) return true;
    return false;
  })();

  const helpText = (() => {
    if (c.type === "boolean") return;

    const min =
      c.minValue !== undefined && c.type === "percent"
        ? c.minValue * 100
        : c.minValue;
    const max =
      c.maxValue !== undefined && c.type === "percent"
        ? c.maxValue * 100
        : c.maxValue;

    if (min !== undefined && max !== undefined)
      return `Must be greater than ${min} and less than ${max}`;
    if (min !== undefined) return `Must be greater than ${min}`;
    if (max !== undefined) return `Must be less than ${max}`;
    return "Must be a number";
  })();

  const commonOptions = {
    label: tooltip ? (
      <>
        {title} <InfoTip content={tooltip} />
      </>
    ) : (
      title
    ),
    ...(c.type !== "boolean" ? { min: c.minValue, max: c.maxValue } : {}),
    error: isKeyInvalid ? helpText : undefined,
    containerStyle: { marginBottom: 0 },
  };

  return (
    <Box style={hidden ? { visibility: "hidden" } : undefined}>
      {c.type === "percent" && (
        <PercentField
          {...commonOptions}
          step="any"
          value={entryValue}
          onChange={(v) => form.setValue(`metrics.${metricId}.${entry}`, v)}
          disabled={disabled}
        />
      )}
      {c.type === "number" && (
        <Field
          size="legacy"
          {...commonOptions}
          {...form.register(`metrics.${metricId}.${entry}`, {
            // Empty is undefined, not NaN, which a remounted input would show.
            setValueAs: (v: string) => (v === "" ? undefined : Number(v)),
          })}
          disabled={disabled}
        />
      )}
      {c.type === "boolean" && (
        <Switch
          id={`input-value-${metricId}-${entry}`}
          label={title}
          value={entryValue}
          onChange={(v) => {
            form.setValue(`metrics.${metricId}.${entry}`, v);
          }}
          disabled={disabled}
        />
      )}
    </Box>
  );
};

export const MetricParamsInput = ({
  form,
  metricId,
  engineType,
  disableValue,
}: {
  form: PowerCalculationForm;
  metricId: string;
  engineType: "bayesian" | "frequentist";
  disableValue: boolean;
}) => {
  const metrics = form.watch("metrics");

  const { name, ...params } = sortParams(ensureAndReturn(metrics[metricId]));

  const isBayesianParamDisabled = (entity) => {
    if (params.overrideProper) return false;

    return [
      "overridePriorLiftMean",
      "overridePriorLiftStandardDeviation",
    ].includes(entity);
  };

  return (
    <Frame mb="0" px="4" py="3" style={{ backgroundColor: "var(--gray-2)" }}>
      <Heading as="h4" size="sm" color="text-high" mb="3">
        {name}
      </Heading>
      <Grid columns={{ initial: "1", sm: "3" }} gap="4">
        {Object.keys(params)
          .filter((v) =>
            (displayedMetricParams as readonly string[]).includes(v),
          )
          .map((entry: keyof Omit<MetricParams, "name" | "type">) => (
            <InputField
              key={`${name}-${entry}-${disableValue}`}
              entry={entry}
              form={form}
              metricId={metricId}
              disabled={
                ["mean", "standardDeviation", "conversionRate"].includes(entry)
                  ? disableValue
                  : false
              }
            />
          ))}
      </Grid>
      {engineType === "bayesian" && (
        <>
          <Box mt="4">
            <Checkbox
              id={`input-value-${metricId}-overrideMetricLevelSettings`}
              label="Override metric-level settings"
              value={params.overrideMetricLevelSettings ?? false}
              setValue={() =>
                form.setValue(
                  `metrics.${metricId}.overrideMetricLevelSettings`,
                  !params.overrideMetricLevelSettings,
                )
              }
            />
          </Box>
          {params.overrideMetricLevelSettings ? (
            <Grid columns={{ initial: "1", sm: "3" }} gap="4" mt="3">
              {Object.keys(params)
                .filter((v) =>
                  (displayedBayesianParams as readonly string[]).includes(v),
                )
                .map((entry: keyof Omit<MetricParams, "name" | "type">) => (
                  <InputField
                    key={`${name}-${entry}`}
                    entry={entry}
                    form={form}
                    metricId={metricId}
                    hidden={isBayesianParamDisabled(entry)}
                  />
                ))}
            </Grid>
          ) : null}
        </>
      )}
    </Frame>
  );
};
