import { FocusEvent, ReactNode, useState } from "react";
import { UseFormReturn } from "react-hook-form";
import { DEFAULT_REGRESSION_ADJUSTMENT_DAYS } from "shared/constants";
import { Box, Flex, Separator } from "@radix-ui/themes";
import { MetricCappingSettings } from "shared/types/fact-table";
import { getCappingTailState } from "shared/validators";
import { CreateFactMetricFormProps } from "@/services/metrics";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import TextField from "@/ui/TextField";
import Checkbox from "@/ui/Checkbox";
import { Select, SelectItem } from "@/ui/Select";
import AdvancedSection from "@/components/AdvancedSection";
import { SettingsCard } from "@/components/Experiment/TabbedPage/AnalysisPlanAdvanced";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import { MetricCappingSettingsForm } from "@/components/Metrics/MetricForm/MetricCappingSettingsForm";
import {
  cappingOk,
  FormMetricType,
  windowOk,
} from "@/components/FactTables/MetricEditor/metricFormTranslation";
import {
  FIELD_WIDTH,
  HALF_WIDTH,
  Muted,
  sectionTransitionProps,
  TIME_UNITS,
  TimeUnit,
  WIDE_FIELD_WIDTH,
} from "@/components/FactTables/MetricEditor/cardLayout";

const IDS = {
  delay: "metric-delay",
  targetMDE: "metric-target-mde",
  minSampleSize: "metric-min-sample-size",
  maxChange: "metric-max-change",
  minChange: "metric-min-change",
};

const percentFormatter = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 2,
});

function cappingText(
  cs: MetricCappingSettings | null | undefined,
  percentile: boolean,
  absolute: boolean,
) {
  if (!cs || !(percentile || absolute)) return null;
  return percentile
    ? `Percentile ${cs.value}${cs.ignoreZeros ? " · Ignoring zeros" : ""}`
    : `Absolute ${cs.value}`;
}

// As the experiment page's analysis plan ends: ruled off, then collapsed.
function AdvancedCard({
  open,
  setOpen,
  children,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Box pb="4">
      <Separator size="4" mb="4" />
      <Box {...sectionTransitionProps("advanced")}>
        <AdvancedSection open={open} setOpen={setOpen}>
          {children}
        </AdvancedSection>
      </Box>
    </Box>
  );
}

