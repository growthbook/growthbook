import { ReactNode, useEffect, useRef, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { SavedGroupUploadStatus } from "shared/validators";
import { useAuth } from "@/services/auth";
import {
  UploadProgress,
  UploadStage,
  waitForUploadCheck,
} from "@/components/SavedGroups/RemoteSavedGroupUploadProgress";
import Modal from "@/ui/Modal";
import ModalForm, { useModalForm } from "@/ui/Modal/ModalForm";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import Tooltip from "@/ui/Tooltip";

/** Ends server or browser error text with a period, to follow it with a next step. */
export function asSentence(text: string) {
  return text.replace(/\.?$/, ".");
}

/** A version a flow made, and its check's status when it was made. */
export type NewVersion = { version: number; status: SavedGroupUploadStatus };

/** What a flow gets while it makes a version. */
export type NewVersionContext = {
  /** Shows how far along the flow is, before the version's check. */
  setStage: (stage: UploadStage) => void;
  /** True once the modal closes; the flow should stop. */
  isClosed: () => boolean;
  /** Aborted when the modal closes. */
  signal: AbortSignal;
};

// Closing cancels the work before it's saved, and is held while saving, since
// closing then would still record the version. After that the version exists,
// so closing only stops watching it.
const closeLabels: Record<UploadStage["type"], string> = {
  uploading: "Cancel",
  saving: "Cancel",
  queued: "Close",
  importing: "Close",
  validating: "Close",
  valid: "Close",
};

function SubmitButton({
  label,
  disabled,
}: {
  label: string;
  disabled: boolean;
}) {
  const { loading } = useModalForm();
  return (
    <Button type="submit" disabled={disabled} loading={loading}>
      {label}
    </Button>
  );
}

/**
 * Adds a version to a remote Saved Group. The flow makes the version, from a
 * CSV or a Population; this sees it through its check and offers to use it.
 */
export default function NewVersionModal({
  savedGroupId,
  title,
  trackingEventModalType,
  submitLabel,
  submitDisabled,
  invalidMessage,
  closeNote,
  canUseVersion,
  createVersion,
  onCheckFinished,
  onVersionsChanged,
  onUseVersion,
  close,
  children,
}: {
  savedGroupId: string;
  title: string;
  trackingEventModalType: string;
  submitLabel: string;
  submitDisabled: boolean;
  /** Shown when the server finds the new version's file invalid. */
  invalidMessage: string;
  /** Shown under the progress until the version is ready. */
  closeNote?: string;
  /** Whether the user can switch the group to the new version. */
  canUseVersion: boolean;
  /** Makes the version. Null when the modal closed first. */
  createVersion: (context: NewVersionContext) => Promise<NewVersion | null>;
  /** Called once the version's check has a result. */
  onCheckFinished?: () => void;
  /** Refreshes the group's versions. */
  onVersionsChanged: () => Promise<void>;
  onUseVersion: (version: number) => void;
  close: () => void;
  /** The flow's fields, disabled once it starts. */
  children: (props: { disabled: boolean }) => ReactNode;
}) {
  const { apiCall } = useAuth();
  const [stage, setStage] = useState<UploadStage | null>(null);
  // Stops the flow once the modal is closed or unmounted. Set again on mount,
  // since a dev hot reload runs the cleanup without closing.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  const isClosed = () => closed.current;
  const abort = useRef<AbortController | null>(null);

  const closeModal = () => {
    closed.current = true;
    abort.current?.abort();
    close();
  };

  const createAndCheck = async () => {
    abort.current = new AbortController();
    const created = await createVersion({
      setStage,
      isClosed,
      signal: abort.current.signal,
    });
    if (!created) return;
    // Lists the new version even if the modal closed while it was made
    await onVersionsChanged();
    if (closed.current) return;

    setStage({ type: "validating" });
    let status = created.status;
    if (status.type === "pending") {
      const checked = await waitForUploadCheck(
        apiCall,
        savedGroupId,
        created.version,
        isClosed,
      ).catch((e) => {
        throw new Error(
          `Couldn't check on the new version: ${asSentence(e.message)} Close this and look at its status in a few minutes.`,
        );
      });
      if (!checked) return;
      status = checked;
    }
    onCheckFinished?.();
    await onVersionsChanged();
    if (closed.current) return;
    if (status.type === "invalid") throw new Error(invalidMessage);
    if (status.type === "valid") {
      // Waits for "Add to revision" or Close, so the next dialog doesn't open
      // on its own
      setStage({
        type: "valid",
        version: created.version,
        idCount: status.idCount,
      });
    }
  };

  const submit = async () => {
    try {
      await createAndCheck();
    } catch (e) {
      // Closing stops the flow; that's not an error to show
      if (closed.current) return;
      setStage(null);
      throw e;
    }
  };

  const closeDisabled = stage?.type === "saving";

  return (
    <Modal.Root
      open={true}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeModal();
      }}
      trackingEventModalType={trackingEventModalType}
    >
      <ModalForm onSubmit={submit}>
        <Modal.Header>
          <Modal.Title>{title}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Flex direction="column" gap="3">
            {children({ disabled: stage !== null })}
            {stage && <UploadProgress stage={stage} />}
            {stage && stage.type !== "valid" && closeNote && (
              <Text as="p" size="sm" color="text-low">
                {closeNote}
              </Text>
            )}
          </Flex>
        </Modal.Body>
        <Modal.Footer justify="between">
          {/* A disabled button gets no hover events, so the tooltip wraps a span */}
          <Tooltip
            content="Saving the upload. This takes a moment."
            enabled={closeDisabled}
          >
            <span>
              <Modal.Close>
                <Button
                  variant="ghost"
                  disabled={closeDisabled}
                  onClick={closeModal}
                >
                  {stage ? closeLabels[stage.type] : "Cancel"}
                </Button>
              </Modal.Close>
            </span>
          </Tooltip>
          {stage?.type !== "valid" ? (
            <SubmitButton label={submitLabel} disabled={submitDisabled} />
          ) : (
            canUseVersion && (
              <Button
                onClick={() => {
                  closeModal();
                  onUseVersion(stage.version);
                }}
              >
                Add to revision
              </Button>
            )
          )}
        </Modal.Footer>
      </ModalForm>
    </Modal.Root>
  );
}
