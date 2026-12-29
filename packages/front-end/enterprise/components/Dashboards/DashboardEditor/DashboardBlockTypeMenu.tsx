import { Fragment, ReactNode, useState } from "react";
import { DashboardBlockType } from "shared/enterprise";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/ui/DropdownMenu";
import Text from "@/ui/Text";
import {
  BLOCK_SUBGROUPS,
  BLOCK_TYPE_INFO,
  getAvailableBlockTypes,
} from "./dashboardBlockTypes";

export function DashboardBlockTypeMenuItems({
  isGeneralDashboard,
  onSelect,
  filterBlockType,
}: {
  isGeneralDashboard: boolean;
  onSelect: (blockType: DashboardBlockType) => void;
  filterBlockType?: (blockType: DashboardBlockType) => boolean;
}) {
  const availableBlockTypes = new Set(
    getAvailableBlockTypes(isGeneralDashboard).filter(
      (blockType) => !filterBlockType || filterBlockType(blockType),
    ),
  );

  const builderOn = useFeatureIsOn<AppFeatures>("new-dashboard-builder");
  const lastGroup = BLOCK_SUBGROUPS[BLOCK_SUBGROUPS.length - 1][0];
  // Only the groups with a block left, so the builder's separators fall between them.
  const groups = BLOCK_SUBGROUPS.map(
    ([subgroup, blockTypes]) =>
      [
        subgroup,
        blockTypes.filter((blockType) => availableBlockTypes.has(blockType)),
      ] as const,
  ).filter(([, blockTypes]) => blockTypes.length > 0);

  return (
    <>
      {groups.map(([subgroup, filteredBlockTypes], index) => (
        <Fragment key={subgroup}>
          {builderOn && index > 0 && <DropdownMenuSeparator />}
          <DropdownMenuLabel>
            <Text color="text-high" weight="semibold">
              {subgroup}
            </Text>
          </DropdownMenuLabel>
          {filteredBlockTypes.map((blockType) => (
            <DropdownMenuItem
              key={blockType}
              onClick={() => onSelect(blockType)}
            >
              {BLOCK_TYPE_INFO[blockType].name}
            </DropdownMenuItem>
          ))}
          {!builderOn && subgroup !== lastGroup && <DropdownMenuSeparator />}
        </Fragment>
      ))}
    </>
  );
}

export function AddBlockDropdown({
  trigger,
  addBlockType,
  onDropdownOpen,
  onDropdownClose,
  isGeneralDashboard = false,
  filterBlockType,
}: {
  trigger: ReactNode;
  addBlockType: (blockType: DashboardBlockType) => void;
  onDropdownOpen?: () => void;
  onDropdownClose?: () => void;
  isGeneralDashboard?: boolean;
  filterBlockType?: (blockType: DashboardBlockType) => boolean;
}) {
  const [open, setOpen] = useState(false);
  const updateOpen = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      onDropdownOpen?.();
    } else {
      onDropdownClose?.();
    }
  };

  return (
    <DropdownMenu
      variant="solid"
      open={open}
      onOpenChange={updateOpen}
      trigger={trigger}
    >
      <DashboardBlockTypeMenuItems
        isGeneralDashboard={isGeneralDashboard}
        filterBlockType={filterBlockType}
        onSelect={(blockType) => {
          updateOpen(false);
          addBlockType(blockType);
        }}
      />
    </DropdownMenu>
  );
}
