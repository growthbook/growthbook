import { describe, expect, it } from "vitest";
import { $getRoot, $isParagraphNode, createEditor } from "lexical";
import { LinkNode } from "@lexical/link";
import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
  TRANSFORMERS,
} from "@lexical/markdown";
import {
  $isMentionNode,
  MentionNode,
  MENTION_TRANSFORMER,
} from "@/ui/RichTextEditorMentionNode";

const transformers = [MENTION_TRANSFORMER, ...TRANSFORMERS];

function load(markdown: string) {
  const editor = createEditor({
    nodes: [LinkNode, MentionNode],
    onError: (e) => {
      throw e;
    },
  });
  editor.update(() => $convertFromMarkdownString(markdown, transformers), {
    discrete: true,
  });
  return editor;
}

describe("MentionNode markdown", () => {
  it("loads tokens as mention nodes and saves them unchanged", () => {
    const markdown =
      "Dropped staging. [@Dave Reviewer](mention:user/u_dave_1) and [@Platform](mention:team/team-2), see [docs](https://x.y)";
    const editor = load(markdown);
    editor.getEditorState().read(() => {
      const paragraph = $getRoot().getFirstChild();
      if (!$isParagraphNode(paragraph)) throw new Error("no paragraph");
      const mentions = paragraph.getChildren().filter($isMentionNode);
      expect(mentions.map((m) => m.getMention())).toEqual([
        { type: "user", id: "u_dave_1", name: "Dave Reviewer" },
        { type: "team", id: "team-2", name: "Platform" },
      ]);
      expect($convertToMarkdownString(transformers)).toBe(markdown);
    });
  });

  it("reads as @Name in plain text", () => {
    load("hi [@Bob](mention:user/u_bob)")
      .getEditorState()
      .read(() => expect($getRoot().getTextContent()).toBe("hi @Bob"));
  });

  it("survives a JSON round trip, as copy and paste does", () => {
    const editor = load("[@Bob](mention:user/u_bob)");
    const json = JSON.stringify(editor.getEditorState().toJSON());
    const copy = createEditor({
      nodes: [LinkNode, MentionNode],
      onError: (e) => {
        throw e;
      },
    });
    copy.setEditorState(copy.parseEditorState(json));
    copy
      .getEditorState()
      .read(() =>
        expect($convertToMarkdownString(transformers)).toBe(
          "[@Bob](mention:user/u_bob)",
        ),
      );
  });
});
