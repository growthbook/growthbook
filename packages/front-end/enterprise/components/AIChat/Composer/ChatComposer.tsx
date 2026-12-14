import clsx from "clsx";
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import TextNode from "@tiptap/extension-text";
import HardBreak from "@tiptap/extension-hard-break";
import { Placeholder, UndoRedo } from "@tiptap/extensions";
import { Flex, VisuallyHidden } from "@radix-ui/themes";
import {
  PiArrowElbowDownLeftBold,
  PiArrowRightBold,
  PiStop,
  PiStopBold,
} from "react-icons/pi";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { AIChatMention } from "shared/ai-chat";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import HelperText from "@/ui/HelperText";
import {
  collectMentions,
  collectSkills,
  docToText,
  editorToText,
  stripDanglingTriggers,
  textToContent,
} from "./serialize";
import {
  MetricMention,
  METRIC_MENTION_NAME,
  filterMentionItems,
  type MentionItem,
  type MentionStorage,
} from "./extensions/metricMention";
import {
  SkillCommand,
  SKILL_COMMAND_NAME,
  filterSkillItems,
  type SkillItem,
} from "./extensions/skillCommand";
import TokenHoverCard, {
  readHoveredToken,
  type HoveredToken,
} from "./TokenHoverCard";
import DictationButton from "./DictationButton";
import { useDictation } from "./useDictation";
import { GhostText, GHOST_TEXT_NAME, docEnd } from "./extensions/ghostText";
import { useAutocomplete } from "./useAutocomplete";
import SuggestionList, {
  SUGGESTION_LISTBOX_ID,
  suggestionOptionId,
  type SuggestionRow,
} from "./SuggestionList";
import styles from "./ChatComposer.module.scss";

/** Focus a live editor — after a turn, conversation switch, or new chat. */
export interface ChatComposerHandle {
  focus: () => void;
}

export interface ComposerSubmission {
  text: string;
  mentions: AIChatMention[];
  skills: string[];
}

export interface ChatComposerProps {
  value: string;
  /** Tiptap binds this once, when the editor is created. */
  onChange: (value: string) => void;
  onSend: (payload: ComposerSubmission) => void;
  onCancel: () => void;
  loading: boolean;
  isLocalStream: boolean;
  disabled?: boolean;
  minRows?: number;
  placeholder?: string;
  autoFocus?: boolean;
  /** "wide" = PA chat, "compact" = agent panel, "hero" = PA empty state. */
  variant?: "wide" | "compact" | "hero";
  /** Compact only, opt-in (the AI Assistant panel). */
  seamless?: boolean;
  mentionItems?: MentionItem[];
  /** Until true, mentions aren't marked stale — the list may still be loading. */
  mentionItemsReady?: boolean;
  /** Omit to hide slash commands (PA chat has none). */
  skillItems?: SkillItem[];
  /** Inline AI continuation of the draft; Tab accepts. */
  autocomplete?: boolean;
  /** Recent turns steer the continuation. */
  conversationId?: string;
  /** A whole reply to offer in an empty draft, from the assistant's last message. */
  suggestedReply?: { key: string; text: string };
  /** Canned prompts to complete against before asking the model. */
  quickSuggestions?: readonly string[];
  /** Ids of what explains the box to screen readers, e.g. why it's disabled. */
  describedBy?: string;
  /** Hero only: controls shown in the box's bottom-left corner. Keep them no taller than the send button. */
  heroToolbar?: React.ReactNode;
  /** Hero only: the text starts as far from the top border as from the side. */
  dense?: boolean;
  /** Text on the send button, beside its arrow. Wide and hero only: compact has no room for it. */
  sendLabel?: string;
}

type ActiveSuggestion =
  | {
      kind: "mention";
      items: MentionItem[];
      command: (item: MentionItem) => void;
    }
  | { kind: "skill"; items: SkillItem[]; command: (item: SkillItem) => void };

