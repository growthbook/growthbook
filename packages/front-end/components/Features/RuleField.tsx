import { createContext, ReactNode, useContext } from "react";
import clsx from "clsx";
import { Box, Flex } from "@radix-ui/themes";
import { hasTargetingConfigured } from "shared/experiments";
import { FeaturePrerequisite, SavedGroupTargeting } from "shared/types/feature";
import Text from "@/ui/Text";
import TruncatedConditionDisplay from "@/components/SavedGroups/TruncatedConditionDisplay";
import styles from "./RuleField.module.scss";
import { AttributeBadge } from "./AttributeBadge";

// Wide enough for the longest label, so values share a left edge.
const LABEL_WIDTH = 104;

// The rows a review marks as changed, by label, and the class that marks them.
export const ChangedRuleFields = createContext<{
  labels: ReadonlySet<string>;
  className: string;
} | null>(null);

// A rule's detail as a label beside its value, as a details list reads.
export default function RuleField({
  label,
  children,
  mb = "3",
  align = "baseline",
}: {
  label: string;
  children: ReactNode;
  mb?: "0" | "3" | "4";
  // "start" where the value is a framed table, whose first line baseline
  // alignment can't find. A narrow rule card stacks its label above it.
  align?: "baseline" | "start";
}) {
  const changed = useContext(ChangedRuleFields);
  return (
    // As tall as a row of badges, so rows step evenly whatever they hold.
    <Flex
      align={align}
      gap="3"
      mb={mb}
      minHeight="22px"
      className={clsx(
        changed?.labels.has(label) && changed.className,
        align === "start" && styles.block,
      )}
    >
      {/* Centered in a row's height, where a top-aligned label sits too. */}
      <Flex
        className={styles.label}
        flexShrink="0"
        // A narrow rule card shortens it.
        width={`var(--rule-label-width, ${LABEL_WIDTH}px)`}
        minHeight="22px"
        align="center"
      >
        <Text color="text-mid">{label}</Text>
      </Flex>
      <Box flexGrow="1" minWidth="0">
        {children}
      </Box>
    </Flex>
  );
}

// Who a rule or holdout reaches: its condition, or all traffic.
export function TargetingField(target: {
  condition?: string;
  savedGroups?: SavedGroupTargeting[];
  prerequisites?: FeaturePrerequisite[];
}) {
  return (
    <RuleField label="Targeting">
      {hasTargetingConfigured(target) ? (
        <TruncatedConditionDisplay
          condition={target.condition || ""}
          savedGroups={target.savedGroups}
          prerequisites={target.prerequisites}
          prefix={<Text weight="medium">IF</Text>}
        />
      ) : (
        "All traffic"
      )}
    </RuleField>
  );
}

// The attribute a rule or holdout hashes its traffic on.
export function SampleByField({
  hashAttribute,
  fallbackAttribute,
  mb,
}: {
  hashAttribute: string;
  fallbackAttribute?: string;
  mb?: "0" | "3" | "4";
}) {
  return (
    <RuleField label="Sample by" mb={mb}>
      <Flex align="center" gap="2" wrap="wrap">
        <AttributeBadge attributeId={hashAttribute} />
        {fallbackAttribute ? (
          <>
            falling back to <AttributeBadge attributeId={fallbackAttribute} />
          </>
        ) : null}
      </Flex>
    </RuleField>
  );
}
