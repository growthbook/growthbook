import { ReactElement, ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Tooltip from "@/components/Tooltip/Tooltip";
import ValueDisplay, { BooleanDot } from "@/components/Features/ValueDisplay";
import LoadingSpinner from "@/components/LoadingSpinner";
import Text from "@/ui/Text";
import { PrerequisiteStateResult } from "@/hooks/usePrerequisiteStates";
import { featureStatusColors } from "./featureStatusColors";
import EnvironmentStateLabel from "./EnvironmentStateLabel";
import StateIcon from "./StateIcon";

function EvaluatedValue({ value }: { value: boolean | null }) {
  if (value !== null) {
    return <ValueDisplay value={String(value)} type="boolean" />;
  }
  return (
    <Flex display="inline-flex" align="center" style={{ gap: 6 }}>
      <BooleanDot fill="empty" />
      <Text mono weight="semibold" color="text-low">
        null
      </Text>
    </Flex>
  );
}

export function describePrerequisiteState(
  result: PrerequisiteStateResult | undefined,
  environment = "this environment",
): { state: Parameters<typeof StateIcon>[0]["state"]; body: ReactNode } {
  if (!result) {
    return {
      state: "unknown",
      body: "Unable to determine prerequisite state.",
    };
  }
  if (result.state === "cyclic") {
    return {
      state: "cycle",
      body: "Circular dependency detected. Please fix.",
    };
  }
  if (result.state === "conditional") {
    return {
      state: "varies",
      body: (
        <>
          Varies by user in {environment}, a{" "}
          <strong style={{ color: featureStatusColors.warning }}>
            Schrödinger state
          </strong>
          . We can&apos;t know its value until the SDK evaluates it.
        </>
      ),
    };
  }
  const { value } = result;
  return {
    state: value === null || value === false ? "off" : "on",
    body: (
      <>
        Evaluates to{" "}
        {value === null || typeof value === "boolean" ? (
          <EvaluatedValue value={value} />
        ) : (
          "its default value"
        )}{" "}
        in {environment}.
      </>
    ),
  };
}

export function PrerequisiteStatesCols({
  prereqStates,
  envs,
  loading = false,
  colWidth = 120,
  compact = false,
  iconSize = compact ? 14 : 20,
  usePortal = false,
  named = false,
}: {
  prereqStates?: Record<string, PrerequisiteStateResult>;
  envs: string[];
  loading?: boolean;
  colWidth?: number;
  compact?: boolean;
  iconSize?: number;
  /** Renders tooltips at the document root, for columns inside a scroll area. */
  usePortal?: boolean;
  /** Each beside its environment's name, at its own width. */
  named?: boolean;
}) {
  const renderTooltip = (trigger: ReactElement, content: ReactNode) => (
    <Tooltip
      usePortal={usePortal}
      popperClassName="text-left"
      flipTheme={false}
      style={{ minWidth: 0 }}
      body={
        <Text as="div" color="text-high">
          {content}
        </Text>
      }
    >
      {trigger}
    </Tooltip>
  );
  return (
    <>
      {envs.map((env) => {
        const { state, body } = describePrerequisiteState(prereqStates?.[env]);
        const icon = loading ? (
          <LoadingSpinner />
        ) : (
          <StateIcon state={state} size={iconSize} />
        );
        const tooltip = loading ? "Loading prerequisite state..." : body;

        if (named) {
          return (
            <Flex key={env} minWidth="0">
              <EnvironmentStateLabel
                env={env}
                icon={icon}
                tooltip={tooltip}
                renderTooltip={renderTooltip}
              />
            </Flex>
          );
        }
        return (
          <Box key={env} style={{ width: colWidth, flexShrink: 0 }}>
            <Flex justify="center" align="center" py={compact ? "0" : "2"}>
              {renderTooltip(icon, tooltip)}
            </Flex>
          </Box>
        );
      })}
    </>
  );
}
