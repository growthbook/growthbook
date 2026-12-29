import { ReactNode } from "react";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import ValueDisplay, { BooleanDot } from "@/components/Features/ValueDisplay";
import LoadingSpinner from "@/components/LoadingSpinner";
import Text from "@/ui/Text";
import { PrerequisiteStateResult } from "@/hooks/usePrerequisiteStates";
import { featureStatusColors } from "./featureStatusColors";
import EnvironmentStateLabel from "./EnvironmentStateLabel";
import StateIcon from "./StateIcon";
import StateTooltip from "./StateTooltip";

function EvaluatedValue({ value }: { value: boolean | null }) {
  if (value !== null) {
    return <ValueDisplay value={String(value)} type="boolean" size="sm" />;
  }
  return (
    <Flex display="inline-flex" align="center" gap="1">
      <BooleanDot fill="empty" size="sm" />
      <Text mono size="sm" weight="semibold" color="text-low">
        null
      </Text>
    </Flex>
  );
}

export function describePrerequisiteState(
  result: PrerequisiteStateResult | undefined,
  environment = "this environment",
): {
  state: Parameters<typeof StateIcon>[0]["state"];
  label: string;
  body: ReactNode;
} {
  if (!result) {
    return {
      state: "unknown",
      label: "unknown",
      body: "Unable to determine prerequisite state.",
    };
  }
  if (result.state === "cyclic") {
    return {
      state: "cycle",
      label: "circular dependency",
      body: "Circular dependency detected. Please fix.",
    };
  }
  if (result.state === "conditional") {
    return {
      state: "varies",
      label: "varies by user",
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
    label:
      value === null || typeof value === "boolean"
        ? String(value)
        : "default value",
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
  named = false,
}: {
  prereqStates?: Record<string, PrerequisiteStateResult>;
  envs: string[];
  loading?: boolean;
  colWidth?: number;
  compact?: boolean;
  iconSize?: number;
  /** Each beside its environment's name, at its own width. */
  named?: boolean;
}) {
  return (
    <>
      {envs.map((env) => {
        const { state, label, body } = describePrerequisiteState(
          prereqStates?.[env],
        );
        const icon = loading ? (
          <LoadingSpinner />
        ) : (
          <StateIcon
            state={state}
            light={named}
            size={named ? undefined : iconSize}
          />
        );
        const tooltip = loading ? "Loading prerequisite state..." : body;

        if (named) {
          return (
            <Flex key={env} minWidth="0">
              <EnvironmentStateLabel
                light
                env={env}
                icon={
                  <>
                    {icon}
                    {loading ? null : (
                      <VisuallyHidden>{`${label}: `}</VisuallyHidden>
                    )}
                  </>
                }
                tooltip={tooltip}
              />
            </Flex>
          );
        }
        return (
          <Box key={env} style={{ width: colWidth, flexShrink: 0 }}>
            <Flex justify="center" align="center" py={compact ? "0" : "2"}>
              <StateTooltip content={tooltip}>
                <Flex
                  display="inline-flex"
                  tabIndex={0}
                  role="img"
                  aria-label={`State in ${env}: ${loading ? "loading" : label}`}
                >
                  {icon}
                </Flex>
              </StateTooltip>
            </Flex>
          </Box>
        );
      })}
    </>
  );
}
