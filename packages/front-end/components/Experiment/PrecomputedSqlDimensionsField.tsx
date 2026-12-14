import { Flex } from "@radix-ui/themes";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import isEqual from "lodash/isEqual";
import { MAX_PRECOMPUTED_UNIT_DIMENSIONS } from "shared/constants";
import MultiSelectField from "@/ui/MultiSelectField";
import Checkbox from "@/ui/Checkbox";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import { DIMENSION_CONFIG_FLAG } from "@/services/datasources";

type PrecomputedSqlDimensionsChange = {
  overridePrecomputedUnitDimensions?: boolean;
  precomputedUnitDimensionIds?: string[];
};

type Option = { label: string; value: string; tooltip?: string };

export default function PrecomputedSqlDimensionsField({
  override,
  dimensionIds,
  options,
  datasourceDimensions,
  onChange,
  disabled,
  orgPrecomputeOff,
}: {
  override: boolean;
  dimensionIds: string[];
  options: Option[];
  // What the Data Source pre-computes for this experiment
  datasourceDimensions: { id: string; name: string }[];
  onChange: (changes: PrecomputedSqlDimensionsChange) => void;
  disabled?: boolean;
  orgPrecomputeOff?: boolean;
}) {
  // Without the Dimensions page there are no Data Source defaults to override
  const canSetDatasourceDimensions = useFeatureIsOn(DIMENSION_CONFIG_FLAG);
  const selectedIds = override
    ? dimensionIds
    : datasourceDimensions.map((d) => d.id);
  const limitReached = selectedIds.length >= MAX_PRECOMPUTED_UNIT_DIMENSIONS;
  const picker = (
    onSelect: (value: string[]) => PrecomputedSqlDimensionsChange,
  ) => (
    <MultiSelectField
      aria-label="Pre-computed SQL dimensions"
      value={selectedIds}
      options={options.map((option) => ({
        ...option,
        tooltip:
          limitReached && !selectedIds.includes(option.value)
            ? `You can select up to ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} SQL dimensions.`
            : option.tooltip,
      }))}
      isOptionDisabled={(option) =>
        "value" in option && limitReached && !selectedIds.includes(option.value)
      }
      onChange={(value) =>
        onChange(onSelect(value.slice(0, MAX_PRECOMPUTED_UNIT_DIMENSIONS)))
      }
      disabled={disabled}
    />
  );

  if (!canSetDatasourceDimensions) {
    // With no checkbox, any list other than the Data Source's is an override,
    // an empty one included.
    const datasourceIds = datasourceDimensions.map((d) => d.id);
    return picker((value) => ({
      overridePrecomputedUnitDimensions: !isEqual(
        [...value].sort(),
        [...datasourceIds].sort(),
      ),
      precomputedUnitDimensionIds: value,
    }));
  }

  return (
    <Flex direction="column" gap="2">
      <Checkbox
        label="Override the Data Source's SQL dimensions"
        weight="regular"
        value={override}
        disabled={disabled}
        setValue={(value) =>
          onChange({
            overridePrecomputedUnitDimensions: value,
            // The override starts from the Data Source's list, so turning it
            // on changes nothing by itself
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
          picker((value) => ({ precomputedUnitDimensionIds: value }))
        ) : datasourceDimensions.length ? (
          datasourceDimensions.map((d) => (
            <TruncatedText key={d.id} text={d.name} color="text-mid" />
          ))
        ) : (
          <Text color="text-mid">
            {orgPrecomputeOff
              ? "Pre-computed dimensions are off in Organization Settings"
              : "None pre-computed by the Data Source"}
          </Text>
        )}
      </Flex>
    </Flex>
  );
}
