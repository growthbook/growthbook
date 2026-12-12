import { getMalformedPrereqConditionError } from "shared/util";
import { PiWarningCircleFill } from "react-icons/pi";
import Badge from "@/ui/Badge";
import Tooltip from "@/ui/Tooltip";

export default function InvalidPrereqConditionBadge({
  condition,
  iconOnly = false,
}: {
  condition: string;
  iconOnly?: boolean;
}) {
  const error = getMalformedPrereqConditionError(condition);
  if (!error) return null;
  const message = `Invalid condition: ${error}. SDKs can't evaluate it, so this prerequisite fails. Edit it to fix.`;
  return (
    <Tooltip content={message}>
      {iconOnly ? (
        <span
          tabIndex={0}
          role="img"
          aria-label={message}
          style={{
            display: "inline-flex",
            flexShrink: 0,
            color: "var(--red-11)",
          }}
        >
          <PiWarningCircleFill size={16} aria-hidden />
        </span>
      ) : (
        <Badge
          label="Invalid condition"
          color="red"
          variant="solid"
          style={{ flexShrink: 0 }}
        />
      )}
    </Tooltip>
  );
}
