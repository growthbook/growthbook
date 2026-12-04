import { ReactNode, useState } from "react";
import { UseFormReturn } from "react-hook-form";
import { Box, Separator } from "@radix-ui/themes";
import { getCappingTailState } from "shared/validators";
import { CreateFactMetricFormProps } from "@/services/metrics";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import Checkbox from "@/ui/Checkbox";
import AdvancedSection from "@/components/AdvancedSection";
import { SettingsCard } from "@/components/Experiment/TabbedPage/AnalysisPlanAdvanced";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import { MetricCappingSettingsForm } from "@/components/Metrics/MetricForm/MetricCappingSettingsForm";
import {
  cappingOk,
  FormMetricType,
  windowOk,
} from "@/components/FactTables/MetricEditor/metricFormTranslation";
import {
  Muted,
  sectionTransitionProps,
} from "@/components/FactTables/MetricEditor/cardLayout";
import {
  cappingText,
  cupedText,
  CupedRow,
  MetricDelayRow,
  MetricGoalRow,
  NumberSettingRow,
  OrgDefault,
  percentFormatter,
  PRIOR_TIP,
  priorSummary,
  PriorRow,
  useOrgCupedText,
  ValueRow,
} from "@/components/FactTables/MetricEditor/SettingRows";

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
  const { metricDefaults } = useOrganizationMetricDefaults();
  const [open, setOpen] = useState(false);
  const changed = useUnsavedChanges();

  const metricType = form.watch("metricType");
  const datasource = getDatasourceById(form.watch("datasource"));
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
  const minSampleSizeTip = `Required in an experiment variation before showing results. Organization default: ${metricDefaults.minimumSampleSize}.`;
  const maxChangeTip = `An experiment that changes the metric by more than this is flagged as suspicious. Organization default: ${percentFormatter.format(metricDefaults.maxPercentageChange)}.`;
  const minChangeTip = `An experiment that changes the metric by less than this is considered a draw. Organization default: ${percentFormatter.format(metricDefaults.minPercentageChange)}.`;

  const orgCuped = useOrgCupedText();

  if (!canEdit) {
    const tails = getCappingTailState(upper, lower);
    const row = (label: string, value: ReactNode, tooltip?: string) => (
      <ValueRow label={label} tooltip={tooltip}>
        {value}
      </ValueRow>
    );
    const orDefault = (text: string, overridden: boolean) => (
      <OrgDefault text={text} overridden={overridden} />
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
            PRIOR_TIP,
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
        <MetricGoalRow
          inverse={inverse}
          setInverse={(v) => form.setValue("inverse", v)}
        />
        {windowOk(formType) ? (
          <MetricDelayRow
            unit={windowSettings.delayUnit}
            setUnit={(v) => form.setValue("windowSettings.delayUnit", v)}
            valueProps={form.register("windowSettings.delayValue", {
              valueAsNumber: true,
            })}
          />
        ) : null}
        {cappingOk(formType) ? (
          <MetricCappingSettingsForm
            form={form}
            datasourceType={datasource?.type}
            metricType={metricType}
            allowLowerTailCapping
          />
        ) : null}
        <NumberSettingRow
          label="Target MDE"
          name="targetMDE"
          tooltip={targetMDETip}
          percent
          inputProps={form.register("targetMDE", { valueAsNumber: true })}
        />
        <PriorRow
          prior={prior}
          setPrior={(p) => form.setValue("priorSettings", p)}
          orgPrior={orgPrior}
        />
        {formType !== "quantile" ? (
          <CupedRow
            override={cupedOverride}
            setOverride={(v) =>
              form.setValue("regressionAdjustmentOverride", v)
            }
            enabled={cupedEnabled}
            setEnabled={(v) => form.setValue("regressionAdjustmentEnabled", v)}
            daysProps={form.register("regressionAdjustmentDays", {
              valueAsNumber: true,
            })}
          />
        ) : null}
      </SettingsCard>
      <SettingsCard title="Display">
        <NumberSettingRow
          label={minSampleSizeLabel}
          name="minSampleSize"
          tooltip={minSampleSizeTip}
          inputProps={form.register("minSampleSize", { valueAsNumber: true })}
        />
        <NumberSettingRow
          label="Max percent change"
          name="maxPercentChange"
          tooltip={maxChangeTip}
          percent
          inputProps={form.register("maxPercentChange", {
            valueAsNumber: true,
          })}
        />
        <NumberSettingRow
          label="Min percent change"
          name="minPercentChange"
          tooltip={minChangeTip}
          percent
          inputProps={form.register("minPercentChange", {
            valueAsNumber: true,
          })}
        />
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
