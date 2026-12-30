import {
  MouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  useRef,
} from "react";
import { Flex, IconButton } from "@radix-ui/themes";
import clsx from "clsx";
import { PiPencilSimple } from "react-icons/pi";
import Tooltip from "@/ui/Tooltip";
import styles from "./QuickEdit.module.scss";

/** Put on whatever should reveal its quick-edit buttons on hover. */
export const revealsQuickEdit = styles.revealsEdit;

/** Put on any other action that waits for its `revealsQuickEdit` block. */
export const revealedByQuickEdit = styles.edit;

/**
 * Put on a framed block edited by clicking anywhere in it, beside
 * `revealsQuickEdit`; its `QuickEditButton` takes `fillsRow`.
 */
export const editsOnClick = styles.clickFrame;

const OPEN_POPOVERS = ["dialog", "menu", "listbox"]
  .map(
    (role) =>
      `[data-radix-popper-content-wrapper] [role="${role}"][data-state="open"]`,
  )
  .join(", ");

const closesPopover = (e: ReactPointerEvent) =>
  Array.from(document.querySelectorAll(OPEN_POPOVERS)).some(
    (popover) => !popover.contains(e.currentTarget),
  );

const OWN_CLICK = "a, button, [data-quick-edit-skip], .rt-ScrollAreaScrollbar";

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

export type QuickEdit = {
  label: string;
  onEdit: () => void;
  /** Shown on the button; the block isn't clickable. */
  blockedReason?: string | null;
};

export function QuickEditBlock({
  label,
  onEdit,
  blockedReason = null,
  framed = false,
  className,
  children,
}: QuickEdit & {
  /** Tints its own box, and only where a click would edit. */
  framed?: boolean;
  className?: string;
  /** Mark anything else that keeps its own clicks `data-quick-edit-skip`. */
  children: (editButton: ReactNode) => ReactNode;
}) {
  const pressedRef = useRef<Element | null>(null);
  const closedPopoverRef = useRef(false);
  const clickable = !blockedReason;
  const onClick = (e: MouseEvent<HTMLDivElement, PointerEvent>) => {
    const target = e.target as Element;
    const block = e.currentTarget;
    // Portaled popovers bubble here too.
    if (!block.contains(target)) return;
    if (closedPopoverRef.current) return;
    // A tap is also what opens a tooltip.
    const ownClick =
      e.nativeEvent.pointerType === "mouse"
        ? OWN_CLICK
        : `${OWN_CLICK}, [data-state]`;
    // A drag clicks whatever it ends on, so where it started counts too.
    const hasOwnClick = [pressedRef.current, target].some((el) => {
      const control = el?.closest(ownClick);
      return !!control && block.contains(control);
    });
    if (hasOwnClick) return;
    // Dragging across text selects it.
    if (window.getSelection()?.isCollapsed === false) return;
    onEdit();
  };
  return (
    <div
      className={clsx(
        framed ? styles.framedBlock : styles.revealsEdit,
        clickable && (framed ? styles.clickable : styles.clickBlock),
        className,
      )}
      onPointerDownCapture={(e) => {
        pressedRef.current = e.target as Element;
        closedPopoverRef.current = closesPopover(e);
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
  const closedPopoverRef = useRef(false);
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
          onPointerDownCapture={(e) => {
            closedPopoverRef.current = fillsRow && closesPopover(e);
          }}
          onClick={(e) => {
            const fromKeyboard = e.detail === 0;
            if (closedPopoverRef.current && !fromKeyboard) return;
            onClick();
          }}
        >
          <PiPencilSimple size={size === "2" ? 16 : 14} />
        </IconButton>
      </Tooltip>
    </span>
  );
}
