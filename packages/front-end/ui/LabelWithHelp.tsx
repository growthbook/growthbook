import { CSSProperties, MouseEventHandler, ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { PiInfo } from "react-icons/pi";
import Tooltip from "@/ui/Tooltip";

// Keep clicks on the help icon / adornment from toggling the control the label
// is attached to (e.g. a Checkbox).
const guardClick: MouseEventHandler<HTMLSpanElement> = (e) => {
  e.preventDefault();
  e.stopPropagation();
};

const noWrapStyle: CSSProperties = { whiteSpace: "nowrap" };
const inlineStyle = { verticalAlign: "middle" };

export default function LabelWithHelp({
  label,
  help,
  adornment,
}: {
  label: ReactNode;
  help?: ReactNode;
  adornment?: ReactNode;
}) {
  if (!help && !adornment) return <>{label}</>;
  // Inline, so the icon follows the last word of a label that wraps. That word
  // shares a no-wrap span with the icon, which would otherwise wrap alone.
  const lastSpace = typeof label === "string" ? label.lastIndexOf(" ") : -1;
  const head = typeof label === "string" ? label.slice(0, lastSpace + 1) : null;
  const tail = typeof label === "string" ? label.slice(lastSpace + 1) : label;
  return (
    <span>
      {head}
      <span style={typeof label === "string" ? noWrapStyle : undefined}>
        {tail}
        {help ? (
          <Tooltip content={help}>
            <Flex display="inline-flex" ml="1" asChild>
              <span
                style={inlineStyle}
                tabIndex={0}
                onClick={guardClick}
                aria-label={
                  typeof label === "string"
                    ? `More information about ${label}`
                    : "More information"
                }
              >
                <PiInfo color="var(--color-text-low)" />
              </span>
            </Flex>
          </Tooltip>
        ) : null}
        {adornment ? (
          <Flex display="inline-flex" ml="1" asChild>
            <span style={inlineStyle} onClick={guardClick}>
              {adornment}
            </span>
          </Flex>
        ) : null}
      </span>
    </span>
  );
}
