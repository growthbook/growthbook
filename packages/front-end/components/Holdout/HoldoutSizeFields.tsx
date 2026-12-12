import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  getHoldoutSizes,
  HoldoutSizes,
  holdoutSizesToPhase,
  MAX_HOLDOUT_SIZE,
} from "shared/util";
import Text from "@/ui/Text";
import Field from "@/components/Forms/Field";
import variationInputStyles from "@/components/Features/VariationsInput.module.scss";
import {
  coverageToPercent,
  decimalToPercent,
  typedPercentToCoverage,
} from "@/services/utils";

export default function HoldoutSizeFields({
  phase,
  onChange,
  running = false,
}: {
  phase: { coverage: number; variationWeights?: number[] };
  onChange: (phase: ReturnType<typeof holdoutSizesToPhase>) => void;
  running?: boolean;
}) {
  const sizes = getHoldoutSizes(phase);
  // A cleared input stays empty while the size it stood for reads as 0.
  const [blank, setBlank] = useState<keyof HoldoutSizes | null>(null);

  const fields: {
    key: keyof HoldoutSizes;
    label: string;
    helpText: string;
    max: number;
  }[] = [
    {
      key: "holdoutSize",
      label: "Holdout size",
      helpText:
        "Percent of traffic held back from new features and experiments.",
      max: Math.min(MAX_HOLDOUT_SIZE, 1 - sizes.measurementSize),
    },
    {
      key: "measurementSize",
      label: "Measurement group size",
      helpText:
        "Percent of traffic outside the holdout that is compared against it. A larger group adds some precision but sends more tracking events.",
      max: 1 - sizes.holdoutSize,
    },
  ];

  return (
    <Flex direction="column" gap="3">
      {fields.map(({ key, label, helpText, max }) => (
        <div key={key}>
          <Text as="label" weight="medium" mb="1">
            {label}
          </Text>
          <Text as="div" color="text-mid" mb="2">
            {helpText}
          </Text>
          <Box
            position="relative"
            width="95px"
            className={`${variationInputStyles.percentInputWrapMd} ${variationInputStyles.hideArrows}`}
          >
            <Field
              size="md"
              value={blank === key ? "" : coverageToPercent(sizes[key])}
              onChange={(e) => {
                const typed = typedPercentToCoverage(e.target.value);
                setBlank(isNaN(typed) ? key : null);
                const size = isNaN(typed)
                  ? 0
                  : Math.min(Math.max(typed, 0), max);
                onChange(holdoutSizesToPhase({ ...sizes, [key]: size }));
              }}
              type="number"
              min={0}
              max={decimalToPercent(max)}
              step="any"
            />
            <span>%</span>
          </Box>
        </div>
      ))}
      {running && (
        <Text as="div" color="text-mid">
          Changing either size on a running holdout re-assigns some users in the
          measurement group.
        </Text>
      )}
    </Flex>
  );
}
