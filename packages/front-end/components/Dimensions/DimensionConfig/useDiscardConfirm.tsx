import { ReactNode, useRef, useState } from "react";
import ConfirmDialog from "@/ui/ConfirmDialog";

export default function useDiscardConfirm({
  hasUnsavedChanges,
  content,
  close,
}: {
  hasUnsavedChanges: boolean;
  content: string;
  close: () => void;
}): {
  requestClose: () => void;
  markSaved: () => void;
  discardDialog: ReactNode;
} {
  const [confirming, setConfirming] = useState(false);
  // A ref, as the modal closes before the saved state would re-render
  const saved = useRef(false);

  return {
    requestClose: () => {
      if (hasUnsavedChanges && !saved.current) setConfirming(true);
      else close();
    },
    markSaved: () => {
      saved.current = true;
    },
    discardDialog: confirming ? (
      <ConfirmDialog
        title="Discard your changes?"
        content={content}
        yesText="Discard"
        onConfirm={close}
        onCancel={() => setConfirming(false)}
      />
    ) : null,
  };
}
