import { ReactNode } from "react";
import { IconButton } from "@radix-ui/themes";
import { PiCodeBlock } from "react-icons/pi";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { CopyIcon } from "@/ui/ActionIcons";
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
  ariaLabel,
}: {
  value: string;
  tooltip: string;
  /** Names the row, so one row's button reads apart from the next. */
  ariaLabel: string;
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
        aria-label={ariaLabel}
        style={GHOST_NO_BLEED}
        onClick={() => performCopy(value)}
      >
        <CopyIcon copied={copySuccess} size="sm" />
      </IconButton>
    </ActionTooltip>
  );
}

export function SchemaSqlInsertButton({
  tooltip,
  ariaLabel,
  disabledTooltip,
  disabled = false,
  onClick,
}: {
  tooltip: string;
  /** Names the row, so one row's button reads apart from the next. */
  ariaLabel: string;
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
        aria-label={
          disabled && disabledTooltip
            ? `${ariaLabel}: ${disabledTooltip}`
            : ariaLabel
        }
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
