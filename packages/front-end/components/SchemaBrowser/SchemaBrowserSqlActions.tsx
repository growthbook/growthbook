import { ReactNode } from "react";
import { IconButton } from "@radix-ui/themes";
import { PiCodeBlock, PiCopy } from "react-icons/pi";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import Tooltip from "@/ui/Tooltip";

// Radix ghost buttons bleed 4px past their box; rows size them as drawn.
const GHOST_NO_BLEED = { margin: 0 };

function ActionTooltip({
  content,
  children,
}: {
  content: string;
  children: ReactNode;
}) {
  return (
    <Tooltip content={content} disableHoverableContent>
      <span
        onClick={(e) => e.stopPropagation()}
        style={{ display: "inline-flex" }}
      >
        {children}
      </span>
    </Tooltip>
  );
}

export function SchemaCopyButton({
  value,
  tooltip,
}: {
  value: string;
  tooltip: string;
}) {
  const { copySuccess, performCopy, copySupported } = useCopyToClipboard({
    timeout: 2000,
  });
  if (!copySupported) return null;
  return (
    <ActionTooltip content={copySuccess ? "Copied" : tooltip}>
      <IconButton
        type="button"
        variant="ghost"
        size="1"
        aria-label={tooltip}
        style={GHOST_NO_BLEED}
        onClick={() => performCopy(value)}
      >
        <PiCopy size={14} />
      </IconButton>
    </ActionTooltip>
  );
}

export function SchemaSqlInsertButton({
  tooltip,
  disabledTooltip,
  disabled = false,
  onClick,
}: {
  tooltip: string;
  disabledTooltip?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const label = disabled && disabledTooltip ? disabledTooltip : tooltip;
  return (
    <ActionTooltip content={label}>
      <IconButton
        type="button"
        variant="ghost"
        size="1"
        disabled={disabled}
        aria-label={label}
        style={
          disabled
            ? { ...GHOST_NO_BLEED, pointerEvents: "none" }
            : GHOST_NO_BLEED
        }
        onClick={onClick}
      >
        <PiCodeBlock size={14} />
      </IconButton>
    </ActionTooltip>
  );
}
