import { Flex } from "@radix-ui/themes";
import { MAX_PRECOMPUTED_UNIT_DIMENSIONS } from "shared/constants";
import MultiSelectField from "@/ui/MultiSelectField";
import Checkbox from "@/ui/Checkbox";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";

export type PrecomputedUnitDimensionsChange = {
  overridePrecomputedUnitDimensions?: boolean;
  precomputedUnitDimensionIds?: string[];
};

type Option = { label: string; value: string; tooltip?: string };

export default function PrecomputedUnitDimensionsField({
  override,
  dimensionIds,
  options,
  datasourceDimensions,
  onChange,
  disabled,
}: {
  override: boolean;
  dimensionIds: string[];
  options: Option[];
  // What the Data Source pre-computes for this experiment
  datasourceDimensions: { id: string; name: string }[];
  onChange: (changes: PrecomputedUnitDimensionsChange) => void;
  disabled?: boolean;
}) {
  const limitReached = dimensionIds.length >= MAX_PRECOMPUTED_UNIT_DIMENSIONS;
  return (
    <Flex direction="column" gap="2">
      <Checkbox
        label="Override Data Source dimensions"
        weight="regular"
        value={override}
        disabled={disabled}
        setValue={(value) =>
          onChange({
            overridePrecomputedUnitDimensions: value,
            // Starts from the Data Source's, so turning it on changes nothing
            ...(value
              ? {
                  precomputedUnitDimensionIds: datasourceDimensions.map(
                    (d) => d.id,
                  ),
                }
              : {}),
          })
        }
      />
      <Flex direction="column" pl="5">
        {override ? (
          <MultiSelectField
            aria-label="Unit dimensions"
            value={dimensionIds}
            options={options.map((option) => ({
              ...option,
              tooltip:
                limitReached && !dimensionIds.includes(option.value)
                  ? `You can select up to ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} unit dimensions.`
                  : option.tooltip,
            }))}
            isOptionDisabled={(option) =>
              "value" in option &&
              limitReached &&
              !dimensionIds.includes(option.value)
            }
            onChange={(value) =>
              onChange({
                precomputedUnitDimensionIds: value.slice(
                  0,
                  MAX_PRECOMPUTED_UNIT_DIMENSIONS,
                ),
              })
            }
            disabled={disabled}
          />
        ) : datasourceDimensions.length ? (
          datasourceDimensions.map((d) => (
            <TruncatedText key={d.id} text={d.name} color="text-mid" />
          ))
        ) : (
          <Text color="text-mid">None pre-computed by the Data Source</Text>
        )}
      </Flex>
    </Flex>
  );
}
