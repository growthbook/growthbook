import { ComponentProps, CSSProperties, ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Button from "@/ui/Button";
import Modal, { Size, TrackingEventModalProps } from "@/ui/Modal";
import Tooltip from "@/ui/Tooltip";
import { PHONE_QUERY } from "@/components/Layout/constants";
import ModalForm, { useModalForm } from "../ModalForm";

export type CtaColor = "red" | "violet";

// A string disables the CTA and says why in a tooltip.
export type CtaBlocked = boolean | string;

// Radix focuses the first tabbable node, which pops an icon button's tooltip.
// Prefer the first field to type into, else the dialog itself.
export const focusFirstField: NonNullable<
  ComponentProps<typeof Modal.Root>["onOpenAutoFocus"]
> = (e) => {
  const content = e.currentTarget as HTMLElement;
  e.preventDefault();
  // On a phone the modal is a sheet: focusing a field would raise the
  // keyboard over it.
  if (window.matchMedia(PHONE_QUERY).matches) {
    content.focus({ preventScroll: true });
    return;
  }
  const fields = content.querySelectorAll<HTMLElement>(
    "input:not([type='hidden']):not([type='checkbox']):not([type='radio']):not([disabled]), textarea:not([disabled]), [contenteditable='true']",
  );
  for (const field of Array.from(fields)) {
    // Skips what keyboard focus skips, such as a dropzone's hidden input.
    if (
      field.getAttribute("tabindex")?.trim().startsWith("-") ||
      !field.getClientRects().length
    ) {
      continue;
    }
    field.focus({ preventScroll: true });
    if (document.activeElement === field) return;
  }
  content.focus({ preventScroll: true });
};

function SubmitButton({
  cta,
  ctaColor,
  ctaBlocked,
  ctaIcon,
  ctaIconPosition,
}: {
  cta: string;
  ctaColor: CtaColor;
  ctaBlocked: CtaBlocked;
  ctaIcon?: ReactNode;
  ctaIconPosition?: "left" | "right";
}) {
  const { loading } = useModalForm();
  return (
    <Tooltip
      content={typeof ctaBlocked === "string" ? ctaBlocked : ""}
      enabled={typeof ctaBlocked === "string" && !!ctaBlocked}
      side="top"
    >
      <Button
        type="submit"
        disabled={!!ctaBlocked}
        color={ctaColor}
        loading={loading}
        icon={ctaIcon}
        iconPosition={ctaIconPosition}
      >
        {cta}
      </Button>
    </Tooltip>
  );
}

// Disabled while submitting, since closing wouldn't stop the in-flight submit.
function CloseButton({
  closeCta,
  close,
}: {
  closeCta: string;
  close: () => void;
}) {
  const { loading } = useModalForm();
  return (
    <Modal.Close>
      <Button variant="ghost" onClick={close} disabled={loading}>
        {closeCta}
      </Button>
    </Modal.Close>
  );
}

export type ModalBaseProps = TrackingEventModalProps & {
  open: boolean;
  close: () => void;
  // An edge-to-edge body whose children lay out and scroll their own panes.
  flushBody?: boolean;
  // null leaves the footer without a Close button, e.g. when the CTA moves on.
  closeCta?: string | null;
  header: ReactNode;
  headerAction?: ReactNode;
  subheader?: ReactNode;
  size?: Size;
  // With size "max": as tall as its content, up to 95vh.
  fitHeight?: boolean;
  // On a phone, a sheet over the whole screen; "center" for a short message.
  fillOnPhone?: boolean | "center";
  // Changing it eases the modal to its new size; null never animates.
  resizeKey?: string | null;
  dismissible?: boolean;
  onOpenAutoFocus?: ComponentProps<typeof Modal.Root>["onOpenAutoFocus"];
  // Fixed between the header and the scrolling body, e.g. a step bar.
  aboveBody?: ReactNode;
  // Full-bleed strip between the body and the footer, e.g. a ModalWarningBanner.
  aboveFooterContent?: ReactNode;
  // Left side of the footer; the footer pulls left by a ghost button's padding.
  footerStart?: ReactNode;
  onSubmit?: () => void | Promise<void>;
  trackOnSubmit?: boolean;
  cta?: string;
  ctaColor?: CtaColor;
  ctaBlocked?: CtaBlocked;
  ctaIcon?: ReactNode;
  ctaIconPosition?: "left" | "right";
  children: ReactNode;
};

export default function ModalBase({
  open,
  close,
  closeCta = "Cancel",
  header,
  headerAction,
  subheader,
  size = "md",
  fitHeight = false,
  fillOnPhone = false,
  resizeKey = null,
  dismissible,
  onOpenAutoFocus = focusFirstField,
  aboveBody,
  aboveFooterContent,
  footerStart,
  flushBody = false,
  onSubmit,
  trackOnSubmit = true,
  cta = "Save",
  ctaColor = "violet",
  ctaBlocked = false,
  ctaIcon,
  ctaIconPosition,
  children,
  trackingEventModalType,
  trackingEventModalSource,
  allowlistedTrackingEventProps = {},
}: ModalBaseProps) {
  const content = (
    <>
      <Modal.Header>
        <Modal.Title>{header}</Modal.Title>
        {headerAction ? <Box>{headerAction}</Box> : null}
      </Modal.Header>
      {subheader && <Modal.Description>{subheader}</Modal.Description>}
      {aboveBody ? (
        <Box
          flexShrink="0"
          pt="5"
          style={{ paddingInline: "var(--modal-gutter)" }}
        >
          {aboveBody}
        </Box>
      ) : null}
      <Modal.Body flush={flushBody}>{children}</Modal.Body>
      {aboveFooterContent ? (
        <Box
          style={
            {
              "--modal-warning-banner-inset": "var(--modal-gutter)",
            } as CSSProperties
          }
        >
          {aboveFooterContent}
        </Box>
      ) : null}
      <Modal.Footer
        justify={footerStart ? "between" : "end"}
        align={footerStart ? "center" : undefined}
      >
        {footerStart}
        <Flex gap="3" align="center" flexShrink="0">
          {closeCta !== null && (
            <CloseButton closeCta={closeCta} close={close} />
          )}
          {onSubmit && (
            <SubmitButton
              cta={cta}
              ctaColor={ctaColor}
              ctaBlocked={ctaBlocked}
              ctaIcon={ctaIcon}
              ctaIconPosition={ctaIconPosition}
            />
          )}
        </Flex>
      </Modal.Footer>
    </>
  );

  return (
    <Modal.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) close();
      }}
      size={size}
      fitHeight={fitHeight}
      fillOnPhone={fillOnPhone}
      resizeKey={resizeKey}
      dismissible={dismissible ?? !onSubmit}
      hasDescription={!!subheader}
      onOpenAutoFocus={onOpenAutoFocus}
      trackingEventModalType={trackingEventModalType}
      trackingEventModalSource={trackingEventModalSource}
      allowlistedTrackingEventProps={allowlistedTrackingEventProps}
    >
      {onSubmit ? (
        <ModalForm onSubmit={onSubmit} trackOnSubmit={trackOnSubmit}>
          {content}
        </ModalForm>
      ) : (
        content
      )}
    </Modal.Root>
  );
}
