import { ComponentProps, ReactNode } from "react";
import { Box } from "@radix-ui/themes";
import { Size, TrackingEventModalProps } from "@/ui/Modal";
import ModalBase, { CtaColor } from "../internal/ModalBase";

// The public path to the focus default, for dialogs outside the design system.
export { focusFirstField } from "../../internal/dialog";

export type Props = TrackingEventModalProps & {
  open: boolean;
  header: ReactNode;
  headerAction?: ReactNode;
  subheader?: ReactNode;
  cta?: string;
  ctaColor?: CtaColor;
  ctaEnabled?: boolean;
  // Tooltip on the CTA while ctaEnabled is false.
  ctaDisabledReason?: string;
  ctaIcon?: ReactNode;
  ctaIconPosition?: "left" | "right";
  size?: Size;
  // With size "max": as tall as its content, up to 95vh.
  fitHeight?: boolean;
  // On a phone, a sheet over the whole screen; "center" for a short message.
  fillOnPhone?: boolean | "center";
  /** Replaces the default of focusing the first field. */
  onOpenAutoFocus?: ComponentProps<typeof ModalBase>["onOpenAutoFocus"];
  submit?: () => void | Promise<void>;
  // false keeps the modal open after a successful submit.
  autoCloseOnSubmit?: boolean;
  trackOnSubmit?: boolean;
  dismissible?: boolean;
  // Optional button rendered on the left side of the footer. Use for
  // destructive or out-of-flow actions that shouldn't be the primary CTA.
  secondaryAction?: ReactNode;
  // Full-bleed strip between the body and the footer, e.g. a ModalWarningBanner.
  aboveFooterContent?: ReactNode;
  close: () => void;
  // Fixed between the header and the scrolling body, e.g. a tab bar.
  aboveBody?: ReactNode;
  // Edge to edge, for a workspace whose children lay out their own panes.
  flushBody?: boolean;
  // null removes the Close button.
  closeCta?: string | null;
  children: ReactNode;
};

// ModalStandard is the opinionated wrapper around the composable Modal
// primitives: header + scrollable body + Cancel / Save footer, optionally
// wired to a form submit. A CTA icon belongs here; one-off layouts should
// compose <Modal.Root> primitives directly instead of reaching for more props.
export default function ModalStandard({
  submit,
  autoCloseOnSubmit = true,
  close,
  ctaEnabled = true,
  ctaDisabledReason,
  secondaryAction,
  ...props
}: Props) {
  return (
    <ModalBase
      {...props}
      close={close}
      onSubmit={
        submit
          ? async () => {
              await submit();
              if (autoCloseOnSubmit) close();
            }
          : undefined
      }
      ctaBlocked={ctaEnabled ? false : ctaDisabledReason || true}
      footerStart={
        secondaryAction ? (
          // Offsets the footer's leftward pull so this lines up with the body.
          <Box ml="3">{secondaryAction}</Box>
        ) : undefined
      }
    />
  );
}
