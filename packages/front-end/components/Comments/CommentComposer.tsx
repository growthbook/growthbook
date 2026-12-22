import { FormEvent, ReactNode, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import LoadingOverlay from "@/components/LoadingOverlay";
import RichTextEditor, { RichTextHeight } from "@/ui/RichTextEditor";
import BottomSheet from "@/ui/BottomSheet";
import Button from "@/ui/Button";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import { PHONE_QUERY, TOUCH_PHONE_QUERY } from "@/components/Layout/constants";
import useMediaQuery from "@/hooks/useMediaQuery";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import styles from "./CommentComposer.module.scss";

export interface CommentComposerProps {
  /**
   * Async submission handler. Receives the composer's current value and
   * should throw to surface an error message inline. The composer manages
   * its own loading and error state.
   */
  onSubmit: (value: string) => Promise<void>;
  cta?: string;
  placeholder?: string;
  initialValue?: string;
  autofocus?: boolean;
  // When autofocus is set, drop the caret at the end of `initialValue`
  // rather than the start — useful when seeding boilerplate the user
  // should type after.
  autofocusAtEnd?: boolean;
  onCancel?: () => void;
  mentions?: boolean;
  /** Resting height; the editor grows with the text up to `maxHeight`. */
  height?: RichTextHeight;
  maxHeight?: RichTextHeight;
  /** For narrow surfaces: small buttons. */
  compact?: boolean;
  /** Saves an empty value too, as clearing a description does. */
  allowEmpty?: boolean;
  /** Told of each edit, e.g. to know whether anything's been written. */
  onChange?: (value: string) => void;
  /**
   * On a touch phone, writes in a tall sheet, under this title and what the
   * comment is about. Closing a phone's sheet keeps what's written for next
   * time, under `draftKey`.
   */
  phoneSheet?: { title: string; about?: ReactNode; draftKey: string };
}

const draftStorageKey = (key: string) => `comment-draft:${key}`;

function readDraft(key: string | undefined): string | null {
  if (!key) return null;
  try {
    return window.sessionStorage.getItem(draftStorageKey(key));
  } catch {
    return null;
  }
}

function saveDraft(key: string | undefined, text: string): void {
  if (!key) return;
  try {
    if (text.trim()) {
      window.sessionStorage.setItem(draftStorageKey(key), text);
    } else {
      window.sessionStorage.removeItem(draftStorageKey(key));
    }
  } catch {
    // Storage can be off or full; the draft just isn't kept.
  }
}

// Owns value/loading/error state; the caller only supplies the network call.
export default function CommentComposer({
  onSubmit,
  cta = "Comment",
  placeholder,
  initialValue = "",
  autofocus,
  autofocusAtEnd,
  onCancel,
  mentions,
  height = "sm",
  maxHeight,
  compact = false,
  allowEmpty = false,
  onChange,
  phoneSheet,
}: CommentComposerProps) {
  const touchPhone = useMediaQuery(TOUCH_PHONE_QUERY);
  const phone = useMediaQuery(PHONE_QUERY);
  const tall = touchPhone && !!phoneSheet;
  const { orgId } = useAuth();
  const { userId } = useUser();
  const draftKey =
    phone && phoneSheet
      ? `${orgId}:${userId}:${phoneSheet.draftKey}`
      : undefined;
  const buttonSize = compact && !tall ? "sm" : "md";
  const [value, setValue] = useState(() => readDraft(draftKey) ?? initialValue);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const empty = !allowEmpty && value.trim().length < 1;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (loading || uploading || empty) return;
    setLoading(true);
    setError(null);
    try {
      await onSubmit(value);
      saveDraft(draftKey, "");
      setValue("");
    } catch (err) {
      setError((err as Error).message || "Error saving comment");
    } finally {
      setLoading(false);
    }
  };
  const editor = (
    <RichTextEditor
      value={value}
      onChange={(next) => {
        setValue(next);
        saveDraft(draftKey, next === initialValue ? "" : next);
        onChange?.(next);
      }}
      placeholder={placeholder}
      size={tall ? "md" : "sm"}
      height={tall ? "fill" : height}
      autoGrow={!tall}
      maxHeight={maxHeight}
      autoFocus={autofocus || tall}
      autoFocusAtEnd={autofocusAtEnd}
      simpleToolbar
      collapsibleToolbar
      onUploadingChange={setUploading}
      mentions={mentions}
    />
  );
  const buttons = (
    <>
      {onCancel ? (
        <Button
          variant="ghost"
          color="gray"
          size={buttonSize}
          onClick={() => {
            saveDraft(draftKey, "");
            onCancel();
          }}
        >
          Cancel
        </Button>
      ) : null}
      {cta ? (
        <Button type="submit" size={buttonSize} disabled={uploading || empty}>
          {cta}
        </Button>
      ) : null}
    </>
  );

  if (tall) {
    return (
      <BottomSheet
        open
        tall
        title={phoneSheet.title}
        onOpenChange={() => {
          if (!loading) onCancel?.();
        }}
      >
        <form onSubmit={submit} className={styles.tall}>
          {loading && <LoadingOverlay />}
          <Flex align="center" gap="3" wrap="wrap">
            <Box flexGrow="1">
              <Heading as="h5" size="sm" mb="0">
                {phoneSheet.title}
              </Heading>
            </Box>
            <Flex align="center" gap="3" ml="auto">
              {buttons}
            </Flex>
          </Flex>
          {phoneSheet.about}
          {error ? <HelperText status="error">{error}</HelperText> : null}
          <div className={styles.editor}>{editor}</div>
        </form>
      </BottomSheet>
    );
  }

  return (
    <form onSubmit={submit}>
      {loading && <LoadingOverlay />}
      {editor}
      <Flex align="center" justify="end" mt="3" gap="2">
        {error ? (
          <HelperText status="error" size="sm" mr="auto">
            {error}
          </HelperText>
        ) : null}
        {buttons}
      </Flex>
    </form>
  );
}
