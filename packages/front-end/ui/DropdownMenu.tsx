import {
  Box,
  Flex,
  DropdownMenu as RadixDropdownMenu,
  IconButton,
  Text,
  VisuallyHidden,
} from "@radix-ui/themes";
import type { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import { PiCaretDown, PiWarningFill } from "react-icons/pi";
import { BsThreeDotsVertical } from "react-icons/bs";
import clsx from "clsx";
import React, {
  forwardRef,
  ReactElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  createContext,
  useContext,
} from "react";
import { createPortal } from "react-dom";
import { GBPosition, Position } from "@/components/Icons";
import LoadingSpinner from "@/components/LoadingSpinner";
import Button from "@/ui/Button";
import Tooltip from "@/ui/Tooltip";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { radixSize, Size } from "@/ui/sizes";

type AllowedChildren = string | React.ReactNode;

type DropdownVisibilityContextType = {
  hideDropdown: () => void;
  showDropdown: () => void;
  closeDropdown: () => void;
};

const DropdownVisibilityContext =
  createContext<DropdownVisibilityContextType | null>(null);

type DropdownProps = {
  trigger: React.ReactNode;
  triggerClassName?: string;
  triggerStyle?: React.CSSProperties;
  menuPlacement?: "start" | "center" | "end";
  // Preferred side to open toward. Radix auto-flips to the opposite side on
  // collision, so e.g. "top" opens upward when there's room, else downward.
  menuSide?: "top" | "right" | "bottom" | "left";
  menuWidth?: "full" | number;
  menuMaxHeight?: number | string;
  menuZIndex?: number;
  children: AllowedChildren;
  color?: RadixDropdownMenu.ContentProps["color"];
  variant?: RadixDropdownMenu.ContentProps["variant"];
  open?: boolean;
  onOpenChange?: (o: boolean) => void;
  disabled?: boolean;
  modal?: boolean; // blocks clicks underneath the menu
  /** Called when the menu closes and would return focus to the trigger — call
   * e.preventDefault() to leave focus alone (e.g. when the selected item opens a
   * popover that should keep focus). */
  onCloseAutoFocus?: React.ComponentProps<
    typeof RadixDropdownMenu.Content
  >["onCloseAutoFocus"];
  menuSideOffset?: number;
  menuAlignOffset?: number;
  menuClassName?: string;
} & MarginProps;

const MORE_ICON_SIZES = { sm: 14, md: 16, lg: 18 };

/** The ⋮ button that opens a menu: a DropdownMenu `trigger`, named by `label`. */
export const MoreMenuTrigger = forwardRef<
  HTMLButtonElement,
  Omit<
    React.ComponentPropsWithoutRef<typeof IconButton>,
    "children" | "size" | "aria-label"
  > & {
    label: string;
    size?: Size<"sm" | "md" | "lg">;
  }
>(function MoreMenuTrigger({ label, size = "md", ...props }, ref) {
  return (
    <IconButton
      ref={ref}
      variant="ghost"
      color="gray"
      radius="full"
      size={radixSize(size)}
      highContrast
      aria-label={label}
      {...props}
    >
      <BsThreeDotsVertical size={MORE_ICON_SIZES[size]} />
    </IconButton>
  );
});

// A column holding a RowMenuTrigger: the button plus the cell's padding.
export const ROW_MENU_COLUMN_WIDTH = 46;

/** A table row's ⋮ menu: small, inside the cell's padding rather than the ghost
 * button's outset. */
export const RowMenuTrigger = forwardRef<
  HTMLButtonElement,
  Omit<React.ComponentPropsWithoutRef<typeof MoreMenuTrigger>, "size">
>(function RowMenuTrigger({ style, ...props }, ref) {
  return (
    <MoreMenuTrigger
      ref={ref}
      size="sm"
      style={{ margin: 0, ...style }}
      {...props}
    />
  );
});

export function DropdownMenu({
  trigger,
  triggerClassName,
  triggerStyle,
  menuPlacement = "start",
  menuSide = "bottom",
  menuWidth,
  menuMaxHeight,
  menuZIndex,
  children,
  color,
  variant,
  disabled,
  open,
  onOpenChange,
  modal = false,
  onCloseAutoFocus,
  menuSideOffset,
  menuAlignOffset,
  menuClassName,
  ...props
}: DropdownProps) {
  const triggerComponent =
    typeof trigger === "string" ? (
      <Button
        icon={disabled ? undefined : <PiCaretDown />}
        iconPosition="right"
      >
        {trigger}
      </Button>
    ) : (
      trigger
    );

  // Keep the public API uncontrolled unless `open` is provided. The wrapper
  // owns uncontrolled state so confirmation flows can close the Radix root.
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const resolvedOpen = open ?? uncontrolledOpen;
  const handleOpenChange = (nextOpen: boolean) => {
    if (open === undefined) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };

  // isHidden/isHiddenWithDelay: keep the menu mounted but invisible while a
  // confirmation Modal is open above it (avoids remounting the Modal mid-flow).
  const [isHidden, setIsHidden] = useState(false);
  const [isHiddenWithDelay, setIsHiddenWithDelay] = useState(false);
  useEffect(() => {
    if (isHidden) {
      setIsHiddenWithDelay(true);
      return;
    }
    if (!isHiddenWithDelay) return;
    const timer = setTimeout(() => setIsHiddenWithDelay(false), 500);
    return () => clearTimeout(timer);
  }, [isHidden, isHiddenWithDelay]);

  const hideDropdown = () => setIsHidden(true);
  const showDropdown = () => setIsHidden(false);
  const closeDropdown = () => {
    setIsHidden(false);
    handleOpenChange(false);
  };

  // z-index has to land on the Popper wrapper; it owns the stacking context.
  const contentRef = useCallback(
    (node: HTMLDivElement | null) => {
      const zIndex = menuZIndex ?? (modal ? 9999 : null);
      if (zIndex === null || !node) return;
      let el: HTMLElement | null = node.parentElement;
      while (el) {
        if (el.hasAttribute("data-radix-popper-content-wrapper")) {
          el.style.zIndex = String(zIndex);
          return;
        }
        el = el.parentElement;
      }
    },
    [menuZIndex, modal],
  );

  return (
    <DropdownVisibilityContext.Provider
      value={{ hideDropdown, showDropdown, closeDropdown }}
    >
      {modal && resolvedOpen && !isHidden
        ? createPortal(
            <div
              style={{ position: "fixed", inset: 0, zIndex: 9998 }}
              onClick={() => handleOpenChange(false)}
            />,
            document.body,
          )
        : null}
      <RadixDropdownMenu.Root
        {...props}
        modal={false}
        open={resolvedOpen}
        onOpenChange={handleOpenChange}
      >
        <RadixDropdownMenu.Trigger
          className={triggerClassName}
          style={triggerStyle}
          disabled={disabled}
          // A tap on iOS sends a late mousedown after the menu has opened. With
          // the trigger not focusable by tap, Safari focuses a focusable
          // ancestor instead, such as a tab list, and the menu closes.
          onMouseDown={(e) => e.preventDefault()}
        >
          {triggerComponent}
        </RadixDropdownMenu.Trigger>
        <RadixDropdownMenu.Content
          side={menuSide}
          // Only when set: an explicit undefined would replace Radix Themes'
          // default sideOffset of 4 with 0.
          {...(menuSideOffset === undefined
            ? {}
            : { sideOffset: menuSideOffset })}
          {...(menuAlignOffset === undefined
            ? {}
            : { alignOffset: menuAlignOffset })}
          ref={contentRef}
          align={menuPlacement}
          color={color}
          variant={variant}
          onCloseAutoFocus={onCloseAutoFocus}
          className={
            clsx(
              menuWidth === "full" && "dropdown-content-width-full",
              menuClassName,
            ) || undefined
          }
          style={{
            width: typeof menuWidth === "number" ? menuWidth : undefined,
            maxHeight: menuMaxHeight,
            visibility: isHiddenWithDelay ? "hidden" : "visible",
          }}
        >
          {children}
        </RadixDropdownMenu.Content>
      </RadixDropdownMenu.Root>
    </DropdownVisibilityContext.Provider>
  );
}

type DropdownContentProps = {
  children: AllowedChildren;
  trigger: AllowedChildren;
  triggerClassName?: string;
} & MarginProps;

/**
 * A control inside the menu, such as a Select. Radix's arrow keys only move
 * between items (and Tab is blocked in a menu), so this adds the control to
 * their path.
 */
export function DropdownMenuField({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const field = ref.current;
    const menu = field?.closest<HTMLElement>('[role="menu"]');
    if (!field || !menu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const control = field.querySelector<HTMLElement>(
        "button:not(:disabled), input:not(:disabled)",
      );
      if (!control) return;
      const stops = [
        ...menu.querySelectorAll<HTMLElement>(
          '[role="menuitem"]:not([data-disabled])',
        ),
        control,
      ].sort((a, b) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
          ? -1
          : 1,
      );
      const from = stops.findIndex((el) => el === document.activeElement);
      const to = stops[from + (e.key === "ArrowDown" ? 1 : -1)];
      // Item to item is left to Radix.
      if (from === -1 || !to || (stops[from] !== control && to !== control)) {
        return;
      }
      // Capture phase: runs before Radix, and before a Select opens on the key.
      e.preventDefault();
      e.stopPropagation();
      to.focus();
    };
    menu.addEventListener("keydown", onKeyDown, true);
    return () => menu.removeEventListener("keydown", onKeyDown, true);
  }, []);
  return <div ref={ref}>{children}</div>;
}

