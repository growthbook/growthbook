import {
  DecoratorNode,
  DOMConversionMap,
  DOMExportOutput,
  LexicalNode,
  NodeKey,
  SerializedLexicalNode,
  Spread,
} from "lexical";
import { ReactNode } from "react";
import type { TextMatchTransformer } from "@lexical/markdown";
import { PiUsersBold } from "react-icons/pi";
import UserAvatar from "@/components/Avatar/UserAvatar";
import {
  mentionFromMatch,
  mentionLabel,
  mentionToken,
  MENTION_TOKEN_IMPORT,
  MENTION_TOKEN_TYPED,
  type Mention,
  type MentionType,
} from "@/components/Markdown/mentions";
import styles from "./RichTextEditorMentions.module.scss";

export type SerializedMentionNode = Spread<
  { mentionType: MentionType; mentionId: string; name: string },
  SerializedLexicalNode
>;

// A picked member or team, drawn as a chip and saved as its mention token.
export class MentionNode extends DecoratorNode<ReactNode> {
  __mentionType: MentionType;
  __mentionId: string;
  __name: string;

  static getType(): string {
    return "rich-text-mention";
  }

  static clone(node: MentionNode): MentionNode {
    return new MentionNode(node.getMention(), node.__key);
  }

  constructor({ type, id, name }: Mention, key?: NodeKey) {
    super(key);
    this.__mentionType = type;
    this.__mentionId = id;
    this.__name = mentionLabel(name);
  }

  static importJSON(serialized: SerializedMentionNode): MentionNode {
    return new MentionNode({
      type: serialized.mentionType,
      id: serialized.mentionId,
      name: serialized.name,
    });
  }

  exportJSON(): SerializedMentionNode {
    return {
      ...super.exportJSON(),
      type: MentionNode.getType(),
      version: 1,
      mentionType: this.__mentionType,
      mentionId: this.__mentionId,
      name: this.__name,
    };
  }

  static importDOM(): DOMConversionMap | null {
    return {
      span: (element: HTMLElement) =>
        element.hasAttribute("data-mention-id")
          ? {
              conversion: (el: HTMLElement) => ({
                node: new MentionNode({
                  type:
                    el.getAttribute("data-mention-type") === "team"
                      ? "team"
                      : "user",
                  id: el.getAttribute("data-mention-id") || "",
                  name: (el.textContent || "").replace(/^@/, ""),
                }),
              }),
              priority: 1,
            }
          : null,
    };
  }

  exportDOM(): DOMExportOutput {
    const element = document.createElement("span");
    element.setAttribute("data-mention-type", this.__mentionType);
    element.setAttribute("data-mention-id", this.__mentionId);
    element.textContent = `@${this.__name}`;
    return { element };
  }

  createDOM(): HTMLElement {
    const span = document.createElement("span");
    span.contentEditable = "false";
    return span;
  }

  updateDOM(): false {
    return false;
  }

  isInline(): true {
    return true;
  }

  // Backspace removes the chip outright instead of first selecting it.
  isKeyboardSelectable(): false {
    return false;
  }

  getTextContent(): string {
    return `@${this.__name}`;
  }

  getMention(): Mention {
    return {
      type: this.__mentionType,
      id: this.__mentionId,
      name: this.__name,
    };
  }

  decorate(): ReactNode {
    return (
      <span className={styles.chip}>
        {this.__mentionType === "team" ? (
          <span className={styles.chipTeam}>
            <PiUsersBold size={10} />
          </span>
        ) : (
          <UserAvatar name={this.__name} size="xs" variant="solid" />
        )}
        {this.__name}
      </span>
    );
  }
}

export function $createMentionNode(mention: Mention): MentionNode {
  return new MentionNode(mention);
}

export function $isMentionNode(
  node: LexicalNode | null | undefined,
): node is MentionNode {
  return node instanceof MentionNode;
}

// `[@Name](mention:user/<id>)`; must precede the link transformer.
export const MENTION_TRANSFORMER: TextMatchTransformer = {
  dependencies: [MentionNode],
  export: (node) =>
    $isMentionNode(node) ? mentionToken(node.getMention()) : null,
  importRegExp: MENTION_TOKEN_IMPORT,
  regExp: MENTION_TOKEN_TYPED,
  replace: (textNode, match) => {
    textNode.replace($createMentionNode(mentionFromMatch(match)));
  },
  trigger: ")",
  type: "text-match",
};
