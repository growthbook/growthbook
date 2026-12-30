import { ComponentProps } from "react";
import { Flex } from "@radix-ui/themes";
import Badge from "@/ui/Badge";
import TruncatedText from "@/ui/TruncatedText";
import { RuleNumber } from "./FeatureUsageGraphContext";

// The badge already numbers the rule, so one without a description is "Rule"
export default function RuleName({
  label,
  rule,
  ...text
}: {
  label: string;
  rule?: RuleNumber;
} & Pick<
  ComponentProps<typeof TruncatedText>,
  "maxWidth" | "size" | "weight" | "focusable"
>) {
  if (!rule) return <TruncatedText text={label} {...text} />;
  return (
    <Flex align="center" gap="2" minWidth="0">
      <Badge label={String(rule.number)} radius="full" color="gray" size="xs" />
      <TruncatedText text={rule.described ? label : "Rule"} {...text} />
    </Flex>
  );
}
