import {
  cloneElement,
  createContext,
  forwardRef,
  isValidElement,
  MouseEvent,
  PointerEvent,
  ReactNode,
  useContext,
  useRef,
  useState,
} from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import {
  Text as RadixText,
  Theme,
  TooltipProps as RadixTooltipProps,
} from "@radix-ui/themes";
import clsx from "clsx";

type TooltipProps = Omit<
  RadixTooltipProps,
  "width" | "minWidth" | "maxWidth"
> & {
  width?: string;
  minWidth?: string;
  maxWidth?: string;
  enabled?: boolean;
  // Keeps the trigger mounted, and so its focus, as `enabled` changes.
  keepTrigger?: boolean;
  // Opens only over the trigger's own box, not a pseudo-element stretched
  // from it (e.g. one that makes a whole row click the trigger).
  confineToTrigger?: boolean;
  // A tap on the trigger toggles the tooltip, as hovering does with a mouse,
  // unless the tap lands in a control that acts on it (an enabled button, link,
  // field, tab, menu item or select), whether inside the trigger or around it.
  // Turn off for a trigger that acts on a tap some other way.
  touchReveal?: boolean;
};

// Radix closes a tooltip on the click that follows a tap; one this soon after
// a tap that opened it is that click.
const TAP_CLICK_MS = 600;

const ACTS_ON_TAP = [
  "a[href]",
  "button:not(:disabled):not([aria-disabled='true'])",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "[role='button']:not([aria-disabled='true'])",
  "[role='link']",
  "[role='switch']:not(:disabled):not([aria-disabled='true'])",
  "[role='checkbox']:not(:disabled):not([aria-disabled='true'])",
  "[role='combobox']:not(:disabled)",
  "[role='tab']:not(:disabled)",
  "[role='menuitem']:not([aria-disabled='true'])",
  "[role='option']:not([aria-disabled='true'])",
  // react-select's control, which opens its menu
  "[class*='__control']",
].join(",");

// A tap acts when it lands in a control, or in a label the trigger is or
// holds. A tooltip inside a label, such as an info icon beside a checkbox's
// text, shows on a tap instead of toggling the control: it returns "label".
function tapActs({
  target,
  currentTarget,
}: PointerEvent<HTMLElement>): boolean | "label" {
  const el = target as Element;
  if (el.closest?.(ACTS_ON_TAP)) return true;
  const label = el.closest?.("label");
  if (!label) return false;
  return label !== currentTarget && label.contains(currentTarget)
    ? "label"
    : true;
}

/**
 * Where tooltips inside portal to, by default `body`. A layer drawn over the
 * page in its own stacking context (e.g. the sidebar drawer) provides itself,
 * so its tooltips paint in it instead of under it.
 */
export const TooltipContainerContext = createContext<HTMLElement | null>(null);

type PointerHandler = (event: PointerEvent<HTMLElement>) => void;

function overOwnBox({
  currentTarget,
  clientX,
  clientY,
}: PointerEvent<HTMLElement>) {
  const box = currentTarget.getBoundingClientRect();
  // A trigger with no box of its own can't be told apart from what's around it.
  if (!box.width && !box.height) return true;
  return (
    clientX >= box.left &&
    clientX <= box.right &&
    clientY >= box.top &&
    clientY <= box.bottom
  );
}

const Tooltip = forwardRef<HTMLDivElement, TooltipProps>(
  (
    {
      children,
      content,
      enabled = true,
      keepTrigger = false,
      confineToTrigger = true,
      touchReveal = true,
      open,
      defaultOpen,
      onOpenChange,
      delayDuration,
      disableHoverableContent,
      container,
      forceMount,
      width,
      minWidth,
      maxWidth = "360px",
      className,
      style,
      ...contentProps
    },
    ref,
  ) => {
    const contextContainer = useContext(TooltipContainerContext);
    const [shown, setShown] = useState(false);
    const isOpen = enabled && (open ?? shown);
    const setOpen = (next: boolean) => {
      if (!enabled) return;
      setShown(next);
      onOpenChange?.(next);
    };
    // Radix ignores touch, so a tap would open nothing. Whether the tooltip
    // was open as the tap began: the press also closes it as an outside one.
    const openAtTapRef = useRef(false);
    const tappedAtRef = useRef(0);
    const blockLabelClickRef = useRef(false);
    // Otherwise a tooltip disabled while open reopens, unhovered, when enabled.
    if (!enabled && shown) setShown(false);

    if (!enabled && !keepTrigger) {
      return <>{children}</>;
    }

    const trigger =
      confineToTrigger &&
      isValidElement<{ onPointerMove?: PointerHandler }>(children)
        ? cloneElement(children, {
            onPointerMove: (event: PointerEvent<HTMLElement>) => {
              children.props.onPointerMove?.(event);
              if (overOwnBox(event)) return;
              event.preventDefault();
              setShown(false);
            },
          })
        : children;

    // Radix Themes' Tooltip, but its text is a div rather than a p, so the
    // content can hold blocks (rows, lists, paragraphs) without invalid
    // nesting or a paragraph's trailing margin.
    return (
      <TooltipPrimitive.Root
        open={isOpen}
        defaultOpen={defaultOpen}
        onOpenChange={(next) => {
          if (!next && Date.now() - tappedAtRef.current < TAP_CLICK_MS) return;
          setOpen(next);
        }}
        delayDuration={delayDuration}
        disableHoverableContent={disableHoverableContent}
      >
        <TooltipPrimitive.Trigger
          asChild
          {...(touchReveal && {
            onPointerDown: (event: PointerEvent<HTMLElement>) => {
              if (event.pointerType === "touch") openAtTapRef.current = isOpen;
            },
            onPointerUp: (event: PointerEvent<HTMLElement>) => {
              if (event.pointerType !== "touch") return;
              const acts = tapActs(event);
              if (acts === true) return;
              blockLabelClickRef.current = acts === "label";
              tappedAtRef.current = Date.now();
              setOpen(!openAtTapRef.current);
            },
            onClick: (event: MouseEvent<HTMLElement>) => {
              if (!blockLabelClickRef.current) return;
              blockLabelClickRef.current = false;
              event.preventDefault();
            },
          })}
        >
          {trigger}
        </TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal
          container={container ?? contextContainer ?? undefined}
          forceMount={forceMount}
        >
          <Theme asChild>
            <TooltipPrimitive.Content
              sideOffset={4}
              collisionPadding={10}
              {...contentProps}
              ref={ref}
              className={clsx("rt-TooltipContent", className)}
              style={{ width, minWidth, maxWidth, ...style }}
            >
              <RadixText as="div" size="1" className="rt-TooltipText">
                {content}
              </RadixText>
              <TooltipPrimitive.Arrow className="rt-TooltipArrow" />
            </TooltipPrimitive.Content>
          </Theme>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    );
  },
);

Tooltip.displayName = "Tooltip";
// It allows block content, so it brings its own provider rather than relying on
// Radix Themes': mount this once around the app.
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <TooltipPrimitive.Provider delayDuration={200}>
      {children}
    </TooltipPrimitive.Provider>
  );
}

export default Tooltip;
