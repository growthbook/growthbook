import { ReactNode, useState } from "react";
import { UseFormRegisterReturn } from "react-hook-form";
import { Box, Flex } from "@radix-ui/themes";
import { DEFAULT_REGRESSION_ADJUSTMENT_DAYS } from "shared/constants";
import {
  MetricCappingSettings,
  MetricPriorSettings,
  MetricWindowSettings,
} from "shared/types/fact-table";
import { useUser } from "@/services/UserContext";
import useOrgSettings from "@/hooks/useOrgSettings";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import TextField from "@/ui/TextField";
import Checkbox from "@/ui/Checkbox";
import { Select, SelectItem } from "@/ui/Select";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import {
  FIELD_WIDTH,
  HALF_WIDTH,
  Muted,
  TIME_UNITS,
  TimeUnit,
  WIDE_FIELD_WIDTH,
} from "@/components/FactTables/MetricEditor/cardLayout";

// Metric settings rows shared by the fact and legacy metric pages. Each takes
// values and setters, so it works with either page's form.

export const percentFormatter = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 2,
});

export const PRIOR_TIP = "Only applies to Bayesian analyses";

const NONE = "none";

const WINDOW_LABELS = {
  conversion: "Conversion window",
  lookback: "Lookback window",
};

export const priorSummary = (p: Omit<MetricPriorSettings, "override">) =>
  p.proper
    ? `Proper prior · Mean ${p.mean} · Standard deviation ${p.stddev}`
    : "Improper prior";

export const cupedText = (on: boolean | undefined, days: number | undefined) =>
  on
    ? `On · ${days ?? DEFAULT_REGRESSION_ADJUSTMENT_DAYS} day lookback`
    : "Off";

export function useOrgCupedText() {
  const settings = useOrgSettings();
  return cupedText(
    settings.regressionAdjustmentEnabled,
    settings.regressionAdjustmentDays,
  );
}

export function cappingText(
  cs: MetricCappingSettings | null | undefined,
  percentile: boolean,
  absolute: boolean,
) {
  if (!cs || !(percentile || absolute)) return null;
  return percentile
    ? `Percentile ${cs.value}${cs.ignoreZeros ? " · Ignoring zeros" : ""}`
    : `Absolute ${cs.value}`;
}

export function ValueRow({
  label,
  tooltip,
  children,
}: {
  label: string;
  tooltip?: string;
  children: ReactNode;
}) {
  return (
    <SetupFieldRow label={label} tooltip={tooltip} content="text">
      <Box minWidth="0">{children}</Box>
    </SetupFieldRow>
  );
}

export function OrgDefault({
  text,
  overridden,
}: {
  text: string;
  overridden: boolean;
}) {
  return (
    <Text>
      {text}
      {overridden ? null : <Muted> · Organization default</Muted>}
    </Text>
  );
}

export function MetricGoalRow({
  inverse,
  setInverse,
}: {
  inverse: boolean;
  setInverse: (inverse: boolean) => void;
}) {
  const changed = useUnsavedChanges();
  return (
    <SetupFieldRow
      label="Metric goal"
      content="field"
      htmlFor="metric-goal"
      changed={changed("inverse")}
    >
      <Box width={WIDE_FIELD_WIDTH}>
        <Select
          id="metric-goal"
          value={inverse ? "1" : "0"}
          setValue={(v) => setInverse(v === "1")}
        >
          <SelectItem value="0">Increase the metric value</SelectItem>
          <SelectItem value="1">Decrease the metric value</SelectItem>
        </Select>
      </Box>
    </SetupFieldRow>
  );
}

export function MetricDelayRow({
  unit,
  setUnit,
  valueProps,
}: {
  unit: TimeUnit;
  setUnit: (unit: TimeUnit) => void;
  valueProps: UseFormRegisterReturn;
}) {
  const changed = useUnsavedChanges();
  return (
    <SetupFieldRow
      label="Metric delay"
      content="field"
      htmlFor="metric-delay"
      changed={changed("windowSettings.delayValue", "windowSettings.delayUnit")}
    >
      <Flex align="center" gap="3" wrap="wrap">
        <Box width={HALF_WIDTH}>
          <TextField
            id="metric-delay"
            type="number"
            placeholder="0"
            {...valueProps}
          />
        </Box>
        <Box width={HALF_WIDTH}>
          <Select
            aria-label="Delay unit"
            value={unit}
            setValue={(v) => setUnit(v as TimeUnit)}
          >
            {TIME_UNITS.map((u) => (
              <SelectItem key={u} value={u}>
                {u}
              </SelectItem>
            ))}
          </Select>
        </Box>
        <Text>after experiment exposure</Text>
      </Flex>
    </SetupFieldRow>
  );
}

