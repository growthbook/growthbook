import dynamic from "next/dynamic";
import {
  type ComponentType,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  createElement,
  useId,
} from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Ace } from "ace-builds";
import type { IAceEditorProps } from "react-ace";
import clsx from "clsx";
import { Flex } from "@radix-ui/themes";
import Button from "@/ui/Button";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import { CursorData } from "@/components/Segments/SegmentForm";
import {
  CODE_FONT_SIZE,
  getAceCodeCss,
  getCodeTheme,
} from "@/components/SyntaxHighlighting/codeTheme";
import { darkCss } from "@/components/SyntaxHighlighting/darkColors";
import { FullscreenIcon } from "@/ui/ActionIcons";
import { RadixStatusIcon } from "@/ui/HelperText";
import FieldIndicator, {
  CopyFieldIndicator,
  FieldIndicatorCorner,
} from "@/ui/FieldIndicator";
import {
  getJsonLinePath,
  getJsonPathLine,
} from "@/components/Features/jsonFieldLines";
import { EDITOR_LINE_HEIGHT } from "@/components/Forms/codeEditorHeight";
import Field, { FieldProps } from "./Field";
import { describeJsonSyntaxError } from "./jsonSyntaxHints";
import styles from "./CodeTextArea.module.scss";

export type AceCompletion = {
  caption: string;
  value: string;
  meta: string;
  score: number;
  // The path this is a field of, "" for a standalone name; unset offers it for any unknown path.
  parent?: string;
};

interface AceEditorProps extends IAceEditorProps {
  completions?: AceCompletion[];
}

interface AceModule {
  config: { setModuleUrl: (path: string, url: string) => void };
  require: (path: string) => unknown;
  define: (
    name: string,
    deps: string[],
    factory: (
      require: (path: string) => unknown,
      exports: Record<string, unknown>,
    ) => void,
  ) => void;
}

interface AceTheme {
  cssClass: string;
  cssText: string;
}

interface AceDom {
  importCssString: (cssText: string, id: string, target?: boolean) => void;
}

const completionsByEditor = new WeakMap<Ace.Editor, AceCompletion[]>();

const MEMBER_CHAIN = /((?:[A-Za-z_$][\w$]*(?:\[[^\]]*\])*\??\.)+)$/;

// `x = feature?.rules[0].` reads from `feature.rules[]`.
function objectPathBefore(code: string): string {
  const chain = code.match(MEMBER_CHAIN)?.[1] ?? "";
  return chain
    .replace(/\?/g, "")
    .replace(/\[[^\]]*\]/g, "[]")
    .slice(0, -1);
}

// A sentence's words and full stops are not code to complete.
const inProse = (session: Ace.EditSession, at: Ace.Point) =>
  /comment|string/.test(session.getTokenAt(at.row, at.column)?.type ?? "");

const isScoped = (completion: AceCompletion) =>
  (completion.parent ?? null) !== null;

// An array's fields belong to its items, at `path[]`.
function isArrayPath(completions: AceCompletion[], path: string): boolean {
  const dot = path.lastIndexOf(".");
  return completions.some(
    (c) =>
      c.parent === `${path}[]` ||
      (dot > 0 &&
        c.meta === "array" &&
        c.parent === path.slice(0, dot) &&
        c.caption === path.slice(dot + 1)),
  );
}

// Fields of a same-named path elsewhere, else every key offered for untraced variables.
function fieldsOfUnknownPath(
  completions: AceCompletion[],
  path: string,
): AceCompletion[] {
  const lastPart = path.slice(path.lastIndexOf(".") + 1);
  const borrowed = new Map<string, AceCompletion>();
  for (const completion of completions) {
    const parent = completion.parent ?? "";
    if (
      (parent === lastPart || parent.endsWith(`.${lastPart}`)) &&
      !borrowed.has(completion.caption)
    ) {
      borrowed.set(completion.caption, completion);
    }
  }
  return borrowed.size
    ? [...borrowed.values()]
    : completions.filter((c) => !isScoped(c));
}

