import { useFormContext } from "react-hook-form";
import { Box } from "@radix-ui/themes";
import {
  ContextualBanditAnalysisUnit,
  ContextualBanditExposureAttribution,
} from "shared/validators";
import Checkbox from "@/ui/Checkbox";
import HelperText from "@/ui/HelperText";
import RadioGroup from "@/ui/RadioGroup";

export default function ContextualBanditAnalysisUnitField({
  savedType,
}: {
  // The value on an existing bandit. Changing it only applies at the next refresh.
  savedType?: ContextualBanditAnalysisUnit["type"];
}) {
  const form = useFormContext();

  const analysisUnit = (form.watch("analysisUnit") ?? {
    type: "distinctIdentifier",
  }) as ContextualBanditAnalysisUnit;
  const perExposure = analysisUnit.type === "exposure";

  const refreshNote =
    savedType !== undefined && analysisUnit.type !== savedType;

  return (
    <Box>
      <Checkbox
        label="Treat every exposure as distinct"
        value={perExposure}
        setValue={(v) =>
          form.setValue(
            "analysisUnit",
            (v
              ? { type: "exposure", attribution: "mostRecentPreceding" }
              : {
                  type: "distinctIdentifier",
                }) satisfies ContextualBanditAnalysisUnit,
          )
        }
        description="By default only a unit's first exposure is used."
      />
      {analysisUnit.type === "exposure" ? (
        <Box mt="3" ml="6">
          <RadioGroup
            label="Metric attribution"
            value={analysisUnit.attribution}
            setValue={(v) =>
              form.setValue("analysisUnit", {
                type: "exposure",
                attribution: v as ContextualBanditExposureAttribution,
              } satisfies ContextualBanditAnalysisUnit)
            }
            options={[
              {
                value:
                  "mostRecentPreceding" satisfies ContextualBanditExposureAttribution,
                label: "Most recent exposure",
                description:
                  "Credits each event to the single exposure that most recently precedes it.",
              },
              {
                value:
                  "allPreceding" satisfies ContextualBanditExposureAttribution,
                label: "All exposures in the window",
                description:
                  "Exposures include any metric events within the conversion window, even if another exposure happened first.   Events may be attributed to multiple exposures.",
              },
            ]}
          />
        </Box>
      ) : null}
      {perExposure || refreshNote ? (
        <HelperText status="info" size="sm" mt="3">
          {perExposure ? (
            <Box mb={refreshNote ? "2" : undefined}>
              Returning units get the same variation until the weights update,
              so their exposures are not independent. Consider a very short
              update cadence.
            </Box>
          ) : null}
          {refreshNote ? (
            <Box>Changes take effect on the next refresh.</Box>
          ) : null}
        </HelperText>
      ) : null}
    </Box>
  );
}
