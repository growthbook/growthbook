import { ReactElement, ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Tooltip from "@/components/Tooltip/Tooltip";
import ValueDisplay from "@/components/Features/ValueDisplay";
import LoadingSpinner from "@/components/LoadingSpinner";
import Text from "@/ui/Text";
import { PrerequisiteStateResult } from "@/hooks/usePrerequisiteStates";
import { featureStatusColors } from "./featureStatusColors";
import EnvironmentStateLabel from "./EnvironmentStateLabel";
import StateIcon from "./StateIcon";

function ServedValue({ value }: { value: "true" | "false" }) {
  return (
    <span
      style={{
        borderRadius: "var(--radius-2)",
        padding: "0 var(--space-1)",
        backgroundColor: "var(--gray-a3)",
      }}
    >
      <ValueDisplay value={value} type="boolean" />
    </span>
  );
}

function describeState(
  result: PrerequisiteStateResult | undefined,
  defaultValue: string | undefined,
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
          This prerequisite is in a{" "}
          <strong style={{ color: featureStatusColors.warning }}>
            Schrödinger state
          </strong>{" "}
          in this environment. We can&apos;t know its value until it is
          evaluated at runtime in the SDK.
        </>
      ),
    };
  }
  if (result.value === null) {
    return {
      state: "off",
      body: (
        <>
          This prerequisite is{" "}
          <strong style={{ color: featureStatusColors.off }}>not live</strong>{" "}
          in this environment.
        </>
      ),
    };
  }
  if (defaultValue === "false") {
    return {
      state: "off",
      body: (
        <>
          This prerequisite is currently serving <ServedValue value="false" />{" "}
          in this environment.
        </>
      ),
    };
  }
  return {
    state: "on",
    body: (
      <>
        This prerequisite is{" "}
        <strong style={{ color: featureStatusColors.on }}>live</strong>{" "}
        {defaultValue === "true" ? (
          <>
            and currently serving <ServedValue value="true" />{" "}
          </>
        ) : null}
        in this environment.
      </>
    ),
  };
}

export function PrerequisiteStatesCols({
  prereqStates,
  defaultValues, // "true" | "false" defaultValues will override the UI for the "live" state
  envs,
  loading = false,
  colWidth = 120,
  compact = false,
  iconSize = compact ? 14 : 20,
  usePortal = false,
  named = false,
}: {
  prereqStates?: Record<string, PrerequisiteStateResult>;
  defaultValues?: Record<string, string>;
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
        const { state, body } = describeState(
          prereqStates?.[env],
          defaultValues?.[env],
        );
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
