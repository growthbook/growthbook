import { useId, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  getHoldoutSizesError,
  HoldoutSizes,
  holdoutSizesToPhase,
} from "shared/util";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import HelperText from "@/ui/HelperText";
import LabelWithHelp from "@/ui/LabelWithHelp";
import { coverageToPercent, typedPercentToCoverage } from "@/services/utils";
import HoldoutTrafficBreakdown from "./HoldoutTrafficBreakdown";

export default function HoldoutSizeFields({
  sizes,
  onChange,
  locked = false,
}: {
  sizes: HoldoutSizes;
  onChange: (sizes: HoldoutSizes) => void;
  locked?: boolean;
}) {
  const id = useId();
  // A cleared input stays empty while the size it stood for reads as 0.
  const [blank, setBlank] = useState<ReadonlySet<keyof HoldoutSizes>>(
    new Set(),
  );

  const error = locked ? null : getHoldoutSizesError(sizes);

  const fields: {
    key: keyof HoldoutSizes;
    label: string;
    helpText: string;
  }[] = [
    {
      key: "holdoutSize",
      label: "Holdout size",
      helpText:
        "Percent of traffic held back from new Feature Flags and experiments.",
    },
    {
      key: "measurementSize",
      label: "Measurement group size",
      helpText:
        "Percent of traffic used for the measurement group. More traffic only slightly increases precision while increasing SQL warehouse usage.",
    },
  ];

  return (
    <Flex direction="column" gap="3">
      {fields.map(({ key, label, helpText }) => (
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
              invalid={!!error?.fields.includes(key)}
              value={blank.has(key) ? "" : coverageToPercent(sizes[key])}
              onChange={(e) => {
                const typed = typedPercentToCoverage(e.target.value);
                setBlank((prev) => {
                  const next = new Set(prev);
                  if (isNaN(typed)) next.add(key);
                  else next.delete(key);
                  return next;
                });
                const size = isNaN(typed) ? 0 : Math.max(typed, 0);
                onChange({ ...sizes, [key]: size });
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
        <Flex direction="column" gap="1">
          <Text color="text-mid" weight="semibold">
            Traffic breakdown
          </Text>
          <HoldoutTrafficBreakdown
            phase={holdoutSizesToPhase(sizes)}
            color="text-mid"
          />
        </Flex>
      )}
      {error && (
        <Box id={`${id}-error`}>
          <HelperText status="error">{error.message}</HelperText>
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
