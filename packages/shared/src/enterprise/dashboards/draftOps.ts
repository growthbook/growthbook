import isEqual from "lodash/isEqual";
import omit from "lodash/omit";
import {
  DashboardDraftOp,
  DashboardVersionContent,
  DashboardVersionSetting,
} from "../validators/dashboard-version";
import { DASHBOARD_BLOCK_RESULT_KEYS } from "../../revisions/helpers";

export function applyDashboardDraftOp(
  content: DashboardVersionContent,
  op: DashboardDraftOp,
): DashboardVersionContent {
  if (op.op === "set-settings") return { ...content, ...op.settings };

  const blocks = [...content.blocks];
  const id = op.op === "remove-block" ? op.blockId : op.block.id;
  const index = blocks.findIndex((b) => b.id === id);

  if (op.op === "add-block") {
    if (index !== -1) throw new Error("Block already exists in the draft");
    blocks.splice(op.index ?? blocks.length, 0, op.block);
    return { ...content, blocks };
  }

  if (index === -1) throw new Error("Block not found in the draft");
  if (op.op === "update-block") blocks[index] = op.block;
  else blocks.splice(index, 1);
  return { ...content, blocks };
}

export interface DashboardContentChange {
  type:
    | "block-added"
    | "block-edited"
    | "block-moved"
    | "block-removed"
    | "settings";
  blockId?: string;
  setting?: DashboardVersionSetting;
  summary: string;
}

// Result ids change on every run, so they say nothing about what a block shows.
// A block with no title is named, never shown by its type.
const UNTITLED = "Untitled block";

// A block's name in change lists: its title, else a Markdown block's first line of text.
export function blockLabel(block: {
  title?: string;
  type: string;
  content?: unknown;
}) {
  if (block.title) return block.title;
  const line =
    block.type === "markdown" && typeof block.content === "string"
      ? block.content
          .split("\n")
          .map((l) =>
            l
              .replace(/^[\s#>*+-]+/, "")
              .replace(/[*_`]/g, "")
              .trim(),
          )
          .find(Boolean)
      : undefined;
  if (!line) return UNTITLED;
  return line.length > 40
    ? `${line.slice(0, 40).replace(/\s+\S*$/, "")}…`
    : line;
}

const NOT_CONTENT = ["layout", ...DASHBOARD_BLOCK_RESULT_KEYS];

// What a reader would notice between two versions, in display order.
export function diffDashboardContent(
  before: DashboardVersionContent,
  after: DashboardVersionContent,
): DashboardContentChange[] {
  const changes: DashboardContentChange[] = [];
  const settings = (
    setting: DashboardVersionSetting,
    changed: boolean,
    summary: string,
  ) => {
    if (changed) changes.push({ type: "settings", setting, summary });
  };
  settings(
    "title",
    before.title !== after.title,
    `Renamed the dashboard to "${after.title}"`,
  );
  settings(
    "globalControls",
    !isEqual(before.globalControls ?? {}, after.globalControls ?? {}),
    "Changed the dashboard date range and filters",
  );
  settings(
    "comparison",
    // Off and absent are the same thing to a viewer.
    !isEqual(
      before.comparison?.enabled ? before.comparison : null,
      after.comparison?.enabled ? after.comparison : null,
    ),
    "Changed the comparison period",
  );

  const removed = new Map(before.blocks.map((b) => [b.id, b]));
  for (const block of after.blocks) {
    const prev = removed.get(block.id);
    removed.delete(block.id);
    const name = `"${blockLabel(block)}"`;
    const change = (type: DashboardContentChange["type"], summary: string) =>
      changes.push({ type, blockId: block.id, summary });
    if (!prev) {
      change("block-added", `Added ${name}`);
    } else if (!isEqual(omit(prev, NOT_CONTENT), omit(block, NOT_CONTENT))) {
      change(
        "block-edited",
        prev.title !== block.title
          ? `Renamed "${blockLabel(prev)}" to ${name}`
          : `Changed ${name}`,
      );
    } else if (!isEqual(prev.layout, block.layout)) {
      change("block-moved", `Moved or resized ${name}`);
    }
  }
  for (const block of removed.values()) {
    changes.push({
      type: "block-removed",
      blockId: block.id,
      summary: `Removed "${blockLabel(block)}"`,
    });
  }

  const was = new Map((before.annotations ?? []).map((a) => [a.id, a]));
  const kept = new Map((after.annotations ?? []).map((a) => [a.id, a]));
  // A removed block takes its notes off screen with it; its own row says so.
  const notes = [...kept.values()].filter(
    (a) => !a.blockId || !removed.has(a.blockId),
  );
  const noteChanges = [
    { verb: "Added", list: notes.filter((a) => !was.has(a.id)) },
    {
      verb: "Changed",
      list: notes.filter((a) => was.has(a.id) && !isEqual(a, was.get(a.id))),
    },
    { verb: "Removed", list: [...was.values()].filter((a) => !kept.has(a.id)) },
  ].filter(({ list }) => list.length);
  const only =
    noteChanges.length === 1 && noteChanges[0].list.length === 1
      ? noteChanges[0]
      : null;
  settings(
    "annotations",
    noteChanges.length > 0,
    only
      ? `${only.verb} the annotation "${only.list[0].text}"`
      : `Changed annotations (${noteChanges
          .map(({ verb, list }) => `${list.length} ${verb.toLowerCase()}`)
          .join(", ")})`,
  );
  return changes;
}
