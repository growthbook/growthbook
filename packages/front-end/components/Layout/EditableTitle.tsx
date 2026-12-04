import {
  CSSProperties,
  ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Flex } from "@radix-ui/themes";
import Button from "@/ui/Button";
import Heading from "@/ui/Heading";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import QuickEditButton from "@/components/Experiment/TabbedPage/QuickEditButton";
import styles from "./EditableTitle.module.scss";

// One width for both key buttons; a ghost one's padding is otherwise outside it.
const keyButton: CSSProperties = { width: 36, boxSizing: "border-box" };

// Put on what holds the title, where that doesn't already fill its row.
export const editableTitleSlot = styles.slot;

// Beside the title, centred on its line.
export const titleInline: CSSProperties = {
  verticalAlign: "top",
  height: "var(--heading-line-height-7)",
  lineHeight: 0,
};

// A page's title, renamed in place from its hover pencil. Enter saves; Escape
// puts it back. Its two buttons are those keys.
export default function EditableTitle({
  title,
  name,
  onRename,
  renameBlockedReason = null,
  onRenamingChange,
  children,
}: {
  title: ReactNode;
  // What the field starts as; the title may show more, e.g. badges.
  name: string;
  // None without a pencil.
  onRename: ((name: string) => Promise<void>) | null;
  renameBlockedReason?: string | null;
  // For the page to hold its other edits while the name is open.
  onRenamingChange?: (renaming: boolean) => void;
  // After the pencil on the title's line, hidden while renaming.
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const renaming = draft !== null;
  useEffect(() => {
    onRenamingChange?.(renaming);
    return () => {
      if (renaming) onRenamingChange?.(false);
    };
  }, [renaming, onRenamingChange]);
  // The text's own width, so the field fits it as the title did.
  const sizer = useRef<HTMLSpanElement>(null);
  const [textWidth, setTextWidth] = useState(0);
  useLayoutEffect(() => {
    if (sizer.current) setTextWidth(sizer.current.offsetWidth);
  }, [draft]);

  const close = () => {
    setDraft(null);
    setError(null);
  };

  const commit = async () => {
    if (draft === null || saving || !onRename) return;
    const next = draft.trim();
    if (!next) return;
    if (next === name) return close();
    setSaving(true);
    setError(null);
    try {
      await onRename(next);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to rename");
    } finally {
      setSaving(false);
    }
  };

  if (draft !== null) {
    const blank = !draft.trim();
    return (
      <Flex className={styles.container}>
        <div
          className={styles.fieldWrap}
          style={{ "--title-text-width": `${textWidth}px` } as CSSProperties}
        >
          <span ref={sizer} className={styles.sizer} aria-hidden>
            {draft}
          </span>
          <TextField
            multiline
            autoFocus
            aria-label="Name"
            className={styles.field}
            value={draft}
            readOnly={saving}
            error={error ?? undefined}
            onFocus={(e) => {
              const end = e.currentTarget.value.length;
              e.currentTarget.setSelectionRange(end, end);
            }}
            onChange={(e) => setDraft(e.target.value.replace(/\n/g, " "))}
            onKeyDown={(e) => {
              // An IME's Enter picks a candidate; 229 is Safari's, after compositionend.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                close();
              }
            }}
          />
          <Flex align="center" gap="2" className={styles.actions}>
            <Button
              size="xs"
              variant="ghost"
              color="gray"
              aria-label="Cancel"
              style={keyButton}
              disabled={saving}
              onClick={close}
            >
              Esc
            </Button>
            <Tooltip content="Enter a name" enabled={blank}>
              <Button
                size="xs"
                disabled={blank}
                loading={saving}
                aria-label="Save"
                style={keyButton}
                onClick={commit}
              >
                ↵
              </Button>
            </Tooltip>
          </Flex>
        </div>
      </Flex>
    );
  }

  return (
    <Heading
      as="h1"
      size="2xl"
      color="text-high"
      overflowWrap="anywhere"
      weight="medium"
      mb="0"
    >
      {title}
      {/* Inline and centred on the name's last line. The word joiner keeps
          the pencil on that line. */}
      {onRename ? (
        <>
          {"\u2060"}
          <Flex
            as="span"
            display="inline-flex"
            align="center"
            // Down and right a touch, onto the name's x-height.
            style={{ ...titleInline, position: "relative", top: 2, left: 2 }}
          >
            <QuickEditButton
              label="Edit name"
              onClick={() => setDraft(name)}
              blockedReason={renameBlockedReason}
            />
          </Flex>
        </>
      ) : null}
      {children}
    </Heading>
  );
}
