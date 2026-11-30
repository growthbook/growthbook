import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { MenuOption } from "@lexical/react/LexicalMenuOption";
import {
  LexicalTypeaheadMenuPlugin,
  useBasicTypeaheadTriggerMatch,
} from "@lexical/react/LexicalTypeaheadMenuPlugin";
import { $createTextNode, TextNode } from "lexical";
import { Theme } from "@radix-ui/themes";
import { useUser } from "@/services/UserContext";
import MentionItem from "@/components/Markdown/MentionItem";
import {
  filterMentionCandidates,
  memberMentionHint,
  teamMentionHint,
  type MentionCandidate,
} from "@/components/Markdown/mentions";
import { $createMentionNode } from "./RichTextEditorMentionNode";
import styles from "./RichTextEditorMentions.module.scss";

const GUTTER = 8;
const CARET_GAP = 4;

class MentionOption extends MenuOption {
  candidate: MentionCandidate;
  constructor(candidate: MentionCandidate) {
    super(`${candidate.type}/${candidate.id}`);
    this.candidate = candidate;
  }
}

// Lexical puts the anchor at the "@" but only keeps the menu inside the
// editor's right edge. This holds it under the caret and inside the editor,
// or the viewport when the editor is narrower than the menu, and flips it
// above the caret when there is no room below.
function useClampedMenu(
  menuRef: React.RefObject<HTMLUListElement | null>,
  anchor: HTMLElement,
  root: HTMLElement | null,
) {
  useLayoutEffect(() => {
    const place = () => {
      const menu = menuRef.current;
      if (!menu || !root) return;
      const origin = anchor.getBoundingClientRect();
      const selection = window.getSelection();
      const caret =
        selection && selection.rangeCount
          ? selection.getRangeAt(0).getBoundingClientRect()
          : null;
      const caretTop = caret?.height ? caret.top : origin.top;
      const caretBottom = caret?.height ? caret.bottom : origin.bottom;

      const { width, height } = menu.getBoundingClientRect();
      const bounds = root.getBoundingClientRect();
      let x = Math.max(
        Math.min(origin.left, bounds.right - width),
        bounds.left,
      );
      x = Math.max(Math.min(x, window.innerWidth - GUTTER - width), GUTTER);

      const below = caretBottom + CARET_GAP;
      const y =
        below + height > window.innerHeight - GUTTER &&
        caretTop - CARET_GAP - height >= GUTTER
          ? caretTop - CARET_GAP - height
          : below;

      menu.style.left = `${Math.round(x - origin.left)}px`;
      menu.style.top = `${Math.round(y - origin.top)}px`;
    };
    place();
    // Lexical moves the anchor as the query changes.
    const observer = new MutationObserver(place);
    observer.observe(anchor, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  });
}

function MentionMenu({
  anchor,
  options,
  selectedIndex,
  onHighlight,
  onPick,
}: {
  anchor: HTMLElement;
  options: MentionOption[];
  selectedIndex: number | null;
  onHighlight: (index: number) => void;
  onPick: (option: MentionOption) => void;
}) {
  const [editor] = useLexicalComposerContext();
  const menuRef = useRef<HTMLUListElement>(null);
  useClampedMenu(menuRef, anchor, editor.getRootElement());

  return (
    <ul
      ref={menuRef}
      className={styles.menu}
      role="listbox"
      aria-label="Mentions"
    >
      {options.map((option, i) => (
        <Fragment key={option.key}>
          {i > 0 && option.candidate.type !== options[i - 1].candidate.type ? (
            <li role="separator" className={styles.separator} />
          ) : null}
          <li
            ref={(el) => option.setRefElement(el)}
            role="option"
            aria-selected={selectedIndex === i}
            className={clsx(
              styles.item,
              selectedIndex === i && styles.selected,
            )}
            onMouseEnter={() => onHighlight(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(option)}
          >
            <MentionItem
              entity={option.candidate}
              highlighted={selectedIndex === i}
            />
          </li>
        </Fragment>
      ))}
    </ul>
  );
}

// "@" picks an org member or team and inserts a MentionNode, which exports as
// the `[@Name](mention:user/u_123)` token the back-end parses.
export default function RichTextEditorMentions() {
  const [editor] = useLexicalComposerContext();
  const { users, teams } = useUser();
  const [query, setQuery] = useState<string | null>(null);

  const candidates = useMemo<MentionCandidate[]>(
    () => [
      ...[...users.values()].map((u) => ({
        type: "user" as const,
        id: u.id,
        name: u.name || u.email,
        hint: u.name ? memberMentionHint(u.email) : undefined,
      })),
      ...(teams ?? []).map((t) => ({
        type: "team" as const,
        id: t.id,
        name: t.name,
        hint: teamMentionHint(t.members?.length ?? 0),
      })),
    ],
    [users, teams],
  );

  const options = useMemo(
    () =>
      query === null
        ? []
        : filterMentionCandidates(candidates, query).map(
            (c) => new MentionOption(c),
          ),
    [candidates, query],
  );

  const triggerFn = useBasicTypeaheadTriggerMatch("@", {
    minLength: 0,
    allowWhitespace: true,
  });

  const onSelectOption = (
    option: MentionOption,
    nodeToReplace: TextNode | null,
    closeMenu: () => void,
  ) => {
    editor.update(() => {
      const mention = $createMentionNode(option.candidate);
      if (nodeToReplace) nodeToReplace.replace(mention);
      const space = $createTextNode(" ");
      mention.insertAfter(space);
      space.select();
      closeMenu();
    });
  };

  return (
    <LexicalTypeaheadMenuPlugin<MentionOption>
      onQueryChange={setQuery}
      onSelectOption={onSelectOption}
      triggerFn={triggerFn}
      options={options}
      menuRenderFn={(
        anchorElementRef,
        { selectedIndex, selectOptionAndCleanUp, setHighlightedIndex },
      ) =>
        anchorElementRef.current && options.length
          ? createPortal(
              // Lexical mounts the menu on document.body, outside the app's theme root.
              <Theme hasBackground={false}>
                <MentionMenu
                  anchor={anchorElementRef.current}
                  options={options}
                  selectedIndex={selectedIndex}
                  onHighlight={setHighlightedIndex}
                  onPick={selectOptionAndCleanUp}
                />
              </Theme>,
              anchorElementRef.current,
            )
          : null
      }
    />
  );
}
