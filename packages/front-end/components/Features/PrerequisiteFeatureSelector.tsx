import React, { useMemo } from "react";
import { FaRecycle } from "react-icons/fa";
import clsx from "clsx";
import { Box, Flex } from "@radix-ui/themes";
import SelectField, {
  GroupedValue,
  SingleValue,
} from "@/components/Forms/SelectField";
import Tooltip from "@/components/Tooltip/Tooltip";
import { Popover } from "@/ui/Popover";
import {
  FeatureOptionForTooltip,
  FeatureOptionWithTooltip,
} from "@/components/Features/FeatureOptionTooltip";
import FeatureValueTypeDisplay from "@/components/Features/FeatureValueTypeDisplay";
import {
  OPTION_LABEL_MAX_WIDTH,
  OptionLabel,
  OptionProjectsLabel,
} from "@/components/Features/OptionTooltipShell";
import Text from "@/ui/Text";
import { featureStatusColors } from "@/components/Features/featureStatusColors";
import StateIcon from "@/components/Features/StateIcon";
import { describePrerequisiteState } from "@/components/Features/PrerequisiteStatesCols";
import { PrerequisiteStateResult } from "@/hooks/usePrerequisiteStates";

export interface FeatureOptionMeta {
  conditional: boolean;
  cyclic: boolean;
  wouldBeCyclic: boolean;
  disabled: boolean;
  // The same for every user in the environment shown.
  evaluated?: PrerequisiteStateResult;
}

interface FeatureOption extends FeatureOptionForTooltip {
  meta: FeatureOptionMeta;
  project: string;
}

interface Props {
  label?: string;
  value: string;
  onChange: (featureId: string) => void;
  featureOptions: FeatureOption[];
  featureProject: string;
  environments: string[];
  hasSDKWithPrerequisites: boolean;
  showValueType?: boolean;
  disabled?: boolean;
  outlineStyle?: "default" | "error" | "warning";
}

