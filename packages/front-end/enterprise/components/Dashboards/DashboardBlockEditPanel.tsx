import { Flex } from "@radix-ui/themes";
import clsx from "clsx";
import { useCallback, useState } from "react";
import isEmpty from "lodash/isEmpty";
import isEqual from "lodash/isEqual";
import omit from "lodash/omit";
import {
  DASHBOARD_BLOCK_RESULT_KEYS,
  DashboardBlockInterface,
  DashboardBlockInterfaceOrData,
  DashboardInterface,
} from "shared/enterprise";
import Callout from "@/ui/Callout";
import railStyles from "@/enterprise/components/AIChat/AssistantRail.module.scss";
import EditSingleBlock from "./DashboardEditor/DashboardEditorSidebar/EditSingleBlock";
import styles from "./DashboardBuilder.module.scss";

type Block = DashboardBlockInterfaceOrData<DashboardBlockInterface>;

const blockId = (block: Block) => ("id" in block ? block.id : undefined);

const enrollmentOf = (block: Block): Record<string, unknown> | undefined =>
  "globalControlSettings" in block ? block.globalControlSettings : undefined;

// The draft's filter enrollment, with only the filters the panel set itself taken from its copy.
// Turning a dashboard filter on enrolls every block, the open one included.
function mergedEnrollment(current: Block, staged: Block, opened: Block) {
  const [theirs, mine, base] = [current, staged, opened].map(enrollmentOf);
  if (!theirs && !mine && !base) return {};
  const merged = { ...theirs };
  for (const key of Object.keys({ ...mine, ...base })) {
    if (isEqual(mine?.[key], base?.[key])) continue;
    if (mine?.[key] === undefined) delete merged[key];
    else merged[key] = mine[key];
  }
  return { globalControlSettings: isEmpty(merged) ? undefined : merged };
}

export function withStagedBlock(
  blocks: Block[],
  staged: Block | null,
  // The block as the panel opened it: a height the settings changed since (Big Number tiles) is kept.
  opened: Block | null = null,
): Block[] {
  const id = staged ? blockId(staged) : undefined;
  if (!staged || !id) return blocks;
  const h =
    opened && staged.layout && staged.layout.h !== opened.layout?.h
      ? staged.layout.h
      : null;
  return blocks.map((b) =>
    blockId(b) === id
      ? ({
          ...staged,
          ...(opened ? mergedEnrollment(b, staged, opened) : {}),
          layout: h !== null && b.layout ? { ...b.layout, h } : b.layout,
        } as Block)
      : b,
  );
}

// A block's place, results and filter enrollment change without anyone editing its settings.
const settingsOf = (block: Block) =>
  omit(block, [
    "layout",
    "globalControlSettings",
    ...DASHBOARD_BLOCK_RESULT_KEYS,
  ]);

// For a save: a block someone removed meanwhile would otherwise save nothing and still close.
export function withSavedBlock(
  blocks: Block[],
  staged: Block,
  opened: Block | null = null,
): Block[] {
  const id = blockId(staged);
  const current = blocks.find((b) => blockId(b) === id);
  if (id && !current) {
    throw new Error(
      "This block was removed from the draft, so its settings were not saved.",
    );
  }
  // The panel's copy would put back the block as it was opened, over a change made since.
  if (
    id &&
    current &&
    opened &&
    !isEqual(settingsOf(current), settingsOf(opened))
  ) {
    throw new Error(
      "This block changed after you opened its settings. Cancel and open it again to edit the latest version.",
    );
  }
  return withStagedBlock(blocks, staged, opened);
}

export function useStagedBlock() {
  const [staged, setStaged] = useState<Block | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [opened, setOpened] = useState<Block | null>(null);
  const show = useCallback((block: Block | null) => {
    setOpened(block);
    setRefused(null);
    setStaged(block);
  }, []);
  const open = useCallback(
    (block: Block) => {
      if (!staged || staged === opened) return show(block);
      // Another block's gear would replace the panel's copy; its own gear only brings the panel back.
      setRefused(
        blockId(block) === blockId(staged)
          ? null
          : "Save or cancel your changes to this block first.",
      );
    },
    [staged, opened, show],
  );
  const close = useCallback(() => show(null), [show]);
  return { staged, setStaged, opened, refused, open, close };
}

export default function DashboardBlockEditPanel({
  dashboardId,
  projects,
  globalControls,
  publishedSavedQueryIds,
  block,
  setBlock,
  save,
  close,
  refused,
  docked,
  beside,
}: {
  dashboardId: string;
  projects: string[];
  globalControls?: DashboardInterface["globalControls"];
  publishedSavedQueryIds?: string[];
  block: Block;
  setBlock: (block: Block) => void;
  save: (block: Block) => Promise<void>;
  close: () => void;
  refused: string | null;
  docked: boolean;
  // Width of the panels docked to its right.
  beside: number;
}) {
  // Shown here: the page's own error can be scrolled out of sight.
  const [error, setError] = useState<string | null>(null);
  return (
    <Flex
      direction="column"
      role="complementary"
      aria-label="Edit block"
      className={clsx(styles.historyPanel, docked && railStyles.docked)}
      style={docked && beside ? { right: beside } : undefined}
    >
      {(error ?? refused) ? (
        <Callout status="error" m="3">
          {error ?? refused}
        </Callout>
      ) : null}
      <EditSingleBlock
        dashboardId={dashboardId}
        publishedSavedQueryIds={publishedSavedQueryIds}
        experiment={null}
        projects={projects}
        dashboardGlobalControls={globalControls}
        cancel={close}
        onClose={close}
        scrollBody
        submit={(override) => {
          setError(null);
          save(override ?? block).catch((e) => setError(e.message));
        }}
        block={block}
        setBlock={setBlock}
      />
    </Flex>
  );
}
