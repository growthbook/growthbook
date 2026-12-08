import { Flex } from "@radix-ui/themes";
import { MAX_PRECOMPUTED_UNIT_DIMENSIONS } from "shared/constants";
import MultiSelectField from "@/ui/MultiSelectField";
import Switch from "@/ui/Switch";
import Text from "@/ui/Text";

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
      <Switch
        label="Override Data Source dimensions"
        value={override}
        disabled={disabled}
        onChange={(value) =>
          onChange({
            overridePrecomputedUnitDimensions: value,
            // Starts from the Data Source's, so turning it on changes nothing
            ...(value && !dimensionIds.length
              ? {
                  precomputedUnitDimensionIds: datasourceDimensions.map(
                    (d) => d.id,
                  ),
                }
              : {}),
          })
        }
      />
      {override ? (
        <MultiSelectField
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
      ) : (
        <Text color="text-mid">
          {datasourceDimensions.length
            ? datasourceDimensions.map((d) => d.name).join(", ")
            : "None pre-computed by the Data Source"}
        </Text>
      )}
    </Flex>
  );
}