export function DropdownSubMenu({
  children,
  trigger,
  triggerClassName,
  ...props
}: DropdownContentProps) {
  return (
    <RadixDropdownMenu.Sub>
      <RadixDropdownMenu.SubTrigger className={triggerClassName}>
        {trigger}
      </RadixDropdownMenu.SubTrigger>
      <RadixDropdownMenu.SubContent {...props}>
        {children}
      </RadixDropdownMenu.SubContent>
    </RadixDropdownMenu.Sub>
  );
}

type DropdownItemProps = {
  children: AllowedChildren;
  className?: string;
  disabled?: boolean;
  onClick?: (event: Event) => Promise<void> | void;
  // Keeps the menu open while an async onClick runs, so a failure shows on
  // this item, and closes it on success.
  keepOpenWhileLoading?: boolean;
  color?: "red" | "default";
  shortcut?: RadixDropdownMenu.ItemProps["shortcut"];
  tooltip?: string;
  tooltipSide?: "top" | "right" | "bottom" | "left";
  /**
   * Typeahead text (Radix's textValue); defaults to the item's text content.
   */
  textValue?: string;
  confirmation?: {
    submit: () => Promise<void> | void;
    getConfirmationContent?: (
      close: () => void,
    ) => Promise<string | ReactElement | null>;
    confirmationTitle: string;
    cta: string;
    ctaColor?: "red" | "violet";
    hideDropdown?: () => void;
    showDropdown?: () => void;
    closeDropdown?: () => void;
  };
  style?: React.CSSProperties;
} & MarginProps;

