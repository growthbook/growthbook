import { Box, Flex } from "@radix-ui/themes";
import { UseFormReturn } from "react-hook-form";
import { MetricWindowSettings } from "shared/types/fact-table";
import { CreateFactMetricFormProps } from "@/services/metrics";
import { Select, SelectItem } from "@/ui/Select";
import TextField from "@/ui/TextField";
import Text from "@/ui/Text";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import { HALF_WIDTH, Muted, TIME_UNITS, WIDE_FIELD_WIDTH } from "./cardLayout";

const NONE = "none";

const WINDOW_LABELS = {
  conversion: "Conversion window",
  lookback: "Lookback window",
};

export default function MetricWindowRow({
  form,
  canEdit,
}: {
  form: UseFormReturn<CreateFactMetricFormProps>;
  canEdit: boolean;
}) {
  const windowSettings = form.watch("windowSettings");
  const type = windowSettings.type;
  const changed = useUnsavedChanges();

  if (!canEdit) {
    return (
      <SetupFieldRow label="Metric window" content="text">
        {type ? (
          <Text>
            {WINDOW_LABELS[type]}
            <Muted>
              {" "}
              · {windowSettings.windowValue} {windowSettings.windowUnit}
            </Muted>
          </Text>
        ) : (
          <Muted>None</Muted>
        )}
      </SetupFieldRow>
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
        <Box id="metric-window" width={WIDE_FIELD_WIDTH}>
          <Select
            aria-label="Metric window"
            value={type || NONE}
            setValue={(v) =>
              form.setValue(
                "windowSettings.type",
                v === NONE ? "" : (v as "conversion" | "lookback"),
              )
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
                {...form.register("windowSettings.windowValue", {
                  valueAsNumber: true,
                })}
              />
            </Box>
            <Box width={HALF_WIDTH}>
              <Select
                aria-label="Window unit"
                value={windowSettings.windowUnit}
                setValue={(v) =>
                  form.setValue(
                    "windowSettings.windowUnit",
                    v as MetricWindowSettings["windowUnit"],
                  )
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
        ) : null}
      </Flex>
    </SetupFieldRow>
  );
}