export function MetricWindowRow({
  windowSettings,
  edit,
}: {
  windowSettings: MetricWindowSettings;
  // Read-only without it.
  edit?: {
    setType: (type: MetricWindowSettings["type"]) => void;
    setUnit: (unit: MetricWindowSettings["windowUnit"]) => void;
    valueProps: UseFormRegisterReturn;
  };
}) {
  const changed = useUnsavedChanges();
  const type = windowSettings.type;

  if (!edit) {
    return (
      <ValueRow label="Metric window">
        {type ? (
          <Text>
            {WINDOW_LABELS[type]}
            <Muted>
              {" "}
              · {windowSettings.windowValue} {windowSettings.windowUnit}
            </Muted>
          </Text>
        ) : (
          <Muted>
            {windowSettings.delayValue
              ? "None · all data after exposure + metric delay"
              : "None · all data after first exposure"}
          </Muted>
        )}
      </ValueRow>
    );
  }

  return (
    <SetupFieldRow
      label="Metric window"
      changed={changed(
        "windowSettings.type",
        "windowSettings.windowValue",
        "windowSettings.windowUnit",
      )}
      htmlFor="metric-window"
      content="field"
    >
      <Flex direction="column" gap="2" align="start">
        <Box width={WIDE_FIELD_WIDTH}>
          <Select
            id="metric-window"
            value={type || NONE}
            setValue={(v) =>
              edit.setType(v === NONE ? "" : (v as "conversion" | "lookback"))
            }
          >
            <SelectItem value={NONE}>None</SelectItem>
            <SelectItem value="conversion">
              {WINDOW_LABELS.conversion}
            </SelectItem>
            <SelectItem value="lookback">{WINDOW_LABELS.lookback}</SelectItem>
          </Select>
        </Box>
        {type ? (
          <Flex align="center" gap="3" wrap="wrap">
            <Text>{type === "conversion" ? "Within" : "Only the last"}</Text>
            <Box width={HALF_WIDTH}>
              <TextField
                aria-label="Window length"
                type="number"
                min={1}
                max={999}
                step={1}
                required
                {...edit.valueProps}
              />
            </Box>
            <Box width={HALF_WIDTH}>
              <Select
                aria-label="Window unit"
                value={windowSettings.windowUnit}
                setValue={(v) =>
                  edit.setUnit(v as MetricWindowSettings["windowUnit"])
                }
              >
                {TIME_UNITS.map((unit) => (
                  <SelectItem key={unit} value={unit}>
                    {unit}
                  </SelectItem>
                ))}
              </Select>
            </Box>
            <Text>
              {type === "conversion"
                ? windowSettings.delayValue
                  ? "of exposure + metric delay"
                  : "of first exposure"
                : "of the experiment"}
            </Text>
          </Flex>
        ) : (
          <HelperText status="info">
            {windowSettings.delayValue
              ? "Uses all data after exposure + metric delay"
              : "Uses all data after a unit's first exposure"}
          </HelperText>
        )}
      </Flex>
    </SetupFieldRow>
  );
}

export function NumberSettingRow({
  label,
  name,
  tooltip,
  percent,
  inputProps,
}: {
  label: string;
  name: string;
  tooltip?: string;
  percent?: boolean;
  inputProps: UseFormRegisterReturn;
}) {
  const changed = useUnsavedChanges();
  return (
    <SetupFieldRow
      label={label}
      content="field"
      changed={changed(name)}
      tooltip={tooltip}
      htmlFor={`metric-${name}`}
    >
      <Box width={FIELD_WIDTH}>
        <TextField
          id={`metric-${name}`}
          type="number"
          step={percent ? "any" : undefined}
          append={percent ? "%" : undefined}
          {...inputProps}
        />
      </Box>
    </SetupFieldRow>
  );
}

