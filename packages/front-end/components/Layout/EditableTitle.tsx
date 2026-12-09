import {
  CSSProperties,
  ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Flex } from "@radix-ui/themes";
import { PiArrowElbowDownLeftBold } from "react-icons/pi";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import QuickEditButton from "@/components/Experiment/TabbedPage/QuickEditButton";
import UnsavedDot from "@/components/UnsavedDot";
import styles from "./EditableTitle.module.scss";

// Put on what holds the title, where that doesn't already fill its row.
export const editableTitleSlot = styles.slot;

// Beside the title, centred on its line.
export const titleInline: CSSProperties = {
  verticalAlign: "top",
  height: "var(--page-title-line-height)",
  lineHeight: 0,
};

// A title's badges, as children: after the name's last word, centred on its
// line, wrapping as one. A space rather than a margin, so a wrapped group
// starts at the title's edge.
export function TitleBadges({ children }: { children: ReactNode }) {
  return (
    <>
      {" "}
      <Flex
        as="span"
        display="inline-flex"
        align="center"
        gap="2"
        style={titleInline}
      >
        {children}
      </Flex>
    </>
  );
}

// A page's title, renamed in place from its hover pencil: Enter saves, Escape
// puts it back, and clicking away closes it unchanged.
export default function EditableTitle({
  title,
  name,
  onRename,
  renameBlockedReason = null,
  stagesRename = false,
  changed = false,
  onRenamingChange,
  children,
}: {
  title: ReactNode;
  // What the field starts as; the title may show more, e.g. badges.
  name: string;
  // None without a pencil.
  onRename: ((name: string) => Promise<void>) | null;
  renameBlockedReason?: string | null;
  // A field for the whole of a page edit, each keystroke to `onRename`, for the
  // page's save bar to save.
  stagesRename?: boolean;
  // Marks a staged name that differs from the saved one.
  changed?: boolean;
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
  const value = stagesRename ? name : draft;
  useLayoutEffect(() => {
    if (sizer.current) setTextWidth(sizer.current.offsetWidth);
  }, [value]);

  const close = () => {
    setDraft(null);
    setError(null);
  };

  const commit = async () => {
    if (draft === null || saving || !onRename) return;
    const next = draft.trim();
    if (!next) return setError("Enter a name");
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

  if (value !== null) {
    return (
      <Flex align="center" gap="3" className={styles.container}>
        <div
          className={styles.fieldWrap}
          style={{ "--title-text-width": `${textWidth}px` } as CSSProperties}
        >
          {stagesRename && changed ? <UnsavedDot /> : null}
          <span ref={sizer} className={styles.sizer} aria-hidden>
            {value}
          </span>
          <TextField
            multiline
            autoFocus={!stagesRename}
            aria-label="Name"
            className={styles.field}
            value={value}
            readOnly={saving}
            error={error ?? undefined}
            onFocus={(e) => {
              if (!stagesRename) e.currentTarget.select();
            }}
            onBlur={() => {
              if (!stagesRename && !saving && value.trim() === name) close();
            }}
            onChange={(e) => {
              const next = e.target.value.replace(/\n/g, " ");
              if (stagesRename) onRename?.(next);
              else setDraft(next);
              setError(null);
            }}
            onKeyDown={(e) => {
              // An IME's Enter picks a candidate; 229 is Safari's, after compositionend.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (stagesRename) {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              } else if (e.key === "Enter") {
                e.preventDefault();
                commit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                close();
              }
            }}
          />
        </div>
        {stagesRename ? null : (
          <Flex align="center" gap="1" className={styles.hint}>
            <button
              type="button"
              className={styles.key}
              disabled={saving}
              onClick={commit}
            >
              <kbd aria-label="Enter">
                <PiArrowElbowDownLeftBold />
              </kbd>
              <Text color="text-mid">save</Text>
            </button>
            <Text color="text-low">·</Text>
            <button
              type="button"
              className={styles.key}
              disabled={saving}
              onClick={close}
            >
              <kbd>Esc</kbd>
              <Text color="text-mid">cancel</Text>
            </button>
          </Flex>
        )}
      </Flex>
    );
  }

  return (
    <Heading
      as="h1"
      size="2xl"
      narrowSize="xl"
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
