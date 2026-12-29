import React from "react";
import { Flex } from "@radix-ui/themes";
import { FeatureValueType } from "shared/types/feature";
import FeatureValueTypeDisplay from "@/components/Features/FeatureValueTypeDisplay";
import { PrerequisiteStatesCols } from "@/components/Features/PrerequisiteStatesCols";
import ValueDisplay, {
  LISTED_VALUE_STYLE,
} from "@/components/Features/ValueDisplay";
import { PrerequisiteStateResult } from "@/hooks/usePrerequisiteStates";
import Text from "@/ui/Text";
import {
  OptionContext,
  OptionPopover,
  OptionTooltipDescription,
  OptionTooltipProjectsRow,
  OptionTooltipRow,
  OptionTooltipSection,
  OptionTooltipShell,
  OptionTooltipTags,
} from "@/components/Features/OptionTooltipShell";

export interface FeatureOptionForTooltip {
  label: string;
  value: string;
  valueType?: FeatureValueType;
  configBackingKey?: string | null;
  defaultValue?: string;
  projectName?: string | null;
  targetingProjectNames?: string[];
  targetingAllProjects?: boolean;
  tags?: string[];
  description?: string;
  states?: Record<string, PrerequisiteStateResult>;
}

function getProjectNames(option: FeatureOptionForTooltip) {
  const names = [
    option.projectName || "No Project",
    ...(option.targetingProjectNames ?? []),
  ];
  if (option.targetingAllProjects) names.push("All Projects");
  return names;
}

export function FeatureOptionTooltipContent({
  option,
  environments = [],
}: {
  option: FeatureOptionForTooltip;
  environments?: string[];
}) {
  return (
    <OptionTooltipShell href={`/features/${option.value}`} title={option.label}>
      <OptionTooltipRow label="Type:">
        {option.valueType ? (
          <FeatureValueTypeDisplay
            valueType={option.valueType}
            configBackingKey={option.configBackingKey}
          />
        ) : (
          "unknown"
        )}
      </OptionTooltipRow>
      {option.valueType === "boolean" && option.defaultValue !== undefined && (
        <OptionTooltipRow label="Default value:">
          <ValueDisplay value={option.defaultValue} type="boolean" size="sm" />
        </OptionTooltipRow>
      )}
      {option.valueType &&
        option.valueType !== "boolean" &&
        option.defaultValue !== undefined && (
          <OptionTooltipSection label="Default value:">
            <ValueDisplay
              value={option.defaultValue}
              type={option.valueType}
              fullStyle={LISTED_VALUE_STYLE}
              showCopyButton={false}
            />
          </OptionTooltipSection>
        )}
      <OptionTooltipProjectsRow names={getProjectNames(option)} />
      <OptionTooltipTags tags={option.tags} />
      {option.states && environments.length > 0 && (
        <OptionTooltipSection label="Environments:">
          {environments.map((env) => (
            <Flex key={env} align="center" gap="2">
              <PrerequisiteStatesCols
                prereqStates={option.states}
                envs={[env]}
                colWidth={20}
                compact
              />
              <Text size="sm" overflowWrap="anywhere">
                {env}
              </Text>
            </Flex>
          ))}
        </OptionTooltipSection>
      )}
      <OptionTooltipDescription description={option.description} />
    </OptionTooltipShell>
  );
}

export function FeatureOptionWithTooltip({
  option,
  environments,
  context = "menu",
  children,
}: {
  option: FeatureOptionForTooltip;
  environments?: string[];
  context?: OptionContext;
  children: React.ReactNode;
}) {
  return (
    <OptionPopover
      context={context}
      content={
        <FeatureOptionTooltipContent
          option={option}
          environments={environments}
        />
      }
    >
      {children}
    </OptionPopover>
  );
}
