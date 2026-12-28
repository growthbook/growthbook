import { Flex } from "@radix-ui/themes";
import {
  DashboardInterface,
  diffDashboardContent,
  withoutDashboardResults,
} from "shared/enterprise";
import Text from "@/ui/Text";
import { RevisionDiffConfig } from "@/components/Revision/useRevisionDiff";
import { draftLandedState } from "@/components/Revision/revisionUtils";
import { ChangeIcon } from "./DashboardDraftChanges";

const EMPTY = { title: "", blocks: [] };

// One row per change, in the words the dashboard's own change list uses.
function render(
  pre: Partial<DashboardInterface> | null,
  post: Partial<DashboardInterface>,
) {
  const changes = diffDashboardContent(
    { ...EMPTY, ...pre },
    { ...EMPTY, ...post },
  );
  if (!changes.length) return null;
  return (
    <Flex direction="column" gap="2">
      {changes.map((c) => (
        <Flex key={c.type + (c.blockId ?? c.setting)} align="center" gap="2">
          <ChangeIcon type={c.type} />
          <Text>{c.summary}</Text>
        </Flex>
      ))}
    </Flex>
  );
}

// Neither a block's result ids nor the order of its keys is an edit, and the JSON diff would show both.
const forDiff = (dashboard: DashboardInterface) => ({
  ...dashboard,
  blocks: withoutDashboardResults(dashboard).blocks?.map(
    (block) =>
      Object.fromEntries(
        Object.entries(block).sort(([a], [b]) => a.localeCompare(b)),
      ) as typeof block,
  ),
});

export const REVISION_DASHBOARD_DIFF_CONFIG: RevisionDiffConfig<DashboardInterface> =
  {
    normalizeSnapshot: forDiff,
    sections: [
      {
        label: "Settings",
        keys: ["title", "globalControls", "comparison", "grid"],
        render,
      },
      { label: "Blocks", keys: ["blocks"], render },
      { label: "Annotations", keys: ["annotations"], render },
    ],
    behindLiveView: withoutDashboardResults,
    proposedStateFor: draftLandedState,
  };
