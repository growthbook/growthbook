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
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { PiX } from "react-icons/pi";
import { PHONE_QUERY } from "@/components/Layout/constants";
import useMediaQuery from "@/hooks/useMediaQuery";
import useVisibleViewport from "@/hooks/useVisibleViewport";
import {
  focusFirstField,
  TrackingEventModalProps,
  useDialogTracking,
} from "@/ui/internal/dialog";
import { Fill, Size as SharedSize } from "@/ui/sizes";
import styles from "./Drawer.module.scss";

// A panel that slides in from an edge of the screen. Built on Radix Dialog,
// with the same tracking and focus behavior as Modal. On a phone every drawer
// rises from the bottom instead: sm and md as a sheet, larger ones over the
// whole screen.

export type Side = "right" | "left" | "top" | "bottom";

export type Size = SharedSize<"sm" | "md" | "lg" | "xl"> | Fill;

// "fill" takes over the window, as Modal's does.
const WIDTHS: Record<Size, string> = {
  sm: "400px",
  md: "560px",
  lg: "800px",
  xl: "1120px",
  fill: "100%",
};
const HEIGHTS: Record<Size, string> = {
  sm: "25dvh",
  md: "40dvh",
  lg: "60dvh",
  xl: "80dvh",
  fill: "100%",
};

// On a phone these take the whole screen; smaller drawers are a sheet.
const FULL_SCREEN_ON_PHONE = new Set<Size>(["lg", "xl", "fill"]);

function getDrawerSize(side: Side, size: Size): string {
  return side === "left" || side === "right" ? WIDTHS[size] : HEIGHTS[size];
}

// Each rendered description registers its id, so the drawer is described by
// exactly the descriptions on screen and Radix never points at a missing one.
// A layout effect, so the link is in place before Radix moves focus in.
const DescriptionsContext = createContext<{
  add: (id: string) => void;
  remove: (id: string) => void;
}>({ add: () => {}, remove: () => {} });

function DescriptionText(
  props: Omit<ComponentProps<typeof Dialog.Description>, "id">,
) {
  const { add, remove } = useContext(DescriptionsContext);
  const id = useId();
  useLayoutEffect(() => {
    add(id);
    return () => remove(id);
  }, [add, remove, id]);
  return <Dialog.Description {...props} id={id} />;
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
  onOpenAutoFocus,
  trackingEventModalType,
  trackingEventModalSource,
  allowlistedTrackingEventProps,
  children,
}: RootProps) {
  useDialogTracking(open, {
    trackingEventModalType,
    trackingEventModalSource,
    allowlistedTrackingEventProps,
  });

  const [descriptionIds, setDescriptionIds] = useState<string[]>([]);
  const add = useCallback(
    (id: string) => setDescriptionIds((ids) => [...ids, id]),
    [],
  );
  const remove = useCallback(
    (id: string) => setDescriptionIds((ids) => ids.filter((i) => i !== id)),
    [],
  );
  const descriptions = useMemo(() => ({ add, remove }), [add, remove]);
  // Keeps a phone sheet above the on-screen keyboard.
  const sheetVars = useVisibleViewport(open);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content
        className={clsx(
          styles.drawer,
          styles[side],
          FULL_SCREEN_ON_PHONE.has(size) && styles.phoneFullScreen,
        )}
        // Sized by --drawer-size in the stylesheet, not Themes' 600px cap.
        maxWidth="none"
        style={
          {
            "--drawer-size": getDrawerSize(side, size),
            ...sheetVars,
          } as CSSProperties
        }
        aria-describedby={descriptionIds.join(" ") || undefined}
        onOpenAutoFocus={onOpenAutoFocus ?? focusFirstField}
        onEscapeKeyDown={(e) => {
          if (!dismissible) e.preventDefault();
        }}
        onPointerDownOutside={(e) => {
          if (!dismissible) e.preventDefault();
        }}
      >
        <DescriptionsContext.Provider value={descriptions}>
          {children}
        </DescriptionsContext.Provider>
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
  /** A line under the title. */
  description?: ReactNode;
  /**
   * The corner close. Leave it off only when the footer has a way out. A phone
   * always shows it, larger, since it has no Escape key to fall back on.
   */
  showCloseButton?: boolean;
}) {
  const isPhone = useMediaQuery(PHONE_QUERY);
  return (
    <Flex
      flexShrink="0"
      justify="between"
      align="start"
      gap="3"
      className={styles.header}
    >
      <Box flexGrow="1" minWidth="0">
        <Flex justify="between" align="center" gap="3" wrap="wrap">
          {children}
        </Flex>
        {description ? (
          <DescriptionText size="1" mt="1" className={styles.headerDescription}>
            {description}
          </DescriptionText>
        ) : null}
      </Box>
      {showCloseButton || isPhone ? (
        <Dialog.Close>
          <IconButton
            variant="ghost"
            color="gray"
            radius="full"
            size={isPhone ? "3" : "2"}
            highContrast
            aria-label="Close"
          >
            <PiX size={isPhone ? 20 : 18} />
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
    <Box flexShrink="0" mt="4" className={styles.descriptionBox}>
      <DescriptionText size="2" className={styles.description}>
        {children}
      </DescriptionText>
    </Box>
  );
}

function Body({ children }: { children: ReactNode }) {
  return (
    // Radix ScrollArea, as in Modal.Body; @/ui/ScrollArea adds edge fades.
    <ScrollArea
      type="auto"
      scrollbars="vertical"
      className={styles.bodyScrollArea}
    >
      <Box className={styles.body}>{children}</Box>
    </ScrollArea>
  );
}

function Footer({
  children,
  justify = "end",
}: {
  children: ReactNode;
  justify?: "start" | "center" | "end" | "between";
}) {
  return (
    <Box flexShrink="0">
      <Separator size="4" />
      <Flex
        gap="3"
        justify={justify}
        align="center"
        wrap="wrap"
        className={styles.footer}
      >
        {children}
      </Flex>
    </Box>
  );
}

const Drawer = {
  Root,
  Header,
  Title,
  Description,
  Body,
  Footer,
};

export default Drawer;
