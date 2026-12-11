import {
  Box,
  Dialog,
  Flex,
  IconButton,
  ScrollArea,
  Separator,
} from "@radix-ui/themes";
import clsx from "clsx";
import {
  ComponentProps,
  createContext,
  CSSProperties,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PiX } from "react-icons/pi";
import { v4 as uuidv4 } from "uuid";
import track from "@/services/track";
import ErrorDisplay from "@/ui/ErrorDisplay";
import { TrackingEventModalProps } from "@/ui/Modal";
import { focusFirstField } from "@/ui/Modal/Patterns/ModalStandard";
import { Size as SharedSize } from "@/ui/sizes";
import styles from "./Drawer.module.scss";

// ---------------------------------------------------------------------------
// Drawer — a panel that slides in from an edge of the screen, over the page.
//
// Use it when the work needs more room than a Modal gives, or when the page
// behind it is worth keeping in view. Like Modal it is a set of composable
// primitives: <Drawer.Root>, <Drawer.Header>, <Drawer.Title>, <Drawer.Body>,
// <Drawer.Footer>, <Drawer.Close>. A layout that needs more than one scrolling
// column can put its own flex box where the Body would go.
//
// It is Radix Themes' Dialog underneath, so focus is trapped, the page behind
// does not scroll, Escape closes it, and it renders in a themed portal.
// ---------------------------------------------------------------------------

export type Side = "right" | "left" | "top" | "bottom";

// "full" is not a step on the t-shirt scale: it fills the viewport along the
// drawer's axis.
export type Size = SharedSize<"sm" | "md" | "lg" | "xl"> | "full";

// A drawer does not use the shared Radix map: its size is a length along one
// axis (width from the left or right, height from the top or bottom), not a
// step on the control scale.
const SIDE_SIZES: Record<Size, string> = {
  sm: "400px",
  md: "560px",
  lg: "800px",
  xl: "1120px",
  full: "100vw",
};
const EDGE_SIZES: Record<Size, string> = {
  sm: "25vh",
  md: "40vh",
  lg: "60vh",
  xl: "80vh",
  full: "100vh",
};

function getDrawerSize(side: Side, size: Size): string {
  return side === "left" || side === "right"
    ? SIDE_SIZES[size]
    : EDGE_SIZES[size];
}

// ---------------------------------------------------------------------------
// Context shared between primitives.
//
// Drawer.Root owns the error state so Drawer.Body can show an error without
// the consumer wiring anything up: pass `setError` from useDrawerContext() to
// a Button's `setError`, or call it from a handler.
// ---------------------------------------------------------------------------

type DrawerContextValue = {
  side: Side;
  error: string | null;
  errorDetails: string | null;
  setError: (error: string | null, details?: string | null) => void;
  scrollBodyToTop: () => void;
  bodyRef: React.RefObject<HTMLDivElement>;
  close: () => void;
};

const DrawerContext = createContext<DrawerContextValue | null>(null);

export function useDrawerContext(): DrawerContextValue {
  const ctx = useContext(DrawerContext);
  if (!ctx) {
    throw new Error("Drawer primitives must be rendered inside <Drawer.Root>.");
  }
  return ctx;
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------

type RootProps = TrackingEventModalProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The edge of the screen the drawer slides in from. */
  side?: Side;
  /** Width from the left or right; height from the top or bottom. */
  size?: Size;
  /** Escape and a click outside close the drawer. */
  dismissible?: boolean;
  hasDescription?: boolean;
  /** Replaces the default of focusing the first field. */
  onOpenAutoFocus?: ComponentProps<typeof Dialog.Content>["onOpenAutoFocus"];
  children: ReactNode;
};

function Root({
  open,
  onOpenChange,
  side = "right",
  size = "md",
  dismissible = true,
  hasDescription = true,
  onOpenAutoFocus,
  trackingEventModalType,
  trackingEventModalSource,
  allowlistedTrackingEventProps = {},
  children,
}: RootProps) {
  const [drawerUuid] = useState(uuidv4());
  const [error, setErrorMessage] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const setError = useCallback(
    (message: string | null, details: string | null = null) => {
      setErrorMessage(message);
      setErrorDetails(details);
    },
    [],
  );

  const scrollBodyToTop = useCallback(() => {
    setTimeout(() => {
      bodyRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    }, 50);
  }, []);

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);

  // Tracked as a modal, so drawers and modals report through one event.
  const prevOpenRef = useRef(false);
  useEffect(() => {
    const prevOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open && !prevOpen) {
      if (trackingEventModalType !== "") {
        track("modal-open", {
          type: trackingEventModalType,
          source: trackingEventModalSource,
          eventGroupUuid: drawerUuid,
          ...allowlistedTrackingEventProps,
        });
      }
    } else if (!open && prevOpen) {
      setError(null);
    }
    // Tracking props are read when the drawer opens, not watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const ctx = useMemo<DrawerContextValue>(
    () => ({
      side,
      error,
      errorDetails,
      setError,
      scrollBodyToTop,
      bodyRef,
      close,
    }),
    [side, error, errorDetails, setError, scrollBodyToTop, close],
  );

  const ariaDescribedBy = hasDescription
    ? {}
    : { "aria-describedby": undefined };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content
        className={clsx(styles.drawer, styles[side])}
        // Themes caps a dialog at 600px and sizes it by props; the stylesheet
        // sizes the drawer instead, from --drawer-size.
        maxWidth="none"
        style={{ "--drawer-size": getDrawerSize(side, size) } as CSSProperties}
        {...ariaDescribedBy}
        // Radix would focus the close button and pop its focus ring; prefer
        // the first field, else the drawer itself.
        onOpenAutoFocus={onOpenAutoFocus ?? focusFirstField}
        onEscapeKeyDown={(e) => {
          if (!dismissible) e.preventDefault();
        }}
        onPointerDownOutside={(e) => {
          if (!dismissible) e.preventDefault();
        }}
      >
        <DrawerContext.Provider value={ctx}>{children}</DrawerContext.Provider>
      </Dialog.Content>
    </Dialog.Root>
  );
}

