import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import ValueDisplay from "@/components/Features/ValueDisplay";
import { getFeatureDefaultValue } from "@/services/features";
import { PrerequisiteStatesCols } from "@/components/Features/PrerequisiteStatesCols";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import { PrerequisiteStateResult } from "@/hooks/usePrerequisiteStates";

export interface MinimalFeatureInfo {
  id?: string;
  valueType: "boolean" | "string" | "number" | "json";
  project?: string;
  defaultValue?: string;
}

interface Props {
  parentFeature: MinimalFeatureInfo;
  prereqStates: Record<string, PrerequisiteStateResult> | null;
  environments: string[];
  loading?: boolean;
}

export default function PrerequisiteStatesRow({
  parentFeature,
  prereqStates,
  environments,
  loading = false,
}: Props) {
  const [open, setOpen] = useState(false);
  const { valueType } = parentFeature;
  const value = getFeatureDefaultValue(parentFeature);
  const defaultValue = <ValueDisplay value={value} type={valueType} />;

  return (
    <Box>
      <CollapseTrigger open={open} onOpenChange={setOpen} caret="start" flush>
        <Text color="text-mid">States by environment</Text>
      </CollapseTrigger>
      <Collapse open={open} duration={150}>
        <Flex align="center" wrap="wrap" gapX="5" gapY="1" mt="1">
          <Text color="text-mid">
            {valueType === "json" ? "JSON" : valueType}
          </Text>
          <Flex align="center" gap="2" minWidth="0">
            <Text color="text-mid">Default:</Text>
            {valueType === "boolean" ? (
              defaultValue
            ) : (
              <TruncatedText
                text={value}
                maxWidth={160}
                color="text-high"
                popover={defaultValue}
              />
            )}
          </Flex>
          <Flex wrap="wrap" gapX="4" gapY="1" minWidth="0">
            <PrerequisiteStatesCols
              prereqStates={prereqStates ?? undefined}
              envs={environments}
              loading={loading}
              compact
              named
            />
          </Flex>
        </Flex>
      </Collapse>
    </Box>
  );
}