export function matchingCompletions(
  completions: AceCompletion[],
  prefix: string,
  codeBefore: string,
): AceCompletion[] {
  let offered = completions;
  if (completions.some(isScoped)) {
    const path = objectPathBefore(codeBefore);
    const fields = completions.filter((c) => c.parent === path);
    offered =
      fields.length || path === ""
        ? fields
        : isArrayPath(completions, path)
          ? []
          : fieldsOfUnknownPath(completions, path);
  }
  const lowerPrefix = prefix.trim().toLowerCase();
  const matches = (text: string) =>
    text
      .toLowerCase()
      .split(".")
      .some((part) => part.startsWith(lowerPrefix));
  return offered.filter(
    // A Data Source without all three levels (db, schema, table) gives empty values.
    ({ value, caption }) =>
      value !== "" && (!lowerPrefix || matches(value) || matches(caption)),
  );
}

const LIGHT_THEME = "textmate";
const DARK_THEME = "textmate_dark";

const AceEditor = dynamic(
  async () => {
    // Load ace first - other modules expect global `ace`
    const aceModule = await import("ace-builds/src-min-noconflict/ace");
    const ace = (aceModule as { default?: AceModule }).default ?? aceModule;
    if (typeof window !== "undefined") {
      (window as unknown as { ace: unknown }).ace = ace;
    }

    const [reactAce, jsonWorker, jsWorker, yamlWorker] = await Promise.all([
      import("react-ace"),
      import("ace-builds/src-min-noconflict/worker-json"),
      import("ace-builds/src-min-noconflict/worker-javascript"),
      import("ace-builds/src-min-noconflict/worker-yaml"),
      import("ace-builds/src-min-noconflict/ext-language_tools"),
      import("ace-builds/src-min-noconflict/ext-searchbox"),
      import("ace-builds/src-min-noconflict/mode-sql"),
      import("ace-builds/src-min-noconflict/mode-javascript"),
      // TypeScript mode is highlighting-only (its `createWorker` returns null),
      // so TS schemas don't get flagged by the JavaScript (JSHint) validator.
      import("ace-builds/src-min-noconflict/mode-typescript"),
      import("ace-builds/src-min-noconflict/mode-python"),
      import("ace-builds/src-min-noconflict/mode-yaml"),
      import("ace-builds/src-min-noconflict/mode-json"),
      // Highlighting-only modes (no worker).
      import("ace-builds/src-min-noconflict/mode-protobuf"),
      import("ace-builds/src-min-noconflict/mode-golang"),
      import("ace-builds/src-min-noconflict/mode-rust"),
      import("ace-builds/src-min-noconflict/theme-textmate"),
    ]);

    // Workers: raw-loader gives us source; create blob: URLs for Ace
    const toWorkerUrl = (mod: { default: string }) =>
      URL.createObjectURL(
        new Blob([mod.default], { type: "application/javascript" }),
      );
    const jsonWorkerUrl = toWorkerUrl(jsonWorker);
    const jsWorkerUrl = toWorkerUrl(jsWorker);
    const yamlWorkerUrl = toWorkerUrl(yamlWorker);

    const aceTyped = ace as AceModule;
    aceTyped.config.setModuleUrl("ace/mode/json_worker", jsonWorkerUrl);
    aceTyped.config.setModuleUrl("ace/mode/javascript_worker", jsWorkerUrl);
    aceTyped.config.setModuleUrl("ace/mode/yaml_worker", yamlWorkerUrl);

    // Ace leaves the rest of a line unstyled after 2,000 tokens, and a stored
    // condition or JSON value is often one minified line of far more
    (
      aceTyped.require("ace/tokenizer") as {
        Tokenizer: {
          prototype: { $setMaxTokenCount: (count: number) => void };
        };
      }
    ).Tokenizer.prototype.$setMaxTokenCount(100_000);

    // Ace draws its own gutter, so a marked line's icon is CSS: HelperText's
    // icon for each status, rendered once into a mask.
    for (const status of ["error", "warning", "info"] as const) {
      const host = document.createElement("div");
      const root = createRoot(host);
      flushSync(() =>
        root.render(<RadixStatusIcon status={status} size="sm" />),
      );
      document.documentElement.style.setProperty(
        `--code-mark-${status}`,
        `url("data:image/svg+xml,${encodeURIComponent(host.innerHTML)}")`,
      );
      root.unmount();
    }

    // Dark is the light theme inverted, not a theme of its own.
    const light = aceTyped.require(`ace/theme/${LIGHT_THEME}`) as AceTheme;
    const darkClass = `${light.cssClass}-dark`;
    const darkCssText = darkCss(light.cssText).replaceAll(
      `.${light.cssClass}`,
      `.${darkClass}`,
    );
    aceTyped.define(
      `ace/theme/${DARK_THEME}`,
      ["require", "exports", "ace/lib/dom"],
      (require, exports) => {
        exports.isDark = true;
        exports.cssClass = darkClass;
        exports.cssText = darkCssText;
        (require("ace/lib/dom") as AceDom).importCssString(
          darkCssText,
          darkClass,
          false,
        );
      },
    );

    const AceEditorWithCompletions = (props: AceEditorProps) => {
      const { completions, onLoad, ...otherProps } = props;
      const [editor, setEditor] = useState<Ace.Editor | null>(null);
      useEffect(() => {
        if (editor) completionsByEditor.set(editor, completions ?? []);
      }, [editor, completions]);

      const handleLoad = (editorInstance: Ace.Editor) => {
        const offered = () => completionsByEditor.get(editorInstance) ?? [];
        // Set on the editor: language_tools' own list is shared by every editor on the page.
        editorInstance.completers = [
          {
            getCompletions: (editor, session, pos, prefix, callback) =>
              callback(
                null,
                offered().some(isScoped) && inProse(session, pos)
                  ? []
                  : matchingCompletions(
                      offered(),
                      prefix,
                      session
                        .getLine(pos.row)
                        .slice(0, pos.column - prefix.length),
                    ),
              ),
            identifierRegexps: [/[a-zA-Z_0-9{]/],
          },
        ];
        // Ace opens suggestions on a word, not on the dot that asks for an object's fields.
        editorInstance.commands.on("afterExec", ({ command, args }) => {
          if (
            command.name !== "insertstring" ||
            (args as unknown) !== "." ||
            !offered().some(isScoped)
          ) {
            return;
          }
          const { session } = editorInstance;
          const cursor = editorInstance.getCursorPosition();
          const readsObject = MEMBER_CHAIN.test(
            session.getLine(cursor.row).slice(0, cursor.column),
          );
          if (readsObject && !inProse(session, cursor)) {
            editorInstance.execCommand("startAutocomplete");
          }
        });
        setEditor(editorInstance);
        if (onLoad) {
          onLoad(editorInstance);
        }
      };

      return createElement(
        (reactAce as { default: ComponentType<IAceEditorProps> }).default,
        { ...otherProps, onLoad: handleLoad },
      );
    };

    AceEditorWithCompletions.displayName = "AceEditorWithCompletions";

    return AceEditorWithCompletions;
  },
  {
    ssr: false,
  },
);

export type Language =
  | "sql"
  | "json"
  | "javascript"
  | "typescript"
  | "python"
  | "yml"
  | "protobuf"
  | "golang"
  | "rust";

export const FIVE_LINES_HEIGHT = Math.round(5 * EDITOR_LINE_HEIGHT);
export const TEN_LINES_HEIGHT = Math.round(10 * EDITOR_LINE_HEIGHT);
// A header's, added to a resizable editor's height so its lines keep theirs.
export const HEADER_HEIGHT = 29;

type CodeTextAreaFieldProps = Omit<
  FieldProps,
  | "value"
  | "onChange"
  | "options"
  | "multi"
  | "initialOption"
  | "render"
  | "ref"
>;

// `line` is 1-based.
export type LineMark = {
  line: number;
  text: string;
  type: "error" | "warning";
};

export type Props = CodeTextAreaFieldProps & {
  language: Language;
  value: string;
  setValue: (value: string) => void;
  setCursorData?: (data: CursorData) => void;
  minLines?: number;
  maxLines?: number;
  paddingTop?: number;
  // Hide the fold-widget caret so the line-number gutter is as narrow as
  // possible — useful for cramped inline editors (e.g. feature/config values).
  slimGutter?: boolean;
  fullHeight?: boolean;
  onCtrlEnter?: () => void;
  onFormatShortcut?: () => void;
  wrapperClassName?: string;
  completions?: AceCompletion[];
  resizable?: boolean;
  defaultHeight?: number;
  showCopyButton?: boolean;
  showFullscreenButton?: boolean;
  // When set, the in-editor fullscreen button calls this instead of toggling
  // CodeTextArea's own fullscreen — lets a parent own a custom fullscreen view.
  onRequestFullscreen?: () => void;
  // Exposes the underlying Ace editor once loaded, so a parent can do cursor-
  // aware edits (e.g. inserting a token at the cursor).
  onEditorLoad?: (editor: Ace.Editor) => void;
  // A value's editor: framed like the value's display, with quieter chrome (no
  // print margin, cursor line only while focused, scrollbars only on hover).
  matchValueDisplay?: boolean;
  // Ace's print margin, the guide at the soft-wrap column. Off by default with
  // matchValueDisplay.
  printMargin?: boolean;
  // 1-based lines to highlight, marking what differs: from sibling values, or
  // from what a sparse value inherits.
  highlightLines?: number[];
  // Marks in the gutter, each with its message on hover.
  lineMarks?: LineMark[];
  // More `EditorAction`s, shown before copy and fullscreen.
  actions?: ReactNode;
  // A slim bar inside the frame, above the first line.
  header?: ReactNode;
  // Taller than HEADER_HEIGHT, for a bar that holds a larger control.
  headerHeight?: number;
  // Read-only without looking disabled, e.g. a computed view of an editor's.
  readOnly?: boolean;
  // Focuses the editor once it loads, its cursor at the start.
  autoFocus?: boolean;
  // Which form of a value the text is, where one editor shows several. Undo
  // stops at a switch, as it would put one form's text in another's place.
  historyKey?: string;
};

// Ace re-wraps a line on every edit, so wrapping one this long (minified JSON)
// makes typing lag; such text scrolls sideways instead.
const MAX_WRAPPED_LINE = 10_000;

function hasLongLine(text: string): boolean {
  if (text.length <= MAX_WRAPPED_LINE) return false;
  let start = 0;
  while (start < text.length) {
    const end = text.indexOf("\n", start);
    const stop = end === -1 ? text.length : end;
    if (stop - start > MAX_WRAPPED_LINE) return true;
    start = stop + 1;
  }
  return false;
}

// An icon button in the editor's corner, beside copy and fullscreen: a text
// field's indicator, shown while the editor is hovered or focused.
export function EditorAction({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <FieldIndicator label={label} onClick={onClick} reveal>
      {icon}
    </FieldIndicator>
  );
}

// The editor's frame and header bar, around a plain text area used in its
// place.
export function CodeTextAreaFrame({
  header,
  children,
}: {
  header: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={clsx(styles.frame, styles.withHeader)}>
      <div className={styles.header} style={{ height: HEADER_HEIGHT }}>
        {header}
      </div>
      {children}
    </div>
  );
}

// Past this, finding the cursor's place on every outside change isn't worth it.
const MAX_PLACE_KEPT = 100_000;

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

type AceRange = new (
  startRow: number,
  startColumn: number,
  endRow: number,
  endColumn: number,
) => Ace.Range;

export default function CodeTextArea({
  language,
  value,
  setValue,
  placeholder,
  minLines = 10,
  maxLines = 50,
  paddingTop = 0,
  slimGutter = false,
  setCursorData,
  fullHeight,
  onCtrlEnter,
  onFormatShortcut,
  wrapperClassName,
  completions,
  resizable = false,
  defaultHeight = TEN_LINES_HEIGHT, // for resizable
  showCopyButton = false,
  showFullscreenButton = false,
  onRequestFullscreen,
  onEditorLoad,
  matchValueDisplay = false,
  printMargin = !matchValueDisplay,
  highlightLines,
  lineMarks,
  actions,
  header,
  headerHeight = HEADER_HEIGHT,
  containerClassName,
  readOnly = false,
  autoFocus = false,
  historyKey,
  ...otherProps
}: Props) {
  const fieldProps = otherProps as CodeTextAreaFieldProps;
  const { theme } = useAppearanceUITheme();
  const [editor, setEditor] = useState<null | Ace.Editor>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const editorBox = useRef<HTMLDivElement>(null);
  const editorUid = useId();
  const editorScope = `[data-editor-uid="${editorUid}"]`;
  const codeTheme = getCodeTheme(theme);
  const showHeader = !!header && !isFullscreen;

  // Throttle cursor updates to avoid excessive re-renders
  const cursorUpdateTimeoutRef = useRef<NodeJS.Timeout>();
  const loadTimeoutRef = useRef<NodeJS.Timeout>();

  const heightProps =
    fullHeight || resizable ? { height: "100%" } : { minLines, maxLines };

  // Handle Ctrl+Enter binding
  useEffect(() => {
    if (!editor) return;
    if (!onCtrlEnter) return;

    editor.commands.bindKey(
      {
        win: "Ctrl-enter",
        mac: "Command-enter",
      },
      {
        exec: onCtrlEnter,
        name: "ctrl-enter",
      },
    );
  }, [editor, onCtrlEnter]);

  useEffect(() => {
    if (!editor || !onFormatShortcut) return;

    editor.commands.addCommand({
      name: "format-shortcut",
      bindKey: { win: "Ctrl-Shift-F", mac: "Command-Shift-F" },
      exec: onFormatShortcut,
    });
    return () => editor.commands.removeCommand("format-shortcut");
  }, [editor, onFormatShortcut]);

  useEffect(() => {
    editor?.renderer.setScrollMargin(paddingTop, 0, 0, 0);
  }, [editor, paddingTop]);

  useEffect(() => {
    if (!editor || !highlightLines?.length) return;
    const ace = (window as unknown as { ace: AceModule }).ace;
    const { Range } = ace.require("ace/range") as { Range: AceRange };
    const session = editor.session;
    const markers = highlightLines.map((line) =>
      session.addMarker(
        // To the line's end, so a wrapped line is marked on every row.
        new Range(line - 1, 0, line - 1, Infinity),
        styles.highlightedLine,
        "fullLine",
      ),
    );
    return () => markers.forEach((id) => session.removeMarker(id));
  }, [editor, highlightLines]);

  // The gutter's marks: the caller's, kept beside the editor's own (which it
  // replaces on each re-check), and a plainly worded JSON syntax error.
  useEffect(() => {
    if (!editor || (language !== "json" && !lineMarks?.length)) return;
    const session = editor.session;
    const mine: Ace.Annotation[] = (lineMarks ?? []).map(
      ({ line, text, type }) => ({ row: line - 1, column: 0, text, type }),
    );
    const tidy = () => {
      const current = session.getAnnotations();
      const own = current.filter((a) => !mine.includes(a));
      const plain =
        language === "json"
          ? own.map((a) => {
              const text = describeJsonSyntaxError(
                session.getValue(),
                a.row ?? 0,
                a.column ?? 0,
                a.text,
              );
              return text === a.text ? a : { ...a, text };
            })
          : own;
      if (
        plain.every((a, i) => a === own[i]) &&
        mine.every((a) => current.includes(a))
      ) {
        return;
      }
      session.setAnnotations([...plain, ...mine]);
    };
    tidy();
    // Missing from Ace's typed event names.
    const events = session as unknown as {
      on: (name: "changeAnnotation", callback: () => void) => void;
      off: (name: "changeAnnotation", callback: () => void) => void;
    };
    events.on("changeAnnotation", tidy);
    return () => {
      events.off("changeAnnotation", tidy);
      session.setAnnotations(
        session.getAnnotations().filter((a) => !mine.includes(a)),
      );
    };
  }, [editor, lineMarks, language]);

  // JSON replaced from outside keeps the cursor on the value it was in. Read
  // here, while the editor still holds the text it's leaving.
  const leaving =
    editor && language === "json" && value.length < MAX_PLACE_KEPT
      ? editor.getValue()
      : value;
  // Until the editor has been focused, its cursor is only where loading the
  // text left it, which isn't a place to keep.
  const [cursorPlaced, setCursorPlaced] = useState(false);
  useEffect(() => {
    if (!editor) return;
    const placed = () => setCursorPlaced(true);
    editor.on("focus", placed);
    return () => editor.off("focus", placed);
  }, [editor]);
  const cursor =
    editor && cursorPlaced && leaving !== value
      ? editor.getCursorPosition()
      : null;
  const place =
    editor && cursor
      ? {
          path: getJsonLinePath(leaving, cursor.row + 1, cursor.column),
          column: cursor.column - indentOf(editor.session.getLine(cursor.row)),
        }
      : null;
  useEffect(() => {
    if (!editor || !place?.path) return;
    const line = getJsonPathLine(value, place.path);
    if (line === null) return;
    const row = line - 1;
    editor.moveCursorTo(
      row,
      Math.max(0, indentOf(editor.session.getLine(row)) + place.column),
    );
    editor.clearSelection();
    editor.scrollToLine(row, true, false, () => {});
    // Only for the replaced text; `place` is that render's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, value]);

  useEffect(() => {
    editor?.session.getUndoManager().reset();
  }, [editor, historyKey]);

  // A height the user dragged to stays, whatever the default becomes.
  const [draggedHeight, setDraggedHeight] = useState<number | null>(null);
  const frameHeight =
    draggedHeight ?? defaultHeight + (showHeader ? headerHeight : 0);
  const renderedHeight = useRef(frameHeight);
  useLayoutEffect(() => {
    renderedHeight.current = frameHeight;
  }, [frameHeight]);

  // Auto-resize editor when container size changes
  useEffect(() => {
    const container = containerRef.current;
    if (!editor || !container) return;
    if (!fullHeight && !resizable && !isFullscreen) return;

    // Debounce resize calls to avoid excessive editor.resize() calls
    let resizeTimeout: NodeJS.Timeout;
    const resizeObserver = new ResizeObserver(() => {
      const height = parseFloat(container.style.height);
      if (Number.isFinite(height) && height !== renderedHeight.current) {
        setDraggedHeight(height);
      }
      clearTimeout(resizeTimeout);
      resizeTimeout = setTimeout(() => editor.resize(), 100);
    });
    resizeObserver.observe(container);

    return () => {
      clearTimeout(resizeTimeout);
      resizeObserver.disconnect();
    };
  }, [editor, fullHeight, resizable, isFullscreen]);

  // Resize and focus editor when entering/exiting fullscreen
  useEffect(() => {
    if (!editor) return;
    // Small delay to allow CSS transition to complete
    const timer = setTimeout(() => {
      editor.resize();
      if (isFullscreen) {
        editor.focus();
      }
    }, 50);
    return () => clearTimeout(timer);
  }, [editor, isFullscreen]);

  // Full screen lifts the editor out of what would keep it under the rest of
  // the page: an isolated box around it (a scroll area's) or a sticky one.
  useLayoutEffect(() => {
    if (!isFullscreen) return;
    const lifted: [HTMLElement, string, string, string][] = [];
    const lift = (el: HTMLElement, prop: string, value: string) => {
      lifted.push([
        el,
        prop,
        el.style.getPropertyValue(prop),
        el.style.getPropertyPriority(prop),
      ]);
      el.style.setProperty(prop, value, "important");
    };
    for (
      let el = editorBox.current?.parentElement;
      el && el !== document.body;
      el = el.parentElement
    ) {
      const { isolation, position } = getComputedStyle(el);
      if (isolation === "isolate") lift(el, "isolation", "auto");
      if (position === "sticky") lift(el, "position", "static");
    }
    return () => {
      for (const [el, prop, value, priority] of lifted) {
        if (value) el.style.setProperty(prop, value, priority);
        else el.style.removeProperty(prop);
      }
    };
  }, [isFullscreen]);

  // Escape key to exit fullscreen
  useEffect(() => {
    if (!isFullscreen) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setIsFullscreen(false);
      }
    };
    document.addEventListener("keydown", handleEscape, true);
    return () => document.removeEventListener("keydown", handleEscape, true);
  }, [isFullscreen]);

  // Cleanup cursor timeout on unmount
  useEffect(() => {
    return () => {
      if (cursorUpdateTimeoutRef.current) {
        clearTimeout(cursorUpdateTimeoutRef.current);
      }
      // An editor gone before its load timer fires has no selection to clear.
      clearTimeout(loadTimeoutRef.current);
    };
  }, []);

  return (
    <Field
      size="legacy"
      {...fieldProps}
      containerClassName={clsx(fullHeight ? "h-100" : "", containerClassName)}
      render={(id) => {
        return (
          <>
            <style>{`
              .code-editor-fullscreen {
                position: fixed;
                top: 0;
                left: 0;
                right: 0;
                bottom: 0;
                z-index: 1050;
                background-color: var(--color-surface-solid);
                padding: 1rem;
                display: flex;
                flex-direction: column;
              }
              .code-editor-fullscreen .editor-container {
                flex: 1;
                overflow: hidden;
              }
              ${getAceCodeCss(editorScope, codeTheme, language)}
            `}</style>
            <div
              ref={editorBox}
              id={editorUid}
              data-editor-uid={editorUid}
              className={clsx(styles.editor, {
                [styles.valueEditor]: matchValueDisplay,
                [styles.readOnly]: readOnly,
                "ace-editor-disabled": fieldProps.disabled,
                "h-100": fullHeight && !isFullscreen,
                "code-editor-fullscreen": isFullscreen,
              })}
            >
              {isFullscreen ? (
                <Flex align="center" gap="3" mb="2" justify="between">
                  <label className="mb-0 d-block font-weight-bold">
                    {fieldProps.label}
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    color="gray"
                    variant="ghost"
                    onClick={() => setIsFullscreen(false)}
                  >
                    Exit full screen (ESC)
                  </Button>
                </Flex>
              ) : null}
              <div
                ref={containerRef}
                className={clsx(
                  styles.frame,
                  "gb-field-indicator-host",
                  wrapperClassName,
                  {
                    [styles.withHeader]: showHeader,
                    "h-100": fullHeight,
                    "editor-container": isFullscreen,
                  },
                )}
                style={{
                  ...(resizable && !isFullscreen
                    ? {
                        resize: "vertical",
                        // Only so it resizes; the editor scrolls itself.
                        overflow: "hidden",
                        height: !fullHeight ? frameHeight : undefined,
                      }
                    : {}),
                }}
              >
                {fieldProps.disabled && (
                  <style>{`
                    .ace-editor-disabled .ace_content {
                      background-color: ${
                        theme === "light"
                          ? "rgba(180, 180, 180, 0.20)"
                          : "rgba(110, 110, 110, 0.25)"
                      };
                    }
                    .ace-editor-disabled .ace_gutter {
                      background-color: ${
                        theme === "light"
                          ? "rgba(180, 180, 180, 0.10)"
                          : "rgba(110, 110, 110, 0.15)"
                      } !important;
                    }
                  `}</style>
                )}
                {showHeader ? (
                  <div
                    className={styles.header}
                    style={{ height: headerHeight }}
                  >
                    {header}
                  </div>
                ) : null}
                <AceEditor
                  name={id}
                  onLoad={(e) => {
                    setEditor(e);
                    onEditorLoad?.(e);
                    // Clear auto-selection after editor loads
                    loadTimeoutRef.current = setTimeout(() => {
                      e.clearSelection();
                      if (!autoFocus) return;
                      e.moveCursorTo(0, 0);
                      e.focus();
                    }, 100);
                  }}
                  mode={language === "yml" ? "yaml" : language}
                  theme={theme === "light" ? LIGHT_THEME : DARK_THEME}
                  width="inherit"
                  value={value}
                  onChange={(newValue) => setValue(newValue)}
                  placeholder={placeholder}
                  fontSize={CODE_FONT_SIZE}
                  completions={completions}
                  {...heightProps}
                  setOptions={{
                    wrap: !hasLongLine(value),
                    ...(printMargin ? {} : { showPrintMargin: false }),
                    ...(slimGutter ? { showFoldWidgets: false } : {}),
                    ...(language === "sql" || completions?.length
                      ? {
                          enableBasicAutocompletion: true,
                          enableLiveAutocompletion: true,
                        }
                      : {}),
                  }}
                  readOnly={fieldProps.disabled || readOnly}
                  onCursorChange={(e) => {
                    if (!setCursorData) return;
                    // Throttle cursor updates to reduce performance impact on large files
                    clearTimeout(cursorUpdateTimeoutRef.current);
                    cursorUpdateTimeoutRef.current = setTimeout(() => {
                      setCursorData({
                        row: e.cursor.row,
                        column: e.cursor.column,
                        input: e.cursor.document.$lines,
                      });
                    }, 150);
                  }}
                />
                {(actions || showCopyButton || showFullscreenButton) && (
                  // A value display's buttons sit 16px in.
                  <FieldIndicatorCorner right={matchValueDisplay ? 16 : 14}>
                    {actions}
                    {showCopyButton && (
                      <CopyFieldIndicator value={value} reveal />
                    )}
                    {showFullscreenButton && (
                      <EditorAction
                        key={isFullscreen ? "exit" : "enter"}
                        label={
                          isFullscreen
                            ? "Exit full screen (ESC)"
                            : readOnly
                              ? "View in full screen"
                              : "Edit in full screen"
                        }
                        icon={<FullscreenIcon exit={isFullscreen} size="sm" />}
                        onClick={() => {
                          if (onRequestFullscreen) {
                            onRequestFullscreen();
                          } else {
                            setIsFullscreen(!isFullscreen);
                          }
                        }}
                      />
                    )}
                  </FieldIndicatorCorner>
                )}
              </div>
            </div>
          </>
        );
      }}
    />
  );
}