// A cleared or partial number keeps the last one, so a save never sends NaN,
// and the box shows that number again once it loses focus.
function PriorNumberField({
  id,
  value,
  setValue,
}: {
  id: string;
  value: number;
  setValue: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <TextField
      id={id}
      type="number"
      step="any"
      value={draft ?? String(value)}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = e.target.value.trim() === "" ? NaN : Number(e.target.value);
        if (Number.isFinite(n)) setValue(n);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

export function PriorRow({
  prior,
  setPrior,
  orgPrior,
}: {
  prior: MetricPriorSettings;
  setPrior: (prior: MetricPriorSettings) => void;
  orgPrior: MetricPriorSettings | undefined;
}) {
  const changed = useUnsavedChanges();
  return (
    <SetupFieldRow
      label="Prior"
      tooltip={PRIOR_TIP}
      content="text"
      changed={changed("priorSettings")}
    >
      <Flex direction="column" gap="2" align="start">
        <Checkbox
          label="Override organization default"
          weight="regular"
          description={
            orgPrior
              ? `Organization default: ${priorSummary(orgPrior)}`
              : undefined
          }
          value={prior.override}
          setValue={(override) => setPrior({ ...prior, override })}
        />
        {prior.override ? (
          <Flex direction="column" gap="2" pl="5">
            <Checkbox
              label="Use a proper prior"
              weight="regular"
              value={prior.proper}
              setValue={(proper) => setPrior({ ...prior, proper })}
            />
            {prior.proper ? (
              <>
                <Flex align="center" gap="3" wrap="wrap">
                  <Text as="label" mb="0" htmlFor="metric-prior-mean">
                    Mean
                  </Text>
                  <Box width={HALF_WIDTH}>
                    <PriorNumberField
                      id="metric-prior-mean"
                      value={prior.mean}
                      setValue={(mean) => setPrior({ ...prior, mean })}
                    />
                  </Box>
                  <Text as="label" mb="0" htmlFor="metric-prior-stddev">
                    Standard deviation
                  </Text>
                  <Box width={HALF_WIDTH}>
                    <PriorNumberField
                      id="metric-prior-stddev"
                      value={prior.stddev}
                      setValue={(stddev) => setPrior({ ...prior, stddev })}
                    />
                  </Box>
                </Flex>
                {prior.stddev > 0 ? (
                  <Text size="sm" color="text-mid">
                    The average lift is {percentFormatter.format(prior.mean)},
                    with ~68% of lifts between{" "}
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
  );
}

export function CupedRow({
  override,
  setOverride,
  enabled,
  setEnabled,
  daysProps,
  unavailableReason,
}: {
  override: boolean;
  setOverride: (override: boolean) => void;
  enabled: boolean | undefined;
  setEnabled: (enabled: boolean) => void;
  daysProps: UseFormRegisterReturn;
  unavailableReason?: string | null;
}) {
  const changed = useUnsavedChanges();
  const { hasCommercialFeature } = useUser();
  const hasCuped = hasCommercialFeature("regression-adjustment");
  const orgCuped = useOrgCupedText();
  return (
    <SetupFieldRow
      label="CUPED"
      content="text"
      changed={changed(
        "regressionAdjustmentOverride",
        "regressionAdjustmentEnabled",
        "regressionAdjustmentDays",
      )}
    >
      {unavailableReason ? (
        <Muted>{unavailableReason}</Muted>
      ) : (
        <Flex direction="column" gap="2" align="start">
          <Checkbox
            label={
              <PremiumTooltip commercialFeature="regression-adjustment">
                Override organization default
              </PremiumTooltip>
            }
            weight="regular"
            description={`Organization default: ${orgCuped}`}
            value={override}
            setValue={setOverride}
            disabled={!hasCuped}
          />
          {override ? (
            <Flex direction="column" gap="2" pl="5">
              <Checkbox
                label="Apply CUPED to this metric"
                weight="regular"
                value={!!enabled}
                setValue={setEnabled}
                disabled={!hasCuped}
              />
              <Flex align="center" gap="3">
                <Text as="label" mb="0" htmlFor="metric-cuped-days">
                  Pre-exposure lookback
                </Text>
                <Box width={HALF_WIDTH}>
                  <TextField
                    id="metric-cuped-days"
                    type="number"
                    min="0"
                    append="days"
                    disabled={!hasCuped}
                    {...daysProps}
                  />
                </Box>
              </Flex>
            </Flex>
          ) : null}
        </Flex>
      )}
    </SetupFieldRow>
  );
}
