import { ReactNode } from "react";
import { IconButton } from "@radix-ui/themes";
import clsx from "clsx";
import Tooltip from "@/ui/Tooltip";
import styles from "./SchemaIconButton.module.scss";

/** The schema browser's icon-only button: laid out as drawn, with a tooltip that also shows while disabled. */
export default function SchemaIconButton({
  label,
  tooltip,
  color,
  square = false,
  disabled = false,
  onClick,
  children,
}: {
  /** The accessible name. */
  label: string;
  tooltip: ReactNode;
  color?: "gray";
  /** A fixed 24px box, for a button that sits in a row. */
  square?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip content={tooltip} disableHoverableContent>
      {/* Stops the click here, so it does not also select the row. */}
      <span className={styles.wrapper} onClick={(e) => e.stopPropagation()}>
        <IconButton
          type="button"
          variant="ghost"
          color={color}
          size="1"
          aria-label={label}
          disabled={disabled}
          className={clsx(styles.button, square && styles.square)}
          onClick={onClick}
        >
          {children}
        </IconButton>
      </span>
    </Tooltip>
  );
}