export function DropdownMenuItem({
  children,
  disabled = false,
  shortcut,
  color,
  onClick,
  confirmation,
  tooltip,
  tooltipSide = "bottom",
  keepOpenWhileLoading = false,
  ...props
}: DropdownItemProps) {
  if (color === "default") {
    color = undefined;
  }
  const visibilityContext = useContext(DropdownVisibilityContext);
  const [confirming, setConfirming] = useState(false);
  const [confirmationContent, setConfirmationContent] = useState<
    string | ReactElement | null
  >(null);

  const [error, setError] = useState<null | string>(null);
  const [loading, setLoading] = useState(false);

  // Get hideDropdown, showDropdown, and closeDropdown from confirmation prop or context
  // Context is the primary source (provided by DropdownMenu), but can be overridden
  const hideDropdown =
    confirmation?.hideDropdown ?? visibilityContext?.hideDropdown;
  const showDropdown =
    confirmation?.showDropdown ?? visibilityContext?.showDropdown;
  const closeDropdown =
    confirmation?.closeDropdown ?? visibilityContext?.closeDropdown;

  const handleClose = useCallback(() => {
    setConfirming(false);
    showDropdown?.();
    closeDropdown?.();
  }, [showDropdown, closeDropdown]);

  useEffect(() => {
    if (!confirming || !confirmation || !confirmation.getConfirmationContent)
      return;
    confirmation
      .getConfirmationContent(handleClose)
      .then((c) => setConfirmationContent(c))
      .catch((e) => console.error(e));
  }, [confirming, confirmation, handleClose]);

  const menuItem = (
    <RadixDropdownMenu.Item
      // Stays enabled after an error, so selecting it again retries.
      disabled={disabled || !!loading}
      onSelect={async (event) => {
        if (confirmation) {
          // Prevent Radix from closing the menu so the confirmation modal can
          // appear above it without unmounting the dropdown mid-flow.
          event.preventDefault();
          if (!hideDropdown || !showDropdown) {
            console.error(
              "confirmation requires hideDropdown and showDropdown. Ensure DropdownMenuItem is used within a DropdownMenu component.",
            );
            return;
          }
          hideDropdown();
          setConfirming(true);
          return;
        }
        if (onClick) {
          if (keepOpenWhileLoading) event.preventDefault();
          setError(null);
          setLoading(true);
          try {
            await onClick(event);
            if (keepOpenWhileLoading) closeDropdown?.();
          } catch (e) {
            setError(e.message);
            console.error(e);
          }
          setLoading(false);
        }
      }}
      color={color}
      shortcut={shortcut}
      {...props}
      // The error renders as a second line, past the item's fixed height.
      style={
        error
          ? { height: "auto", paddingBlock: "var(--space-1)", ...props.style }
          : props.style
      }
    >
      {loading || error ? (
        <Flex as="div" direction="column">
          <Flex as="div" justify="between" align="center">
            <Box as="span" className={loading ? "font-italic" : ""}>
              {children}
            </Box>
            <Box width="14px" className="ml-3">
              {loading ? <LoadingSpinner /> : null}
              {error ? (
                <PiWarningFill color="var(--red-11)" aria-hidden />
              ) : null}
            </Box>
          </Flex>
          {error ? (
            // Visible text, not a hover tooltip, so keyboard and touch users
            // get the reason too.
            <Text
              as="div"
              size="1"
              color="red"
              style={{ whiteSpace: "normal", maxWidth: 280 }}
            >
              {error}
            </Text>
          ) : null}
        </Flex>
      ) : (
        children
      )}
    </RadixDropdownMenu.Item>
  );

  return (
    <>
      {/* A menu item's children are presentational, so a live region inside
          it may not be announced. This one sits outside the menu. */}
      {error
        ? createPortal(
            <VisuallyHidden role="alert">{error}</VisuallyHidden>,
            document.body,
          )
        : null}
      {confirmation && confirming && (
        <ModalStandard
          trackingEventModalType=""
          header={confirmation.confirmationTitle}
          close={handleClose}
          open={true}
          cta={confirmation.cta}
          ctaColor={confirmation.ctaColor ?? "red"}
          submit={confirmation.submit}
        >
          {confirmationContent ?? "Are you sure? This action cannot be undone."}
        </ModalStandard>
      )}
      {tooltip ? (
        <Tooltip content={tooltip} side={tooltipSide}>
          {menuItem}
        </Tooltip>
      ) : (
        menuItem
      )}
    </>
  );
}

