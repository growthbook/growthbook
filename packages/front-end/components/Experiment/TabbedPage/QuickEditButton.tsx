import { MouseEvent, ReactNode, useRef } from "react";
import { Flex, IconButton } from "@radix-ui/themes";
import clsx from "clsx";
import { PiPencilSimple } from "react-icons/pi";
import Tooltip from "@/ui/Tooltip";
import styles from "./QuickEditButton.module.scss";

/** Put on whatever should reveal its quick-edit buttons on hover. */
export const revealsQuickEdit = styles.revealsEdit;

/** Put on any other action that waits for its `revealsQuickEdit` block. */
export const revealedByQuickEdit = styles.edit;

/**
 * Put on a framed block edited by clicking anywhere in it, beside
 * `revealsQuickEdit`; its `QuickEditButton` takes `fillsRow`.
 */
export const editsOnClick = styles.clickFrame;

/** A value edited by clicking anywhere on its row; read-only without `onEdit`. */
export function QuickEditRow({
  label,
  onEdit,
  blockedReason = null,
  align = "start",
  children,
}: {
  label: string;
  onEdit?: (() => void) | null;
  /** Shown on the row instead of opening the editor. */
  blockedReason?: string | null;
  align?: "start" | "center";
  children: ReactNode;
}) {
  return (
    <Flex
      align={align}
      justify="between"
      gap="3"
      className={
        onEdit
          ? clsx(styles.revealsEdit, !blockedReason && styles.clickRow)
          : undefined
      }
    >
      {children}
      {onEdit ? (
        <QuickEditButton
          label={label}
          onClick={onEdit}
          blockedReason={blockedReason}
          labelTooltip={false}
          fillsRow={!blockedReason}
        />
      ) : null}
    </Flex>
  );
}

export function QuickEditBlock({
  label,
  onEdit,
  blockedReason = null,
  children,
}: {
  label: string;
  onEdit: () => void;
  /** Shown on the button; the block isn't clickable. */
  blockedReason?: string | null;
  children: (editButton: ReactNode) => ReactNode;
}) {
  const pressedRef = useRef<Element | null>(null);
  const clickable = !blockedReason;
  const onClick = (e: MouseEvent<HTMLDivElement, PointerEvent>) => {
    const target = e.target as Element;
    // Portaled popovers bubble here too.
    if (!e.currentTarget.contains(target)) return;
    // A drag that ends off the scrollbar still clicks whatever it ends on.
    if (pressedRef.current?.closest(".rt-ScrollAreaScrollbar")) return;
    // A tap is also what opens a tooltip.
    const control = target.closest(
      e.nativeEvent.pointerType === "mouse"
        ? "a, button"
        : "a, button, [data-state]",
    );
    if (control && e.currentTarget.contains(control)) return;
    // Dragging across text selects it.
    if (window.getSelection()?.isCollapsed === false) return;
    onEdit();
  };
  return (
    <div
      className={clsx(styles.revealsEdit, clickable && styles.clickBlock)}
      onPointerDownCapture={(e) => {
        pressedRef.current = e.target as Element;
      }}
      onClick={clickable ? onClick : undefined}
    >
      {children(
        <QuickEditButton
          label={label}
          onClick={onEdit}
          blockedReason={blockedReason}
          labelTooltip={false}
          fillsRow={clickable}
        />,
      )}
    </div>
  );
}

export default function QuickEditButton({
  label,
  onClick,
  blockedReason,
  size = "1",
  labelTooltip = true,
  fillsRow = false,
  dimmed = false,
  inline = false,
}: {
  label: string;
  onClick: () => void;
  blockedReason?: string | null;
  size?: "1" | "2";
  // Off where what it edits is plain; a blocked reason still shows.
  labelTooltip?: boolean;
  // Clicked from anywhere in its `QuickEditRow`, `QuickEditBlock` or
  // `editsOnClick` block, which has the hover state for both.
  fillsRow?: boolean;
  // Rests at half strength instead of hidden, where nothing reveals it.
  dimmed?: boolean;
  // Sits in a line of text without making it taller.
  inline?: boolean;
}) {
  return (
    <span className={clsx(styles.edit, dimmed && styles.dimmed)}>
      <Tooltip
        content={blockedReason ?? label}
        enabled={!!blockedReason || labelTooltip}
        // Why it can't be clicked shows wherever its row is pointed at.
        confineToTrigger={!blockedReason}
      >
        <IconButton
          type="button"
          size={size}
          variant="ghost"
          color="violet"
          radius="full"
          disabled={!!blockedReason}
          aria-label={label}
          className={fillsRow ? styles.rowTarget : undefined}
          style={inline ? undefined : { margin: 0 }}
          onClick={onClick}
        >
          <PiPencilSimple size={size === "2" ? 16 : 14} />
        </IconButton>
      </Tooltip>
    </span>
  );
}