// ---------------------------------------------------------------------------
// Header — a fixed block at the top, closed off by a hairline: the title on
// the left with an optional description under it, then any actions (a ⋮ menu,
// say), then the close button.
// ---------------------------------------------------------------------------

function Header({
  children,
  description,
  showCloseButton = true,
}: {
  children: ReactNode;
  /** A line under the title. Pair it with `hasDescription` on the Root. */
  description?: ReactNode;
  /** The corner close. Leave it off only when the footer has a way out. */
  showCloseButton?: boolean;
}) {
  const { close } = useDrawerContext();
  return (
    <Flex
      flexShrink="0"
      justify="between"
      align="start"
      gap="3"
      px="6"
      pt="5"
      pb="4"
      className={styles.header}
    >
      <Box flexGrow="1" minWidth="0">
        <Flex justify="between" align="center" gap="3">
          {children}
        </Flex>
        {description ? (
          <Dialog.Description
            size="1"
            mt="1"
            style={{ color: "var(--color-text-low)" }}
          >
            {description}
          </Dialog.Description>
        ) : null}
      </Box>
      {showCloseButton ? (
        <Dialog.Close>
          <IconButton
            variant="ghost"
            color="gray"
            radius="full"
            size="2"
            highContrast
            aria-label="Close"
            // Driven explicitly, like a footer's Cancel.
            onClick={close}
          >
            <PiX size={18} />
          </IconButton>
        </Dialog.Close>
      ) : null}
    </Flex>
  );
}

function Title({ children }: { children: ReactNode }) {
  return (
    <Box flexGrow="1" minWidth="0">
      <Dialog.Title size="5" mb="0" style={{ color: "var(--color-text-high)" }}>
        {children}
      </Dialog.Title>
    </Box>
  );
}

// A description outside the header, for a drawer with no Header.
function Description({ children }: { children: ReactNode }) {
  return (
    <Box flexShrink="0" px="6" mt="4">
      <Dialog.Description size="2" style={{ color: "var(--color-text-mid)" }}>
        {children}
      </Dialog.Description>
    </Box>
  );
}

// ---------------------------------------------------------------------------
// Body — the scrollable area, which takes whatever height the header and
// footer leave. Shows an ErrorDisplay when setError has been called.
// ---------------------------------------------------------------------------

function Body({ children }: { children: ReactNode }) {
  const { bodyRef, error, errorDetails } = useDrawerContext();
  return (
    // The Radix ScrollArea, as Modal.Body uses it: the drawer scrolls exactly
    // like a modal, and @/ui/ScrollArea adds edge fades a dialog does not want.
    <ScrollArea
      type="auto"
      ref={bodyRef}
      scrollbars="vertical"
      className={styles.bodyScrollArea}
    >
      <Box className={styles.body}>
        {error && <ErrorDisplay error={error} details={errorDetails} mb="5" />}
        {children}
      </Box>
    </ScrollArea>
  );
}

// ---------------------------------------------------------------------------
// Footer — a fixed row at the bottom, under a separator. Consumers render
// whatever buttons they need as children.
// ---------------------------------------------------------------------------

function Footer({
  children,
  justify = "end",
  align = "center",
}: {
  children: ReactNode;
  justify?: "start" | "center" | "end" | "between";
  align?: "start" | "center" | "end" | "baseline" | "stretch";
}) {
  return (
    <Box flexShrink="0">
      <Separator size="4" />
      <Flex gap="3" justify={justify} align={align} px="6" py="4">
        {children}
      </Flex>
    </Box>
  );
}

// Re-export the Radix Close so consumers can do
// <Drawer.Close><Button .../></Drawer.Close>.
const Close = Dialog.Close;

const Drawer = {
  Root,
  Header,
  Title,
  Description,
  Body,
  Footer,
  Close,
};

export default Drawer;
