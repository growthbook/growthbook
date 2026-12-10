import { FC } from "react";
import { FeatureValueType } from "shared/types/feature";
import { Flex } from "@radix-ui/themes";
import { PiInfo } from "react-icons/pi";
import { useUser } from "@/services/UserContext";
import SelectField, { isSingleValue } from "@/components/Forms/SelectField";
import Tooltip from "@/ui/Tooltip";
import PaidFeatureBadge from "@/components/GetStarted/PaidFeatureBadge";

// UI authoring type. "config" is a special, enterprise-gated class of JSON —
// stored as valueType "json" backed by a config, not a runtime value type.
export type FeatureAuthoringType = FeatureValueType | "config";

const ValueTypeField: FC<{
  onChange: (v: FeatureAuthoringType) => void;
  value: FeatureAuthoringType;
  // Offer the config-backed authoring type (only flows whose value editor
  // supports config backing should enable this).
  allowConfig?: boolean;
}> = ({ onChange, value, allowConfig = false }) => {
  const { hasCommercialFeature } = useUser();
  const canUseConfig = hasCommercialFeature("feature-configs");

  return (
    <SelectField
      size="legacy"
      label="Value type"
      value={value}
      onChange={(v) => onChange(v as FeatureAuthoringType)}
      placeholder="Select type..."
      options={[
        { label: "Boolean (true/false)", value: "boolean" },
        { label: "String", value: "string" },
        { label: "Number", value: "number" },
        { label: "JSON", value: "json" },
        ...(allowConfig ? [{ label: "Config", value: "config" }] : []),
      ]}
      formatOptionLabel={(option) => {
        if (option.value !== "config") return option.label;
        return (
          <Flex as="span" align="center" gap="2" display="inline-flex">
            <span>
              Config{" "}
              <span style={{ color: "var(--slate-9)" }}>(structured JSON)</span>
            </span>
            {canUseConfig ? (
              <Tooltip content="A JSON value backed by a shared Config: the Config supplies the base value and schema, and this Feature Flag overrides it with a patch.">
                <Flex
                  as="span"
                  display="inline-flex"
                  align="center"
                  // Above the select's input, which lies over the chosen value.
                  style={{ position: "relative", zIndex: 1 }}
                >
                  <PiInfo color="var(--color-text-low)" />
                </Flex>
              </Tooltip>
            ) : (
              <PaidFeatureBadge commercialFeature="feature-configs" />
            )}
          </Flex>
        );
      }}
      isOptionDisabled={(o) =>
        isSingleValue(o) && o.value === "config" && !canUseConfig
      }
      required
      sort={false}
    />
  );
};

export default ValueTypeField;
