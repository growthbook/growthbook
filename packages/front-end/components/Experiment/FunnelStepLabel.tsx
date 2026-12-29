import { ReactElement } from "react";
import { Flex } from "@radix-ui/themes";
import { ExperimentTableRow } from "@/services/experiments";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";

export default function FunnelStepLabel({
  label,
  row,
  redesign,
  indent,
}: {
  label: string | ReactElement;
  row: ExperimentTableRow;
  redesign?: boolean;
  indent?: number;
}) {
  const step = `Step ${(row?.funnelStepIndex ?? 0) + 1}${
    row?.funnelStepOptional ? " (optional)" : ""
  }`;
  const name = row?.label ?? label;

  if (redesign) {
    return (
      <Flex
        align="baseline"
        gap="1"
        style={{ position: "relative", paddingLeft: indent, minWidth: 0 }}
      >
        <Text weight="regular" color="text-mid" whiteSpace="nowrap">
          {step}:
        </Text>
        {typeof name === "string" ? (
          <TruncatedText text={name} weight="semibold" color="text-high" />
        ) : (
          <Text weight="semibold" color="text-high">
            {name}
          </Text>
        )}
      </Flex>
    );
  }

  return (
    <div className="pl-4" style={{ position: "relative" }}>
      <div
        className="ml-2 font-weight-bold"
        style={{
          display: "-webkit-box",
          WebkitLineClamp: 1,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
          color: "var(--color-text-high)",
        }}
      >
        {name}
      </div>
      <div
        className="ml-2"
        style={{ fontSize: "0.75rem", color: "var(--color-text-low)" }}
      >
        {step}
      </div>
    </div>
  );
}
