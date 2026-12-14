import { useId, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  getHoldoutSizes,
  getHoldoutSizesError,
  HoldoutSizes,
  holdoutSizesToPhase,
  MAX_HOLDOUT_SIZE,
} from "shared/util";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import HelperText from "@/ui/HelperText";
import LabelWithHelp from "@/ui/LabelWithHelp";
import { coverageToPercent, typedPercentToCoverage } from "@/services/utils";

export default function HoldoutSizeFields({
  phase,
  onChange,
  locked = false,
}: {
  phase: { coverage: number; variationWeights?: number[] };
  onChange: (phase: ReturnType<typeof holdoutSizesToPhase>) => void;
  locked?: boolean;
}) {
  const id = useId();
  const sizes = getHoldoutSizes(phase);
  // A cleared input stays empty while the size it stood for reads as 0.
  const [blank, setBlank] = useState<keyof HoldoutSizes | null>(null);

  const error = locked ? null : getHoldoutSizesError(sizes);
  const holdoutTooLarge = sizes.holdoutSize > MAX_HOLDOUT_SIZE;
  const measurementEmpty = !(sizes.measurementSize > 0);
  // Neither alone is wrong when the two only add up to too much.
  const bothInvalid = !holdoutTooLarge && !measurementEmpty;

  const fields: {
    key: keyof HoldoutSizes;
    label: string;
    helpText: string;
    invalid: boolean;
  }[] = [
    {
      key: "holdoutSize",
      label: "Holdout size",
      helpText:
        "Percent of traffic held back from new Feature Flags and experiments.",
      invalid: holdoutTooLarge || bothInvalid,
    },
    {
      key: "measurementSize",
      label: "Measurement group size",
      helpText:
        "Percent of traffic used for the measurement group. More traffic only slightly increases precision while increasing SQL warehouse usage.",
      invalid: measurementEmpty || bothInvalid,
    },
  ];

  return (
    <Flex direction="column" gap="3">
      {fields.map(({ key, label, helpText, invalid }) => (
        <Flex key={key} direction="column" gap="1">
          <LabelWithHelp
            label={
              <Text as="label" htmlFor={`${id}-${key}`} weight="medium" mb="0">
                {label}
              </Text>
            }
            help={helpText}
          />
          <Box width="95px">
            <TextField
              id={`${id}-${key}`}
              aria-describedby={error ? `${id}-error` : undefined}
              invalid={!!error && invalid}
              value={blank === key ? "" : coverageToPercent(sizes[key])}
              onChange={(e) => {
                const typed = typedPercentToCoverage(e.target.value);
                setBlank(isNaN(typed) ? key : null);
                const size = isNaN(typed) ? 0 : Math.max(typed, 0);
                onChange(holdoutSizesToPhase({ ...sizes, [key]: size }));
              }}
              type="number"
              min={0}
              step="any"
              append="%"
              disabled={locked}
            />
          </Box>
        </Flex>
      ))}
      {!error && (
        <Text as="div" color="text-mid">
          <Text as="span" weight="semibold">
            Traffic breakdown:
          </Text>{" "}
          {coverageToPercent(sizes.holdoutSize)}% in holdout,{" "}
          {coverageToPercent(1 - sizes.holdoutSize)}% not in holdout (
          {coverageToPercent(sizes.measurementSize)}% used for measurement,{" "}
          {coverageToPercent(1 - sizes.holdoutSize - sizes.measurementSize)}%
          ignored)
        </Text>
      )}
      {error && (
        <Box id={`${id}-error`}>
          <HelperText status="error">{error}</HelperText>
        </Box>
      )}
      {locked && (
        <Text as="div" color="text-mid">
          Sizes cannot change after a holdout has started.
        </Text>
      )}
    </Flex>
  );
}
