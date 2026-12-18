import { createContext, CSSProperties, ReactNode, useContext } from "react";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import clsx from "clsx";
import UITooltip from "@/ui/Tooltip";
import { CopyIcon, FullscreenIcon } from "@/ui/ActionIcons";
import styles from "./CornerActions.module.scss";

// Off where values are only read side by side, as in a review.
export const ShowCornerActions = createContext(true);

/** Where a value's action buttons (copy, fullscreen) sit over it. */
export type ActionsOverlay = {
  // Absolute offsets (and gap) against the value's box.
  style?: CSSProperties;
  // Hidden until the value is hovered or focused.
  revealOnHover?: boolean;
  // The value hugs its content rather than spanning its container.
  inline?: boolean;
};

/**
 * A value with its action buttons pinned over one corner. Inside anything with
 * the `hoverActions` class, they're hidden until the value is hovered or
 * focused.
 */
export default function CornerActions({
  overlay,
  actions,
  oneLine = false,
  children,
}: {
  overlay?: ActionsOverlay;
  actions?: ReactNode;
  // A single line, which an inline value keeps clear of its buttons.
  oneLine?: boolean;
  children: ReactNode;
}) {
  const reveal = !!overlay?.revealOnHover;
  if (!useContext(ShowCornerActions)) actions = null;
  return (
    <Box
      position="relative"
      className={clsx(
        styles.value,
        overlay?.inline && styles.inline,
        overlay?.inline && oneLine && actions && styles.room,
        overlay?.inline && !oneLine && styles.lines,
        reveal && styles.hoverActions,
      )}
    >
      {children}
      {actions ? (
        <Flex
          align="center"
          gap="3"
          className={styles.actions}
          style={{
            position: "absolute",
            bottom: 4,
            // Inline, a long value's buttons clear its scrollbar, which runs
            // 4-8px in from the edge.
            right: overlay?.inline ? (oneLine ? 4 : 12) : 16,
            ...overlay?.style,
          }}
        >
          {actions}
        </Flex>
      ) : null}
    </Box>
  );
}

// Rendered in place, not as a component, so the tooltip can reach its button.
const cornerButton = (
  label: string,
  onClick: () => void,
  icon: ReactNode,
  className?: string,
) => (
  <IconButton
    type="button"
    radius="full"
    variant="ghost"
    aria-label={label}
    className={className}
    onClick={(e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    }}
  >
    {icon}
  </IconButton>
);

export function CopyCornerButton({
  copied,
  onCopy,
  className,
}: {
  copied: boolean;
  onCopy: () => void;
  className?: string;
}) {
  return (
    <UITooltip content={copied ? "Copied" : "Copy to clipboard"}>
      {cornerButton(
        "Copy to clipboard",
        () => {
          if (!copied) onCopy();
        },
        <CopyIcon copied={copied} size="sm" />,
        className,
      )}
    </UITooltip>
  );
}

export function FullscreenCornerButton({ onClick }: { onClick: () => void }) {
  return (
    <UITooltip content="View in full screen">
      {cornerButton(
        "View in full screen",
        onClick,
        <FullscreenIcon size="sm" />,
      )}
    </UITooltip>
  );
}