export default function PrerequisiteFeatureSelector({
  label,
  value,
  onChange,
  featureOptions,
  featureProject,
  environments,
  hasSDKWithPrerequisites,
  showValueType = false,
  disabled,
  outlineStyle,
}: Props) {
  const featureOptionsInProject = useMemo(
    () => featureOptions.filter((f) => (f.project || "") === featureProject),
    [featureOptions, featureProject],
  );

  const featureOptionsInOtherProjects = useMemo(
    () => featureOptions.filter((f) => (f.project || "") !== featureProject),
    [featureOptions, featureProject],
  );

  const groupedFeatureOptions: (GroupedValue & {
    options: (SingleValue & { meta?: FeatureOptionMeta })[];
  })[] = useMemo(() => {
    const groups: (GroupedValue & {
      options: (SingleValue & { meta?: FeatureOptionMeta })[];
    })[] = [];

    const projectGroupOptions = featureOptionsInProject.map((f) => ({
      label: f.label,
      value: f.value,
      meta: f.meta,
    }));

    groups.push({
      label: featureProject === "" ? "In no project" : "In this project",
      options: projectGroupOptions,
    });

    if (featureOptionsInOtherProjects.length > 0) {
      groups.push({
        label: "In other projects",
        options: featureOptionsInOtherProjects.map((f) => ({
          label: f.label,
          value: f.value,
          meta: f.meta,
        })),
      });
    }

    return groups;
  }, [featureOptionsInProject, featureOptionsInOtherProjects, featureProject]);

  return (
    <SelectField
      label={label}
      disabled={disabled}
      outlineStyle={outlineStyle}
      placeholder="Select Feature Flag"
      options={groupedFeatureOptions}
      value={value}
      size="legacy"
      onChange={(v) => {
        const meta = featureOptions.find((o) => o.value === v)?.meta;
        if (meta?.disabled) return;
        onChange(v);
      }}
      sort={false}
      formatOptionLabel={(option, { context }) => {
        const optionValue = option.value;
        const label = option.label;
        const foundOption = featureOptions.find((o) => o.value === optionValue);
        const meta = foundOption?.meta;
        const evaluated =
          meta?.evaluated &&
          describePrerequisiteState(
            meta.evaluated,
            environments.length === 1 ? "this environment" : "production",
          );
        const projectName = foundOption?.projectName;
        const targetingProjectNames = foundOption?.targetingProjectNames ?? [];
        const targetingAllProjects = !!foundOption?.targetingAllProjects;
        const isSelectedValue = context === "value" && optionValue;

        return (
          <div
            className={clsx({
              "cursor-disabled": !isSelectedValue && !!meta?.disabled,
            })}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              width: "100%",
            }}
          >
            <FeatureOptionWithTooltip
              option={foundOption ?? { label, value: optionValue }}
              environments={environments}
              context={isSelectedValue ? "value" : "menu"}
            >
              <Flex align="center" gap="2" minWidth="0">
                <Box minWidth="0" maxWidth={`${OPTION_LABEL_MAX_WIDTH}px`}>
                  <OptionLabel
                    label={label}
                    maxWidth="100%"
                    style={{ opacity: meta?.disabled ? 0.5 : 1 }}
                  />
                </Box>
                {showValueType && foundOption?.valueType && (
                  <Box
                    flexShrink={foundOption.configBackingKey ? "1" : "0"}
                    minWidth="0"
                    overflow="hidden"
                    style={{ fontSize: 11 }}
                  >
                    <Text size="inherit" color="text-low">
                      <FeatureValueTypeDisplay
                        valueType={foundOption.valueType}
                        configBackingKey={foundOption.configBackingKey}
                        link={false}
                        maxWidth={100}
                      />
                    </Text>
                  </Box>
                )}
              </Flex>
            </FeatureOptionWithTooltip>
            <div
              style={{
                marginLeft: "auto",
                flexShrink: 0,
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: 11,
              }}
            >
              <Box style={{ position: "relative", zIndex: 1000 }}>
                <OptionProjectsLabel
                  names={projectName ? [projectName] : []}
                  extra={
                    <>
                      {!projectName && (
                        <Text size="inherit" color="text-low">
                          No Project
                        </Text>
                      )}
                      {targetingAllProjects ? (
                        <Text size="inherit" color="text-low">
                          {" "}
                          + All Projects
                        </Text>
                      ) : targetingProjectNames.length > 0 ? (
                        <>
                          {" "}
                          <Popover
                            openOnHover
                            anchorOnly
                            side="top"
                            sideOffset={8}
                            // Native span: @/ui/Text drops Slot-injected props
                            // (hover handlers, aria), which makes it an inert
                            // asChild trigger.
                            trigger={
                              <span>
                                <Text size="inherit" color="text-low">
                                  + {targetingProjectNames.length} more
                                </Text>
                              </span>
                            }
                            content={
                              <Text size="sm">
                                Also targets: {targetingProjectNames.join(", ")}
                              </Text>
                            }
                          />
                        </>
                      ) : null}
                    </>
                  }
                />
              </Box>
              {meta?.wouldBeCyclic && (
                <Tooltip
                  flipTheme={false}
                  body={
                    <Text size="sm" color="text-high">
                      Selecting this feature would create a cyclic dependency.
                    </Text>
                  }
                  style={{
                    position: "relative",
                    zIndex: 1000,
                    display: "inline-flex",
                    alignItems: "center",
                  }}
                >
                  <FaRecycle style={{ color: featureStatusColors.offMuted }} />
                </Tooltip>
              )}
              {evaluated && (
                <Tooltip
                  flipTheme={false}
                  body={
                    <Text as="div" size="sm" color="text-high">
                      {evaluated.body}
                    </Text>
                  }
                  style={{
                    position: "relative",
                    zIndex: 1000,
                    display: "inline-flex",
                    alignItems: "center",
                  }}
                >
                  <StateIcon state={evaluated.state} />
                </Tooltip>
              )}
              {meta?.conditional && (
                <Tooltip
                  flipTheme={false}
                  body={
                    <Text as="div" size="sm" color="text-high">
                      Varies by user
                      {environments.length > 1 && " in some environments"}, a{" "}
                      <strong style={{ color: featureStatusColors.warning }}>
                        Schrödinger state
                      </strong>
                      .
                      {!hasSDKWithPrerequisites && (
                        <>
                          {" "}
                          None of your SDK Connections in this project support
                          evaluating Schrödinger states.
                        </>
                      )}
                    </Text>
                  }
                  style={{
                    position: "relative",
                    zIndex: 1000,
                    display: "inline-flex",
                    alignItems: "center",
                  }}
                >
                  <StateIcon state="varies" />
                </Tooltip>
              )}
              {meta?.cyclic && (
                <Tooltip
                  flipTheme={false}
                  body={
                    <Text size="sm" color="text-high">
                      This feature has a cyclic dependency.
                    </Text>
                  }
                  style={{
                    position: "relative",
                    zIndex: 1000,
                    display: "inline-flex",
                    alignItems: "center",
                  }}
                >
                  <StateIcon state="cycle" />
                </Tooltip>
              )}
            </div>
          </div>
        );
      }}
    />
  );
}
