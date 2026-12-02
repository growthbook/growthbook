import { Box, Flex } from "@radix-ui/themes";
import { FeatureInterface } from "shared/types/feature";
import FeatureValueField from "@/components/Features/FeatureValueField";
import { ValueDiffProvider } from "@/components/Features/ValueDiffContext";
import { FIVE_LINES_HEIGHT } from "@/components/Forms/CodeTextArea";
import Text from "@/ui/Text";
import VariationNumber from "@/ui/VariationNumber";
import { variationLabel } from "./variationValues";

/** Each variation's value for a flag, stacked under its number and name. */
export default function FlagValuesFields({
  feature,
  variations,
  values,
  setValue,
  sparse,
  setSparse,
  sparseStartsFull,
  configBackingOptionKeys,
}: {
  feature: FeatureInterface;
  variations: { id: string; name: string; index: number }[];
  values: Record<string, string>;
  setValue: (variationId: string, value: string) => void;
  sparse: boolean;
  // Offers the sparse switch in every editor. One setting covers them all, so
  // it rewrites every value.
  setSparse?: (sparse: boolean) => void;
  // Sparse values open showing the full value, for ones being created.
  sparseStartsFull?: boolean;
  configBackingOptionKeys?: string[];
}) {
  const configBacked = !!configBackingOptionKeys;
  return (
    <ValueDiffProvider>
      <Flex direction="column" gap="4">
        {variations.map((v) => (
          <Box key={v.id} id={`flag-values-${v.id}`}>
            <FeatureValueField
              // On the same row as the constant picker.
              label={
                <Flex as="span" align="center" gap="2">
                  <VariationNumber number={v.index} />
                  <Text weight="medium">{variationLabel(v)}</Text>
                </Flex>
              }
              id={`flag-values-${feature.id}-${v.id}`}
              value={values[v.id] ?? ""}
              setValue={(next) => setValue(v.id, next)}
              valueType={feature.valueType}
              feature={feature}
              renderJSONInline
              codeInputDefaultHeight={FIVE_LINES_HEIGHT}
              sparse={sparse}
              setSparse={setSparse}
              sparseStartsFull={sparseStartsFull}
              allowConfigBacking={configBacked}
              configBackingOptionKeys={configBackingOptionKeys}
              configBackingShowPatch={configBacked}
              lockConfigBacking={configBacked}
            />
          </Box>
        ))}
      </Flex>
    </ValueDiffProvider>
  );
}
