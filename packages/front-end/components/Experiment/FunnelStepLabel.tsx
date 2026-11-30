import { ReactElement } from "react";
import { ExperimentTableRow } from "@/services/experiments";
import Text from "@/ui/Text";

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

  if (redesign) {
    return (
      <div
        style={{
          position: "relative",
          paddingLeft: indent,
          display: "-webkit-box",
          WebkitLineClamp: 1,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
        }}
      >
        <Text weight="regular" color="text-mid">
          {step}:{" "}
        </Text>
        <Text weight="semibold" color="text-high">
          {row?.label ?? label}
        </Text>
      </div>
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
        {row?.label ?? label}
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
