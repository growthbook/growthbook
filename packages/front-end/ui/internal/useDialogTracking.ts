import { useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import track, { TrackEventProps } from "@/services/track";
import { ModalEventName } from "@/types/app-events";
import type { TrackingEventModalProps } from "@/ui/Modal";

const NO_PROPS: TrackEventProps = {};

// Tracking shared by Modal and Drawer. Sends "modal-open" when the dialog
// opens, and again when its tracking type changes while open, each type with
// its own event group. Calls onClose when the dialog closes.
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