const HOVER_CARD_CLOSE_DELAY_MS = 200;

function tokenKey(hovered: HoveredToken | null): string | null {
  if (!hovered) return null;
  return hovered.token.kind === "mention"
    ? hovered.token.mention.id
    : hovered.token.skill;
}

function readSubmission(doc: ProseMirrorNode): ComposerSubmission {
  return {
    text: stripDanglingTriggers(docToText(doc)).trim(),
    mentions: collectMentions(doc),
    skills: collectSkills(doc),
  };
}

function toRows(suggestion: ActiveSuggestion): SuggestionRow[] {
  if (suggestion.kind === "mention") {
    return suggestion.items.map((item) => ({
      key: item.id,
      primary: item.label,
      secondary: <Badge size="xs" variant="soft" label={item.typeLabel} />,
    }));
  }
  return suggestion.items.map((item) => ({
    key: item.id,
    primary: item.title,
    secondary: item.description,
  }));
}

function ChatComposer(
  {
    value,
    onChange,
    onSend,
    onCancel,
    loading,
    isLocalStream,
    disabled = false,
    minRows,
    placeholder = "Ask about metrics, experiments, or setup...",
    autoFocus = false,
    variant = "wide",
    seamless = false,
    mentionItems,
    mentionItemsReady = false,
    skillItems,
    autocomplete = false,
    conversationId,
    suggestedReply,
    quickSuggestions,
    describedBy,
    heroToolbar,
    dense,
    sendLabel,
  }: ChatComposerProps,
  ref: React.ForwardedRef<ChatComposerHandle>,
) {
  const [focused, setFocused] = useState(false);
  const [suggestion, setSuggestion] = useState<ActiveSuggestion | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [hoveredToken, setHoveredToken] = useState<HoveredToken | null>(null);
  const rows = suggestion ? toRows(suggestion) : [];
  const suggestionVisible = suggestion !== null;
  const suggestionOpen = rows.length > 0;
  // The ghost is only drawn for an empty caret at the end, so the hint, the
  // shortcut and the fetch follow the same condition.
  const [caretAtEnd, setCaretAtEnd] = useState(true);
  const {
    ghost: ghostText,
    accept: acceptGhost,
    dismiss: dismissGhost,
  } = useAutocomplete({
    text: value,
    enabled:
      autocomplete && caretAtEnd && !loading && !disabled && !suggestionVisible,
    conversationId,
    suggestedReply,
    quickSuggestions,
  });
  const ghost = suggestionVisible || !caretAtEnd ? "" : ghostText;
  const ghostId = useId();

  const hideCardTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Read by the editor's Enter handler, which is configured before dictation exists.
  const dictatingRef = useRef(false);

  const cancelHideCard = useCallback(() => {
    if (hideCardTimer.current) {
      clearTimeout(hideCardTimer.current);
      hideCardTimer.current = null;
    }
  }, []);

  const scheduleHideCard = useCallback(() => {
    cancelHideCard();
    hideCardTimer.current = setTimeout(
      () => setHoveredToken(null),
      HOVER_CARD_CLOSE_DELAY_MS,
    );
  }, [cancelHideCard]);

  useEffect(() => cancelHideCard, [cancelHideCard]);

  const handleBoxMouseOver = useCallback(
    (event: React.MouseEvent) => {
      if (cardRef.current?.contains(event.target as Node)) {
        cancelHideCard();
        return;
      }
      const next = readHoveredToken(event.target, boxRef.current);
      if (!next) {
        scheduleHideCard();
        return;
      }
      cancelHideCard();
      setHoveredToken((prev) =>
        prev?.token.kind === next.token.kind &&
        tokenKey(prev) === tokenKey(next)
          ? prev
          : next,
      );
    },
    [cancelHideCard, scheduleHideCard],
  );

  const selectSuggestion = useCallback(
    (index: number) => {
      if (!suggestion) return;
      if (suggestion.kind === "mention") {
        const item = suggestion.items[index];
        if (item) suggestion.command(item);
      } else {
        const item = suggestion.items[index];
        if (item) suggestion.command(item);
      }
    },
    [suggestion],
  );

  const placeholderRef = useRef(placeholder);
  placeholderRef.current = placeholder;
  const editor = useEditor({
    immediatelyRender: false,
    autofocus: autoFocus ? "end" : false,
    extensions: [
      Document,
      Paragraph,
      TextNode,
      HardBreak,
      UndoRedo,
      GhostText,
      Placeholder.configure({
        // Read when drawn, so a changed placeholder shows (see below).
        placeholder: () => placeholderRef.current,
        showOnlyWhenEditable: false,
      }),
      MetricMention.configure({
        suggestion: {
          char: "@",
          items: ({ query, editor: e }) =>
            filterMentionItems(e.storage[METRIC_MENTION_NAME].items, query),
          render: () => ({
            onStart: (props) => {
              setSuggestion({
                kind: "mention",
                items: props.items,
                command: props.command,
              });
              setActiveIndex(0);
            },
            onUpdate: (props) => {
              setSuggestion({
                kind: "mention",
                items: props.items,
                command: props.command,
              });
              setActiveIndex(0);
            },
            onExit: () => setSuggestion(null),
          }),
        },
      }),
      SkillCommand.configure({
        suggestion: {
          char: "/",
          // Space or start of line, so a URL doesn't open the menu.
          allowedPrefixes: [" "],
          startOfLine: false,
          items: ({ query, editor: e }) =>
            filterSkillItems(e.storage[SKILL_COMMAND_NAME].items, query),
          command: ({ editor: e, range, props }) => {
            e.chain()
              .focus()
              .insertContentAt(range, [
                {
                  type: SKILL_COMMAND_NAME,
                  attrs: {
                    id: props.id,
                    label: props.label,
                    // Mention nodes default to "@"; this is what renderText prefixes with.
                    mentionSuggestionChar: "/",
                  },
                },
                { type: "text", text: " " },
              ])
              .run();
          },
          render: () => ({
            onStart: (props) => {
              setSuggestion({
                kind: "skill",
                items: props.items,
                command: props.command,
              });
              setActiveIndex(0);
            },
            onUpdate: (props) => {
              setSuggestion({
                kind: "skill",
                items: props.items,
                command: props.command,
              });
              setActiveIndex(0);
            },
            onExit: () => setSuggestion(null),
          }),
        },
      }),
    ],
    content: textToContent(value),
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": "Chat message",
        ...(disabled ? { "aria-disabled": "true" } : {}),
        ...(ghost || describedBy
          ? {
              "aria-describedby": [ghost ? ghostId : null, describedBy]
                .filter(Boolean)
                .join(" "),
            }
          : {}),
        ...(ghost ? { "aria-keyshortcuts": "Tab ArrowRight" } : {}),
        ...(suggestionVisible
          ? {
              "aria-expanded": "true",
              "aria-controls": SUGGESTION_LISTBOX_ID,
              ...(suggestionOpen
                ? { "aria-activedescendant": suggestionOptionId(activeIndex) }
                : {}),
            }
          : {}),
      },
      handleKeyDown: (view, event) => {
        // editorProps run before plugin props, so claim these while the popup is open.
        if (suggestionOpen) {
          const count = rows.length;
          if (event.key === "ArrowDown") {
            setActiveIndex((i) => (i + 1) % count);
            return true;
          }
          if (event.key === "ArrowUp") {
            setActiveIndex((i) => (i - 1 + count) % count);
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            selectSuggestion(activeIndex < count ? activeIndex : 0);
            return true;
          }
          return false;
        }
        // Plain Tab or Right arrow, as in Claude. Modifier combos keep their
        // own meaning (Shift+Tab moves focus, Alt/Cmd+Right jump words).
        if (
          ghost &&
          (event.key === "Tab" || event.key === "ArrowRight") &&
          !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)
        ) {
          const { selection, doc } = view.state;
          const end = docEnd(doc);
          // Same condition the ghost is drawn under: a caret at the very end.
          if (selection.empty && selection.to === end) {
            view.dispatch(view.state.tr.insertText(ghost, end));
            acceptGhost();
            return true;
          }
        }
        if (ghost && event.key === "Escape") {
          dismissGhost();
          return true;
        }
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          if (!loading && !disabled && !dictatingRef.current) {
            onSend(readSubmission(view.state.doc));
          }
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => onChange(editorToText(e)),
    onSelectionUpdate: ({ editor: e }) => {
      const { selection, doc } = e.state;
      setCaretAtEnd(selection.empty && selection.to === docEnd(doc));
    },
  });

  useImperativeHandle(
    ref,
    () => ({ focus: () => editor?.commands.focus("end") }),
    [editor],
  );

  useEffect(() => {
    if (!editor || editorToText(editor) === value) return;
    editor.commands.setContent(textToContent(value), { emitUpdate: false });
  }, [editor, value]);

  useEffect(() => {
    editor?.setEditable(!loading && !disabled);
  }, [editor, loading, disabled]);

  // The placeholder is drawn as a decoration: redraw it when it changes.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr);
  }, [editor, placeholder]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const storage = editor.storage[METRIC_MENTION_NAME] as MentionStorage;
    storage.items = mentionItems ?? [];
    storage.ready = mentionItemsReady;
    // Empty transaction: storage isn't reactive, but decorations recompute on a new state.
    editor.view.dispatch(editor.state.tr.setMeta("addToHistory", false));
  }, [editor, mentionItems, mentionItemsReady]);

  useEffect(() => {
    if (!editor) return;
    editor.storage[SKILL_COMMAND_NAME].items = skillItems ?? [];
  }, [editor, skillItems]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.storage[GHOST_TEXT_NAME].text = ghost;
    editor.view.dispatch(editor.state.tr.setMeta("addToHistory", false));
  }, [editor, ghost]);

  const handleFocus = useCallback(() => setFocused(true), []);
  const handleBlur = useCallback(() => setFocused(false), []);

  const submit = useCallback(() => {
    if (!editor) return;
    onSend(readSubmission(editor.state.doc));
  }, [editor, onSend]);

  // Dictated text lands at the cursor, so it can be edited before sending.
  const dictation = useDictation(
    useCallback(
      (text: string) => {
        if (!editor) return;
        // Space off the character before the cursor: dictation can land mid-message.
        const { from } = editor.state.selection;
        const before = editor.state.doc.textBetween(
          Math.max(0, from - 1),
          from,
        );
        editor.commands.insertContent(/\S/.test(before) ? ` ${text}` : text);
        editor.commands.focus();
      },
      [editor],
    ),
  );

  // The transcript isn't in the editor yet, so sending now would truncate the message.
  const dictating = dictation.busy;
  dictatingRef.current = dictating;

  const canSend =
    value.trim().length > 0 && !loading && !disabled && !dictating;
  const isCompact = variant === "compact";
  const isHero = variant === "hero";

  const Icon = isLocalStream
    ? seamless
      ? PiStopBold
      : PiStop
    : PiArrowRightBold;
  const action = isLocalStream
    ? { onClick: onCancel, label: "Cancel generation", disabled: false }
    : {
        onClick: submit,
        label: "Send message",
        disabled: !canSend,
      };

  const sendButton =
    isCompact && seamless && !isLocalStream ? (
      // Stop, while streaming, stays as below.
      <Button
        className={styles.primarySendButton}
        onClick={action.onClick}
        disabled={action.disabled}
        title={action.label}
        aria-label={action.label}
      >
        <PiArrowElbowDownLeftBold size={16} />
      </Button>
    ) : isCompact ? (
      <button
        type="button"
        className={`${styles.sendButton}${isLocalStream ? ` ${styles.stopButton}` : ""}`}
        onClick={action.onClick}
        disabled={action.disabled}
        title={action.label}
        aria-label={action.label}
      >
        <Icon size={16} />
      </button>
    ) : sendLabel && !isLocalStream ? (
      <Button
        className={styles.labelledSend}
        onClick={submit}
        disabled={!canSend}
        icon={<Icon size={12} />}
        iconPosition="right"
      >
        {sendLabel}
      </Button>
    ) : (
      <Button
        className={styles.wideSendButton}
        color={isLocalStream ? "gray" : "violet"}
        variant={isLocalStream ? "soft" : "solid"}
        onClick={action.onClick}
        disabled={action.disabled}
        title={action.label}
        aria-label={action.label}
      >
        <Icon size={16} />
      </Button>
    );

  // Typing dismisses a stale dictation error.
  const { clearError: clearDictationError } = dictation;
  useEffect(() => {
    clearDictationError();
  }, [value, clearDictationError]);

  const dictateButton = (
    <DictationButton dictation={dictation} disabled={loading || disabled} />
  );
  const buttons = (
    <>
      {dictateButton}
      {sendButton}
    </>
  );

  const boxClasses = [
    styles.box,
    isHero ? styles.heroBox : styles.inlineBox,
    isHero ? "" : isCompact ? styles.compactBox : styles.wideBox,
    isHero && dense ? styles.heroDense : "",
    focused
      ? isHero
        ? styles.heroBoxFocused
        : isCompact
          ? styles.compactBoxFocused
          : styles.wideBoxFocused
      : "",
  ].filter(Boolean);

  const box = (
    <div
      ref={boxRef}
      className={boxClasses.join(" ")}
      onMouseOver={handleBoxMouseOver}
      onMouseLeave={scheduleHideCard}
    >
      <TokenHoverCard hovered={hoveredToken} cardRef={cardRef} />
      {ghost && (
        <VisuallyHidden id={ghostId}>Suggestion: {ghost}</VisuallyHidden>
      )}
      {/* Static text, always mounted: announced once when a suggestion appears, not on every keystroke. */}
      <VisuallyHidden role="status">
        {ghost
          ? "Suggestion available. Press Tab or Right arrow to accept."
          : ""}
      </VisuallyHidden>
      {suggestionVisible && suggestion && (
        <SuggestionList
          items={rows}
          activeIndex={activeIndex}
          onSelect={selectSuggestion}
          ariaLabel={suggestion.kind === "mention" ? "Metrics" : "Skills"}
          emptyLabel={
            suggestion.kind === "mention"
              ? "No matching metrics"
              : "No matching skills"
          }
        />
      )}
      {dictation.error && (
        <div className={styles.dictateError} role="alert">
          <HelperText status="error" size="sm">
            {dictation.error}
          </HelperText>
        </div>
      )}
      <EditorContent
        editor={editor}
        className={`${styles.editor}${loading || disabled ? ` ${styles.readOnly}` : ""}`}
        style={minRows ? { minHeight: minRows * 20 } : undefined}
        onFocus={handleFocus}
        onBlur={handleBlur}
      />
      {isHero ? (
        <Flex
          align="center"
          justify="between"
          gap="3"
          className={styles.heroBar}
        >
          <Flex align="center" gap="2">
            {heroToolbar}
          </Flex>
          <Flex align="center" gap="2">
            {buttons}
          </Flex>
        </Flex>
      ) : (
        buttons
      )}
    </div>
  );

  if (isCompact) {
    return (
      <div
        className={clsx(
          styles.compactWrapper,
          seamless && styles.compactWrapperSeamless,
        )}
      >
        {box}
      </div>
    );
  }

  if (isHero) return box;

  return (
    <Flex justify="center" py="5" px="9" className={styles.wideWrapper}>
      {box}
    </Flex>
  );
}

export default forwardRef(ChatComposer);