type MoveAction = () => void | Promise<void>;

/**
 * Reorders an item in its list. "Up" and "Down" are disabled without a handler;
 * "To top" and "To bottom" are left out.
 */
export function DropdownMoveSubMenu({
  trigger,
  horizontal = false,
  onMoveToTop,
  onMoveUp,
  onMoveDown,
  onMoveToBottom,
}: {
  trigger: AllowedChildren;
  // The list runs left to right.
  horizontal?: boolean;
  onMoveToTop?: MoveAction;
  onMoveUp?: MoveAction;
  onMoveDown?: MoveAction;
  onMoveToBottom?: MoveAction;
}) {
  if (!onMoveToTop && !onMoveUp && !onMoveDown && !onMoveToBottom) return null;

  const item = (position: Position, label: string, onMove?: MoveAction) => (
    <DropdownMenuItem disabled={!onMove} onClick={onMove}>
      <Flex align="center" gap="2">
        <GBPosition
          position={position}
          horizontal={horizontal}
          dimmed={!onMove}
        />
        {label}
      </Flex>
    </DropdownMenuItem>
  );

  return (
    <DropdownSubMenu trigger={trigger}>
      {onMoveToTop
        ? item("first", horizontal ? "To start" : "To top", onMoveToTop)
        : null}
      {item("before", horizontal ? "Left" : "Up", onMoveUp)}
      {item("after", horizontal ? "Right" : "Down", onMoveDown)}
      {onMoveToBottom
        ? item("last", horizontal ? "To end" : "To bottom", onMoveToBottom)
        : null}
    </DropdownSubMenu>
  );
}

type DropdownMenuLabelProps = React.ComponentProps<
  typeof RadixDropdownMenu.Label
> & {
  textStyle?: React.CSSProperties;
  textSize?: Size<"sm" | "md" | "lg" | "xl">;
  textColor?: React.ComponentProps<typeof Text>["color"];
};

export function DropdownMenuLabel({
  children,
  textStyle,
  textSize,
  textColor = "gray",
  ...props
}: DropdownMenuLabelProps): JSX.Element {
  return (
    <RadixDropdownMenu.Label {...props}>
      <Text
        color={textColor}
        size={textSize !== undefined ? radixSize(textSize) : undefined}
        style={textStyle}
      >
        {children}
      </Text>
    </RadixDropdownMenu.Label>
  );
}

export function DropdownMenuSeparator() {
  return <RadixDropdownMenu.Separator />;
}

export function DropdownMenuGroup({
  children,
  label,
  ...props
}: React.ComponentProps<typeof RadixDropdownMenu.Group> & {
  label?: string;
}): JSX.Element {
  return (
    <RadixDropdownMenu.Group {...props}>
      {label && <DropdownMenuLabel>{label}</DropdownMenuLabel>}
      {children}
    </RadixDropdownMenu.Group>
  );
}
