import { isReaction } from "shared/enterprise";
import type { ReviewAnchor } from "shared/validators";

type CommentEntry = {
  id: string;
  anchor?: ReviewAnchor | null;
  deleted?: boolean;
};

const parentOf = (entry: CommentEntry) =>
  entry.anchor?.type === "comment" ? entry.anchor.id : null;

// Deleting a comment with replies leaves a scrubbed placeholder so the replies
// keep their thread. Deleting the last reply under a placeholder removes the
// placeholder too. Reactions keep nothing alive and go with their comment.
export function planCommentRemoval(
  entries: CommentEntry[],
  id: string,
): { placeholder: boolean; remove: string[] } {
  const children = (parentId: string) =>
    entries.filter((e) => parentOf(e) === parentId);
  const reactionsTo = (parentId: string) =>
    children(parentId)
      .filter((e) => isReaction(e.anchor))
      .map((e) => e.id);
  const hasReplies = (parentId: string, ignoring: Set<string>) =>
    children(parentId).some(
      (e) => !ignoring.has(e.id) && !isReaction(e.anchor),
    );

  if (hasReplies(id, new Set())) {
    return { placeholder: true, remove: reactionsTo(id) };
  }

  const remove = new Set([id, ...reactionsTo(id)]);
  let parentId = parentOf(entries.find((e) => e.id === id) ?? { id });
  while (parentId && !remove.has(parentId)) {
    const parent = entries.find((e) => e.id === parentId);
    if (!parent?.deleted || hasReplies(parent.id, remove)) break;
    remove.add(parent.id);
    reactionsTo(parent.id).forEach((r) => remove.add(r));
    parentId = parentOf(parent);
  }
  return { placeholder: false, remove: [...remove] };
}
