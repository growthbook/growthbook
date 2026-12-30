import { Dialog } from "@radix-ui/themes";
import {
  ComponentProps,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { v4 as uuidv4 } from "uuid";
import track, { TrackEventProps } from "@/services/track";
import { PHONE_QUERY } from "@/components/Layout/constants";
import { ModalEventName } from "@/types/app-events";

// What Modal and Drawer share, built on Radix Dialog.

export type TrackingEventModalProps = {
  // An empty string disables tracking, but the prop is still required to
  // encourage developers to add it.
  trackingEventModalType: string;
  // The source (likely page or component) causing the modal to be shown
  trackingEventModalSource?: string;
  // The allowlist for valid tracking props is managed outside of this repo.
  // Make sure anything passed here is on that list.
  allowlistedTrackingEventProps?: TrackEventProps;
};

// Radix focuses the first tabbable node, which pops an icon button's tooltip.
// Prefer the first field to type into below the header, else the dialog itself.
export const focusFirstField: NonNullable<
  ComponentProps<typeof Dialog.Content>["onOpenAutoFocus"]
> = (e) => {
  const content = e.currentTarget as HTMLElement;
  e.preventDefault();
  // On a phone the dialog is a sheet: focusing a field would raise the
  // keyboard over it.
  if (window.matchMedia?.(PHONE_QUERY).matches) {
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
      !field.getClientRects().length ||
      field.closest("[data-dialog-header]")
    ) {
      continue;
    }
    field.focus({ preventScroll: true });
    if (document.activeElement === field) return;
  }
  content.focus({ preventScroll: true });
};

const NO_PROPS: TrackEventProps = {};

// Sends "modal-open" when the dialog opens, and again when its tracking type
// changes while open, each type with its own event group. Calls onClose when
// the dialog closes.
export function useDialogTracking(
  open: boolean,
  {
    trackingEventModalType: type,
    trackingEventModalSource: source,
    allowlistedTrackingEventProps: props = NO_PROPS,
  }: TrackingEventModalProps,
  onClose?: () => void,
) {
  const [tracked, setTracked] = useState(() => ({ type, uuid: uuidv4() }));
  if (tracked.type !== type) {
    setTracked({ type, uuid: uuidv4() });
  }
  const uuid = tracked.uuid;

  const sendTrackingEvent = useCallback(
    (eventName: ModalEventName, additionalProps?: Record<string, unknown>) => {
      if (type === "") return;
      track(eventName, {
        type,
        source,
        eventGroupUuid: uuid,
        ...props,
        ...(additionalProps || {}),
      });
    },
    [type, source, props, uuid],
  );

  const prevOpenRef = useRef(false);
  const prevTypeRef = useRef(type);
  useEffect(() => {
    const prevOpen = prevOpenRef.current;
    const prevType = prevTypeRef.current;
    prevOpenRef.current = open;
    prevTypeRef.current = type;

    if (open && (!prevOpen || prevType !== type)) {
      sendTrackingEvent("modal-open");
    } else if (!open && prevOpen) {
      onClose?.();
    }
  }, [open, type, sendTrackingEvent, onClose]);

  return sendTrackingEvent;
}
