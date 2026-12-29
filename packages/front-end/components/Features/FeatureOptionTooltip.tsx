import React from "react";
import { Flex } from "@radix-ui/themes";
import { FeatureValueType } from "shared/types/feature";
import FeatureValueTypeDisplay from "@/components/Features/FeatureValueTypeDisplay";
import { PrerequisiteStatesCols } from "@/components/Features/PrerequisiteStatesCols";
import ValueDisplay from "@/components/Features/ValueDisplay";
import { PrerequisiteStateResult } from "@/hooks/usePrerequisiteStates";
import useApi from "@/hooks/useApi";
import LoadingSpinner from "@/components/LoadingSpinner";
import {
  getValueConfigKey,
  ResolvableInput,
  resolveConfigBackedValue,
} from "@/services/configBackedValue";
import HelperText from "@/ui/HelperText";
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

const DEFAULT_VALUE_MAX_LINES = 5;

export interface FeatureOptionForTooltip {
  label: string;
  value: string;
  valueType?: FeatureValueType;
  configBackingKey?: string | null;
  defaultValue?: string;
  project?: string;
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

function ConfigBackedDefault({
  value,
  configKey,
  project,
}: {
  value: string;
  configKey: string;
  project: string;
}) {
  const { data, error } = useApi<{ constants: ResolvableInput[] }>(
    `/configs/${configKey}/resolved`,
  );
  if (error) {
    return (
      <HelperText status="error" size="sm">
        Couldn&apos;t load this Config&apos;s value
      </HelperText>
    );
  }
  if (!data) return <LoadingSpinner />;
  return (
    <ValueDisplay
      value={JSON.stringify(
        resolveConfigBackedValue({
          inputs: data.constants,
          configKey,
          value,
          project,
        }),
      )}
      type="json"
      maxLines={DEFAULT_VALUE_MAX_LINES}
    />
  );
}

export function FeatureOptionTooltipContent({
  option,
  environments = [],
}: {
  option: FeatureOptionForTooltip;
  environments?: string[];
}) {
  const configKey = getValueConfigKey(
    option.defaultValue ?? "",
    option.configBackingKey ?? null,
  );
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
            {configKey !== null ? (
              <ConfigBackedDefault
                value={option.defaultValue}
                configKey={configKey}
                project={option.project ?? ""}
              />
            ) : (
              <ValueDisplay
                value={option.defaultValue}
                type={option.valueType}
                maxLines={DEFAULT_VALUE_MAX_LINES}
              />
            )}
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
