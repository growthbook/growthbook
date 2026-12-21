import { PiCodeBlock } from "react-icons/pi";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { CopyIcon } from "@/ui/ActionIcons";
import SchemaIconButton from "./SchemaIconButton";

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
    <SchemaIconButton
      label={ariaLabel}
      tooltip={copySuccess ? "Copied" : tooltip}
      square
      onClick={() => performCopy(value)}
    >
      <CopyIcon copied={copySuccess} size="sm" />
    </SchemaIconButton>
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
  const blocked = disabled && disabledTooltip;
  return (
    <SchemaIconButton
      label={blocked ? `${ariaLabel}: ${disabledTooltip}` : ariaLabel}
      tooltip={blocked ? disabledTooltip : tooltip}
      square
      disabled={disabled}
      onClick={onClick}
    >
      <PiCodeBlock size={14} />
    </SchemaIconButton>
  );
}