export default function AdvancedSettings({
  form,
  formType,
  canEdit,
}: {
  form: UseFormReturn<CreateFactMetricFormProps>;
  formType: FormMetricType;
  canEdit: boolean;
}) {
  const { getDatasourceById } = useDefinitions();
  const { hasCommercialFeature } = useUser();
  const orgSettings = useOrgSettings();
  const { metricDefaults } = useOrganizationMetricDefaults();
  const [open, setOpen] = useState(false);
  const changed = useUnsavedChanges();

  const metricType = form.watch("metricType");
  const datasource = getDatasourceById(form.watch("datasource"));
  const hasCuped = hasCommercialFeature("regression-adjustment");
  const inverse = form.watch("inverse");
  const windowSettings = form.watch("windowSettings");
  const upper = form.watch("cappingSettings");
  const lower = form.watch("lowerCappingSettings");
  const prior = form.watch("priorSettings");
  const orgPrior = metricDefaults.priorSettings;
  const cupedOverride = form.watch("regressionAdjustmentOverride");
  const cupedEnabled = form.watch("regressionAdjustmentEnabled");
  const cupedDays = form.watch("regressionAdjustmentDays");
  const showPercentage =
    formType === "ratio" || formType === "dailyParticipation";
  const minSampleSizeLabel =
    formType === "ratio" ? "Min numerator total" : "Min metric total";

  const targetMDETip = `The percentage change to reliably detect before ending an experiment, used to estimate its days left. Organization default: ${percentFormatter.format(metricDefaults.targetMDE)}.`;
  const priorTip = "Only applies to Bayesian analyses.";
  const minSampleSizeTip = `Required in an experiment variation before showing results. Organization default: ${metricDefaults.minimumSampleSize}.`;
  const maxChangeTip = `An experiment that changes the metric by more than this is flagged as suspicious. Organization default: ${percentFormatter.format(metricDefaults.maxPercentageChange)}.`;
  const minChangeTip = `An experiment that changes the metric by less than this is considered a draw. Organization default: ${percentFormatter.format(metricDefaults.minPercentageChange)}.`;

  const priorSummary = (p: {
    proper: boolean;
    mean: number;
    stddev: number;
  }) =>
    p.proper
      ? `Proper prior · Mean ${p.mean} · Standard deviation ${p.stddev}`
      : "Improper prior";
  // A cleared or partial number keeps the last one, so a save never sends
  // NaN, and the box shows that number again once it loses focus.
  const priorNumberField = (
    name: "priorSettings.mean" | "priorSettings.stddev",
  ) => {
    const field = form.register(name, {
      setValueAs: (v: unknown) => {
        const n = String(v).trim() === "" ? NaN : Number(v);
        return Number.isFinite(n) ? n : form.getValues(name);
      },
    });
    return {
      ...field,
      onBlur: async (e: FocusEvent<HTMLInputElement>) => {
        await field.onBlur(e);
        form.setValue(name, form.getValues(name));
      },
    };
  };
  const cupedText = (on: boolean | undefined, days: number | undefined) =>
    on
      ? `On · ${days ?? DEFAULT_REGRESSION_ADJUSTMENT_DAYS} day lookback`
      : "Off";
  const orgCuped = cupedText(
    orgSettings.regressionAdjustmentEnabled,
    orgSettings.regressionAdjustmentDays,
  );

  if (!canEdit) {
    const tails = getCappingTailState(upper, lower);
    const row = (label: string, value: ReactNode, tooltip?: string) => (
      <SetupFieldRow label={label} tooltip={tooltip} content="text">
        <Box minWidth="0">{value}</Box>
      </SetupFieldRow>
    );
    const orDefault = (text: string, overridden: boolean) => (
      <Text>
        {text}
        {overridden ? null : <Muted> · Organization default</Muted>}
      </Text>
    );
    const percent = (value: number | undefined, fallback: number) =>
      value === undefined ? percentFormatter.format(fallback) : `${value}%`;

    return (
      <AdvancedCard open={open} setOpen={setOpen}>
        <SettingsCard title="Analysis">
          {row(
            "Metric goal",
            inverse ? "Decrease the metric value" : "Increase the metric value",
          )}
          {windowOk(formType)
            ? row(
                "Metric delay",
                windowSettings.delayValue ? (
                  `${windowSettings.delayValue} ${windowSettings.delayUnit} after experiment exposure`
                ) : (
                  <Muted>None</Muted>
                ),
              )
            : null}
          {cappingOk(formType) ? (
            <>
              {row(
                "Cap high values",
                cappingText(
                  upper,
                  tails.upperPercentileCapped,
                  tails.upperAbsoluteCapped,
                ) ?? <Muted>None</Muted>,
              )}
              {row(
                "Cap low values",
                cappingText(
                  lower,
                  tails.lowerPercentileCapped,
                  tails.lowerAbsoluteCapped,
                ) ?? <Muted>None</Muted>,
              )}
            </>
          ) : null}
          {row(
            "Target MDE",
            percent(form.watch("targetMDE"), metricDefaults.targetMDE),
            targetMDETip,
          )}
          {row(
            "Prior",
            orDefault(
              priorSummary(prior.override ? prior : orgPrior),
              prior.override,
            ),
            priorTip,
          )}
          {formType !== "quantile"
            ? row(
                "CUPED",
                orDefault(
                  cupedOverride ? cupedText(cupedEnabled, cupedDays) : orgCuped,
                  cupedOverride,
                ),
              )
            : null}
        </SettingsCard>
        <SettingsCard title="Display">
          {row(
            minSampleSizeLabel,
            form.watch("minSampleSize") ?? metricDefaults.minimumSampleSize,
            minSampleSizeTip,
          )}
          {row(
            "Max percent change",
            percent(
              form.watch("maxPercentChange"),
              metricDefaults.maxPercentageChange,
            ),
            maxChangeTip,
          )}
          {row(
            "Min percent change",
            percent(
              form.watch("minPercentChange"),
              metricDefaults.minPercentageChange,
            ),
            minChangeTip,
          )}
          {showPercentage
            ? row(
                "Format",
                form.watch("displayAsPercentage") ? "Percentage" : "Proportion",
              )
            : null}
        </SettingsCard>
      </AdvancedCard>
    );
  }

  return (
    <AdvancedCard open={open} setOpen={setOpen}>
      <SettingsCard title="Analysis">
        <SetupFieldRow
          label="Metric goal"
          content="field"
          changed={changed("inverse")}
        >
          <Box width={WIDE_FIELD_WIDTH}>
            <Select
              aria-label="Metric goal"
              value={inverse ? "1" : "0"}
              setValue={(v) => form.setValue("inverse", v === "1")}
            >
              <SelectItem value="0">Increase the metric value</SelectItem>
              <SelectItem value="1">Decrease the metric value</SelectItem>
            </Select>
          </Box>
        </SetupFieldRow>
        {windowOk(formType) ? (
          <SetupFieldRow
            label="Metric delay"
            content="field"
            htmlFor={IDS.delay}
            changed={changed(
              "windowSettings.delayValue",
              "windowSettings.delayUnit",
            )}
          >
            <Flex align="center" gap="3" wrap="wrap">
              <Box width={HALF_WIDTH}>
                <TextField
                  id={IDS.delay}
                  type="number"
                  placeholder="0"
                  {...form.register("windowSettings.delayValue", {
                    valueAsNumber: true,
                  })}
                />
              </Box>
              <Box width={HALF_WIDTH}>
                <Select
                  aria-label="Delay unit"
                  value={windowSettings.delayUnit}
                  setValue={(v) =>
                    form.setValue("windowSettings.delayUnit", v as TimeUnit)
                  }
                >
                  {TIME_UNITS.map((unit) => (
                    <SelectItem key={unit} value={unit}>
                      {unit}
                    </SelectItem>
                  ))}
                </Select>
              </Box>
              <Text>after experiment exposure</Text>
            </Flex>
          </SetupFieldRow>
        ) : null}
        {cappingOk(formType) ? (
          <MetricCappingSettingsForm
            form={form}
            datasourceType={datasource?.type}
            metricType={metricType}
            allowLowerTailCapping
          />
        ) : null}
        <SetupFieldRow
          label="Target MDE"
          content="field"
          changed={changed("targetMDE")}
          tooltip={targetMDETip}
          htmlFor={IDS.targetMDE}
        >
          <Box width={FIELD_WIDTH}>
            <TextField
              id={IDS.targetMDE}
              type="number"
              step="any"
              append="%"
              {...form.register("targetMDE", { valueAsNumber: true })}
            />
          </Box>
        </SetupFieldRow>
        <SetupFieldRow
          label="Prior"
          tooltip={priorTip}
          content="text"
          changed={changed("priorSettings")}
        >
          <Flex direction="column" gap="2" align="start">
            <Checkbox
              label="Override organization default"
              weight="regular"
              description={
                prior.override
                  ? undefined
                  : `Organization default: ${priorSummary(orgPrior)}`
              }
              value={prior.override}
              setValue={(override) =>
                form.setValue("priorSettings", { ...prior, override })
              }
            />
            {prior.override ? (
              <Flex direction="column" gap="2" pl="5">
                <Checkbox
                  label="Use a proper prior"
                  weight="regular"
                  value={prior.proper}
                  setValue={(proper) =>
                    form.setValue("priorSettings", { ...prior, proper })
                  }
                />
                {prior.proper ? (
                  <>
                    <Flex align="center" gap="3" wrap="wrap">
                      <Text>Mean</Text>
                      <Box width={HALF_WIDTH}>
                        <TextField
                          aria-label="Prior mean"
                          type="number"
                          step="any"
                          {...priorNumberField("priorSettings.mean")}
                        />
                      </Box>
                      <Text>Standard deviation</Text>
                      <Box width={HALF_WIDTH}>
                        <TextField
                          aria-label="Prior standard deviation"
                          type="number"
                          step="any"
                          {...priorNumberField("priorSettings.stddev")}
                        />
                      </Box>
                    </Flex>
                    {prior.stddev > 0 ? (
                      <Text size="sm" color="text-mid">
                        The average lift is{" "}
                        {percentFormatter.format(prior.mean)}, with ~68% of
                        lifts between{" "}
                        {percentFormatter.format(prior.mean - prior.stddev)} and{" "}
                        {percentFormatter.format(prior.mean + prior.stddev)}
                      </Text>
                    ) : (
                      <HelperText status="error" size="sm">
                        Standard deviation must be above 0
                      </HelperText>
                    )}
                  </>
                ) : null}
              </Flex>
            ) : null}
          </Flex>
        </SetupFieldRow>
        {formType !== "quantile" ? (
          <SetupFieldRow
            label="CUPED"
            content="text"
            changed={changed(
              "regressionAdjustmentOverride",
              "regressionAdjustmentEnabled",
              "regressionAdjustmentDays",
            )}
          >
            <Flex direction="column" gap="2" align="start">
              <Checkbox
                label={
                  <PremiumTooltip commercialFeature="regression-adjustment">
                    Override organization default
                  </PremiumTooltip>
                }
                weight="regular"
                description={
                  cupedOverride
                    ? undefined
                    : `Organization default: ${orgCuped}`
                }
                value={cupedOverride}
                setValue={(v) =>
                  form.setValue("regressionAdjustmentOverride", v)
                }
                disabled={!hasCuped}
              />
              {cupedOverride ? (
                <Flex direction="column" gap="2" pl="5">
                  <Checkbox
                    label="Apply CUPED to this metric"
                    weight="regular"
                    value={!!cupedEnabled}
                    setValue={(v) =>
                      form.setValue("regressionAdjustmentEnabled", v)
                    }
                    disabled={!hasCuped}
                  />
                  <Flex align="center" gap="3">
                    <Text>Pre-exposure lookback</Text>
                    <Box width={HALF_WIDTH}>
                      <TextField
                        aria-label="Pre-exposure lookback"
                        type="number"
                        min="0"
                        append="days"
                        disabled={!hasCuped}
                        {...form.register("regressionAdjustmentDays", {
                          valueAsNumber: true,
                        })}
                      />
                    </Box>
                  </Flex>
                </Flex>
              ) : null}
            </Flex>
          </SetupFieldRow>
        ) : null}
      </SettingsCard>
      <SettingsCard title="Display">
        <SetupFieldRow
          label={minSampleSizeLabel}
          content="field"
          changed={changed("minSampleSize")}
          tooltip={minSampleSizeTip}
          htmlFor={IDS.minSampleSize}
        >
          <Box width={FIELD_WIDTH}>
            <TextField
              id={IDS.minSampleSize}
              type="number"
              {...form.register("minSampleSize", { valueAsNumber: true })}
            />
          </Box>
        </SetupFieldRow>
        <SetupFieldRow
          label="Max percent change"
          content="field"
          changed={changed("maxPercentChange")}
          tooltip={maxChangeTip}
          htmlFor={IDS.maxChange}
        >
          <Box width={FIELD_WIDTH}>
            <TextField
              id={IDS.maxChange}
              type="number"
              step="any"
              append="%"
              {...form.register("maxPercentChange", {
                valueAsNumber: true,
              })}
            />
          </Box>
        </SetupFieldRow>
        <SetupFieldRow
          label="Min percent change"
          content="field"
          changed={changed("minPercentChange")}
          tooltip={minChangeTip}
          htmlFor={IDS.minChange}
        >
          <Box width={FIELD_WIDTH}>
            <TextField
              id={IDS.minChange}
              type="number"
              step="any"
              append="%"
              {...form.register("minPercentChange", {
                valueAsNumber: true,
              })}
            />
          </Box>
        </SetupFieldRow>
        {showPercentage ? (
          <SetupFieldRow
            label="Format"
            content="text"
            changed={changed("displayAsPercentage")}
          >
            <Checkbox
              label="Show as a percentage"
              weight="regular"
              description="e.g. 34% instead of 0.34"
              value={form.watch("displayAsPercentage") ?? false}
              setValue={(v) => form.setValue("displayAsPercentage", v)}
            />
          </SetupFieldRow>
        ) : null}
      </SettingsCard>
    </AdvancedCard>
  );
}
