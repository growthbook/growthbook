import { useFormContext } from "react-hook-form";
import { Box } from "@radix-ui/themes";
import {
  ContextualBanditExposureAttribution,
  ContextualBanditExposureModel,
} from "shared/validators";
import RadioGroup from "@/ui/RadioGroup";
import Switch from "@/ui/Switch";
import Text from "@/ui/Text";

export default function ContextualBanditExposureModelField() {
  const form = useFormContext();

  const exposureModel = (form.watch("exposureModel") ??
    "firstExposure") as ContextualBanditExposureModel;
  const perExposure = exposureModel === "eachExposure";
  const exposureAttribution = (form.watch("exposureAttribution") ??
    "mostRecentPreceding") as ContextualBanditExposureAttribution;

  return (
    <Box>
      <Switch
        label="Treat every exposure as a distinct session"
        value={perExposure}
        onChange={(v) =>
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
        <Box mt="3">
          <Box mb="1">
            <Text weight="semibold" size="md">
              Metric attribution
            </Text>
          </Box>
          <RadioGroup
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
                  "Each metric event credits every exposure that precedes it within the conversion window.",
              },
            ]}
          />
        </Box>
      ) : null}
    </Box>
  );
}
