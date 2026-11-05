import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { $createLinkNode } from "@lexical/link";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { MenuOption } from "@lexical/react/LexicalMenuOption";
import {
  LexicalTypeaheadMenuPlugin,
  useBasicTypeaheadTriggerMatch,
} from "@lexical/react/LexicalTypeaheadMenuPlugin";
import { $createTextNode, TextNode } from "lexical";
import { useUser } from "@/services/UserContext";
import MentionItem from "@/components/Markdown/MentionItem";
import {
  filterMentionCandidates,
  type MentionCandidate,
} from "@/components/Markdown/mentions";
import styles from "./RichTextEditorMentions.module.scss";

class MentionOption extends MenuOption {
  candidate: MentionCandidate;
  constructor(candidate: MentionCandidate) {
    super(`${candidate.type}/${candidate.id}`);
    this.candidate = candidate;
  }
}

// "@" picks an org member or team and inserts a link to `mention:<type>/<id>`,
// which exports as the `[@Name](mention:user/u_123)` token the back-end parses.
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
      })),
      ...(teams ?? []).map((t) => ({
        type: "team" as const,
        id: t.id,
        name: t.name,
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
      const { type, id, name } = option.candidate;
      const link = $createLinkNode(`mention:${type}/${id}`);
      link.append($createTextNode(`@${name.replace(/[[\]]/g, "").trim()}`));
      if (nodeToReplace) nodeToReplace.replace(link);
      const space = $createTextNode(" ");
      link.insertAfter(space);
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
              <ul className={styles.menu} role="listbox">
                {options.map((option, i) => (
                  <li
                    key={option.key}
                    ref={(el) => option.setRefElement(el)}
                    role="option"
                    aria-selected={selectedIndex === i}
                    className={clsx(
                      styles.item,
                      selectedIndex === i && styles.selected,
                    )}
                    onMouseEnter={() => setHighlightedIndex(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => selectOptionAndCleanUp(option)}
                  >
                    <MentionItem entity={option.candidate} />
                  </li>
                ))}
              </ul>,
              anchorElementRef.current,
            )
          : null
      }
    />
  );
}
