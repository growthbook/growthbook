import { useFormContext } from "react-hook-form";
import { Box } from "@radix-ui/themes";
import {
  ContextualBanditExposureAttribution,
  ContextualBanditExposureModel,
} from "shared/validators";
import Checkbox from "@/ui/Checkbox";
import HelperText from "@/ui/HelperText";
import RadioGroup from "@/ui/RadioGroup";

export default function ContextualBanditExposureModelField({
  showRefreshNote = false,
}: {
  showRefreshNote?: boolean;
}) {
  const form = useFormContext();

  const exposureModel = (form.watch("exposureModel") ??
    "firstExposure") as ContextualBanditExposureModel;
  const perExposure = exposureModel === "eachExposure";
  const exposureAttribution = (form.watch("exposureAttribution") ??
    "mostRecentPreceding") as ContextualBanditExposureAttribution;

  return (
    <Box>
      <Checkbox
        label="Treat every exposure as a distinct session"
        value={perExposure}
        setValue={(v) =>
          form.setValue(
            "exposureModel",
            v
              ? ("eachExposure" satisfies ContextualBanditExposureModel)
              : ("firstExposure" satisfies ContextualBanditExposureModel),
          )
        }
        description="Enable this to treat every assignment row as its own exposure, rather than using only a unit's first exposure."
      />
      {perExposure ? (
        <Box mt="3" ml="6">
          <RadioGroup
            label="Metric attribution"
            value={exposureAttribution}
            setValue={(v) =>
              form.setValue(
                "exposureAttribution",
                v as ContextualBanditExposureAttribution,
              )
            }
            options={[
              {
                value:
                  "mostRecentPreceding" satisfies ContextualBanditExposureAttribution,
                label: "Most recent exposure",
                description:
                  "Each metric event is attributed to the exposure that most recently precedes it.",
              },
              {
                value:
                  "allPreceding" satisfies ContextualBanditExposureAttribution,
                label: "All preceding exposures in the window",
                description:
                  "Each metric event credits every exposure that precedes it within the conversion window. One event can count toward several exposures, so conversions are double-counted.",
              },
            ]}
          />
        </Box>
      ) : null}
      {showRefreshNote ? (
        <HelperText status="info" size="sm" mt="3">
          Changes take effect on the next refresh.
        </HelperText>
      ) : null}
    </Box>
  );
}
