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

// A panel that slides in from an edge of the screen. Built on Radix Dialog,
// with the same composable primitives as Modal.

export type Side = "right" | "left" | "top" | "bottom";

export type Size = SharedSize<"sm" | "md" | "lg" | "xl"> | "full";

// Width for left/right drawers, height for top/bottom. "full" fills the
// viewport.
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

// setError shows an error at the top of Drawer.Body.
type DrawerContextValue = {
  error: string | null;
  errorDetails: string | null;
  setError: (error: string | null, details?: string | null) => void;
  bodyRef: React.RefObject<HTMLDivElement>;
};

const DrawerContext = createContext<DrawerContextValue | null>(null);

export function useDrawerContext(): DrawerContextValue {
  const ctx = useContext(DrawerContext);
  if (!ctx) {
    throw new Error("Drawer primitives must be rendered inside <Drawer.Root>.");
  }
  return ctx;
}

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
  // A new tracking type while open is tracked as a new drawer, as in Modal.
  const [tracked, setTracked] = useState(() => ({
    type: trackingEventModalType,
    uuid: uuidv4(),
  }));
  if (tracked.type !== trackingEventModalType) {
    setTracked({ type: trackingEventModalType, uuid: uuidv4() });
  }
  const drawerUuid = tracked.uuid;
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

  const trackOpen = useCallback(() => {
    if (trackingEventModalType === "") return;
    track("modal-open", {
      type: trackingEventModalType,
      source: trackingEventModalSource,
      eventGroupUuid: drawerUuid,
      ...allowlistedTrackingEventProps,
    });
  }, [
    trackingEventModalType,
    trackingEventModalSource,
    allowlistedTrackingEventProps,
    drawerUuid,
  ]);

  // Reported as a modal-open event, same as Modal.
  const prevOpenRef = useRef(false);
  const prevTypeRef = useRef(trackingEventModalType);
  useEffect(() => {
    const prevOpen = prevOpenRef.current;
    const prevType = prevTypeRef.current;
    prevOpenRef.current = open;
    prevTypeRef.current = trackingEventModalType;

    if (open && (!prevOpen || prevType !== trackingEventModalType)) {
      trackOpen();
    } else if (!open && prevOpen) {
      setError(null);
    }
  }, [open, trackingEventModalType, trackOpen, setError]);

  const ctx = useMemo<DrawerContextValue>(
    () => ({ error, errorDetails, setError, bodyRef }),
    [error, errorDetails, setError],
  );

  const ariaDescribedBy = hasDescription
    ? {}
    : { "aria-describedby": undefined };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content
        className={clsx(styles.drawer, styles[side])}
        // Sized by --drawer-size in the stylesheet, not Themes' 600px cap.
        maxWidth="none"
        style={{ "--drawer-size": getDrawerSize(side, size) } as CSSProperties}
        {...ariaDescribedBy}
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
            className={styles.headerDescription}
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
      <Dialog.Title size="5" mb="0" className={styles.title}>
        {children}
      </Dialog.Title>
    </Box>
  );
}

// For a description outside Drawer.Header.
function Description({ children }: { children: ReactNode }) {
  return (
    <Box flexShrink="0" px="6" mt="4">
      <Dialog.Description size="2" className={styles.description}>
        {children}
      </Dialog.Description>
    </Box>
  );
}

function Body({ children }: { children: ReactNode }) {
  const { bodyRef, error, errorDetails } = useDrawerContext();
  return (
    // Radix ScrollArea, as in Modal.Body; @/ui/ScrollArea adds edge fades.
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
