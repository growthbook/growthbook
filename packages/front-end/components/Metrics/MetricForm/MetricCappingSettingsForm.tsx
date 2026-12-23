import { useEffect, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { CappingType } from "shared/types/fact-table";
import SelectField from "@/components/Forms/SelectField";
import Field from "@/components/Forms/Field";
import Checkbox from "@/ui/Checkbox";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import { Select, SelectItem } from "@/ui/Select";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import {
  HALF_WIDTH,
  FIELD_WIDTH,
} from "@/components/FactTables/MetricEditor/cardLayout";

type CappingMode = "" | "absolute" | "percentile";
// A select option can't have an empty value.
const NO_CAP = "none";

type TailSettings = {
  type?: CappingType;
  value?: number;
  ignoreZeros?: boolean;
} | null;

function getCappingMode(cappingSettings: { type?: CappingType }): CappingMode {
  if (cappingSettings?.type === "percentile") {
    return "percentile";
  }
  if (cappingSettings?.type === "absolute") {
    return "absolute";
  }
  return "";
}

/** Legacy metrics: upper-tail capping only (SQL / Mixpanel upper bound). */
function LegacyMetricCappingSettingsFormContent({
  form,
  datasourceType,
}: {
  form: {
    watch: (path: string) => unknown;
    setValue: (path: string, value: unknown) => void;
  };
  datasourceType?: string;
}) {
  const cappingSettings = form.watch("cappingSettings") as
    | { type?: CappingType; value?: number; ignoreZeros?: boolean }
    | undefined;
  const type = cappingSettings?.type;
  const mode: CappingMode =
    type === "percentile"
      ? "percentile"
      : type === "absolute"
        ? "absolute"
        : "";

  const cappingOptions = [
    { value: "", label: "No" },
    { value: "absolute", label: "Absolute capping" },
    ...(datasourceType !== "mixpanel"
      ? [{ value: "percentile", label: "Percentile capping" }]
      : []),
  ];

  const upperValue = cappingSettings?.value;
  const upperHasValue = upperValue !== undefined && Number.isFinite(upperValue);

  const [upperFocused, setUpperFocused] = useState(false);
  const [upperDraft, setUpperDraft] = useState("");

  useEffect(() => {
    setUpperFocused(false);
    setUpperDraft("");
  }, [mode]);

  const setCappingMode = (m: CappingMode) => {
    if (!m) {
      form.setValue("cappingSettings.type", "");
      form.setValue("cappingSettings.value", 0);
      form.setValue("cappingSettings.ignoreZeros", false);
      return;
    }
    if (m === "absolute") {
      form.setValue("cappingSettings.type", "absolute");
      form.setValue("cappingSettings.value", undefined);
      form.setValue("cappingSettings.ignoreZeros", false);
      return;
    }
    form.setValue("cappingSettings.type", "percentile");
    form.setValue("cappingSettings.value", undefined);
    form.setValue("cappingSettings.ignoreZeros", false);
  };

  const flushUpperInput = (raw: string) => {
    const trimmed = raw.trim();
    form.setValue(
      "cappingSettings.value",
      trimmed === "" ? undefined : Number(trimmed),
    );
  };

  const upperDisplayValue = upperFocused
    ? upperDraft
    : upperHasValue
      ? String(upperValue)
      : "";

  return (
    <div className="form-group">
      <SelectField
        label="Cap user values"
        value={mode}
        onChange={(v: CappingMode) => {
          setCappingMode(v);
        }}
        sort={false}
        options={cappingOptions}
        helpText="Winsorization: limit how extreme aggregated user values can be on the high end, which can reduce variance. Does not apply to binomial metrics."
      />
      <div
        style={{
          display: mode ? "block" : "none",
        }}
        className="appbox p-3 bg-light"
      >
        {mode ? (
          <>
            <Field
              label={
                mode === "absolute" ? "Max value per user" : "Percentile value"
              }
              type="number"
              step="any"
              min="0"
              max={mode === "percentile" ? "1" : undefined}
              placeholder="None"
              value={upperDisplayValue}
              onFocus={() => {
                setUpperFocused(true);
                setUpperDraft(upperHasValue ? String(upperValue) : "");
              }}
              onBlur={(e) => {
                flushUpperInput(e.target.value);
                setUpperFocused(false);
              }}
              onChange={(e) => {
                setUpperDraft(e.target.value);
                flushUpperInput(e.target.value);
              }}
              helpText={
                mode === "absolute"
                  ? "Maximum aggregated value per user"
                  : "All aggregated user values will be capped at this percentile (e.g. 0.99 = 99th percentile). Enter a number between 0 and 0.99999"
              }
            />
            {mode === "percentile" && upperHasValue ? (
              <Checkbox
                label="Ignore zero values in percentile calculation"
                value={cappingSettings?.ignoreZeros ?? false}
                setValue={(v) => {
                  form.setValue("cappingSettings.ignoreZeros", v);
                }}
                id="cappingIgnoreZeros"
              />
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

// Ratio metrics cap the numerator and denominator independently, never the ratio.
function getTailValueHelpText({
  isLower,
  isRatio,
  cappingType,
}: {
  isLower: boolean;
  isRatio: boolean;
  cappingType: "absolute" | "percentile";
}): string {
  if (cappingType === "absolute") {
    if (isLower) {
      return isRatio
        ? "Same floor for each user's aggregated numerator and denominator. Must be less than the ceiling when both use absolute capping. Does not cap the ratio."
        : "Values below this are raised to this floor. Must be less than the ceiling when both use absolute capping.";
    }
    return isRatio
      ? "Same maximum for each user's aggregated numerator and denominator. Does not cap the ratio."
      : "Maximum aggregated value per user.";
  }
  if (isLower) {
    return isRatio
      ? "Quantile for the floor (e.g. 0.05), computed separately for the numerator and the denominator. Must be less than the upper percentile when both use percentile capping."
      : "Quantile for the floor (e.g. 0.05). Must be less than the upper percentile when both use percentile capping.";
  }
  return isRatio
    ? "Quantile for the ceiling (e.g. 0.99), computed separately for the numerator and the denominator."
    : "Quantile for the ceiling (e.g. 0.99).";
}

/**
 * A single independent capping tail (upper or lower) for Fact Metrics. Each
 * tail has its own type selector and value, writing to its own settings object
 * so the two tails can use different types (e.g. absolute-0 floor + percentile
 * ceiling).
 */
export function FactCappingTailEditor({
  form,
  path,
  isLower,
  metricType,
  datasourceType,
  idSuffix,
}: {
  form: {
    watch: (path: string) => unknown;
    setValue: (path: string, value: unknown) => void;
  };
  /** Form path of this tail's settings object. */
  path: "cappingSettings" | "lowerCappingSettings";
  isLower: boolean;
  metricType: string;
  datasourceType?: string;
  idSuffix: string;
}) {
  const settings = form.watch(path) as TailSettings;
  const mode = getCappingMode(settings ?? {});
  const changed = useUnsavedChanges();

  const cappingOptions = [
    { value: "", label: "No" },
    { value: "absolute", label: "Absolute capping" },
    ...(datasourceType !== "mixpanel"
      ? [{ value: "percentile", label: "Percentile capping" }]
      : []),
  ];

  const rawValue = settings?.value;
  const hasValue =
    rawValue !== undefined && rawValue !== null && Number.isFinite(rawValue);

  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState("");
  useEffect(() => {
    setFocused(false);
    setDraft("");
  }, [mode]);

  // Disabling a tail: the lower tail is an optional object (null = no cap); the
  // upper tail is always present, so reset it to an empty/no-cap object.
  const clearTail = () => {
    if (isLower) {
      form.setValue(path, null);
    } else {
      form.setValue(path, { type: "", value: 0, ignoreZeros: false });
    }
  };

  const writeTail = (m: CappingMode, n: number | undefined) => {
    form.setValue(path, {
      type: m,
      value: n,
      // ignoreZeros only applies to percentile capping; absolute tails always
      // keep zeros so a stale flag doesn't linger after switching modes.
      ignoreZeros:
        m === "percentile" ? (settings?.ignoreZeros ?? false) : false,
    });
  };

  const setCappingMode = (m: CappingMode) => {
    if (!m) {
      clearTail();
      return;
    }
    // Start a newly-enabled tail with no value ("None"); the user then enters a
    // value. Submit validation rejects a selected mode left without a value.
    writeTail(m, undefined);
  };

  const flushInput = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === "") {
      writeTail(mode, undefined);
      return;
    }
    const n = Number(trimmed);
    if (Number.isNaN(n)) {
      writeTail(mode, undefined);
      return;
    }
    writeTail(mode, n);
  };

  const displayValue = focused ? draft : hasValue ? String(rawValue) : "";

  const label = isLower
    ? mode === "absolute"
      ? "Lower tail (floor)"
      : "Lower tail (floor percentile)"
    : mode === "absolute"
      ? "Upper tail (ceiling)"
      : "Upper tail (ceiling percentile)";

  const valueHelpText = getTailValueHelpText({
    isLower,
    isRatio: metricType === "ratio",
    cappingType: mode === "absolute" ? "absolute" : "percentile",
  });

  const selectHelpText = isLower
    ? "Lower-tail winsorization: raise extreme low aggregated user values."
    : "Upper-tail winsorization: limit extreme high aggregated user values.";

  const rowLabel = isLower ? "Cap low values" : "Cap high values";

  return (
    <SetupFieldRow
      label={rowLabel}
      tooltip={selectHelpText}
      content="field"
      changed={changed(path)}
    >
      <Flex direction="column" gap="1">
        <Flex align="center" gap="3" wrap="wrap">
          <Box width={FIELD_WIDTH}>
            <Select
              aria-label={rowLabel}
              value={mode || NO_CAP}
              setValue={(v) =>
                setCappingMode(v === NO_CAP ? "" : (v as CappingMode))
              }
            >
              {cappingOptions.map((o) => (
                <SelectItem key={o.value} value={o.value || NO_CAP}>
                  {o.label}
                </SelectItem>
              ))}
            </Select>
          </Box>
          {mode ? (
            <Box width={HALF_WIDTH}>
              <TextField
                aria-label={label}
                type="number"
                step="any"
                // Lower absolute floors may be zero or negative, so no min there.
                min={mode === "percentile" ? "0" : isLower ? undefined : "0"}
                max={mode === "percentile" ? "1" : undefined}
                placeholder="None"
                value={displayValue}
                onFocus={() => {
                  setFocused(true);
                  setDraft(hasValue ? String(rawValue) : "");
                }}
                onBlur={(e) => {
                  flushInput(e.target.value);
                  setFocused(false);
                }}
                onChange={(e) => {
                  setDraft(e.target.value);
                  flushInput(e.target.value);
                }}
              />
            </Box>
          ) : null}
          {mode === "percentile" ? (
            <Checkbox
              label="Ignore zeros"
              weight="regular"
              value={settings?.ignoreZeros ?? false}
              setValue={(v) => {
                form.setValue(path, {
                  type: settings?.type ?? mode,
                  value: settings?.value,
                  ignoreZeros: v,
                });
              }}
              id={`cappingIgnoreZeros${idSuffix}`}
            />
          ) : null}
        </Flex>
        {mode ? (
          <Text size="sm" color="text-mid">
            {valueHelpText}
          </Text>
        ) : null}
      </Flex>
    </SetupFieldRow>
  );
}

/** Fact metrics: independent upper- and lower-tail capping (SQL warehouses only). */
function FactMetricCappingSettingsFormContent({
  form,
  datasourceType,
  metricType,
}: {
  form: {
    watch: (path: string) => unknown;
    getValues: (path: string) => unknown;
    setValue: (path: string, value: unknown) => void;
  };
  datasourceType?: string;
  metricType: string;
}) {
  return (
    <>
      <FactCappingTailEditor
        form={form}
        path="cappingSettings"
        isLower={false}
        metricType={metricType}
        datasourceType={datasourceType}
        idSuffix="Upper"
      />
      <FactCappingTailEditor
        form={form}
        path="lowerCappingSettings"
        isLower={true}
        metricType={metricType}
        datasourceType={datasourceType}
        idSuffix="Lower"
      />
    </>
  );
}

export function MetricCappingSettingsForm({
  form,
  metricType,
  datasourceType,
  /** Lower-tail winsorization is supported for Fact Metrics (SQL) only, not Legacy or Mixpanel. */
  allowLowerTailCapping = false,
}: {
  form: {
    watch: (path: string) => unknown;
    getValues?: (path: string) => unknown;
    setValue: (path: string, value: unknown) => void;
  };
  metricType: string;
  datasourceType?: string;
  allowLowerTailCapping?: boolean;
}) {
  if (allowLowerTailCapping) {
    return (
      <FactMetricCappingSettingsFormContent
        form={
          form as {
            watch: (path: string) => unknown;
            getValues: (path: string) => unknown;
            setValue: (path: string, value: unknown) => void;
          }
        }
        metricType={metricType}
        datasourceType={datasourceType}
      />
    );
  }
  return (
    <LegacyMetricCappingSettingsFormContent
      form={form}
      datasourceType={datasourceType}
    />
  );
}
