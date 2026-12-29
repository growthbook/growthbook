import { Box, Flex, IconButton } from "@radix-ui/themes";
import {
  DashboardBlockInterfaceOrData,
  DashboardBlockInterface,
  DashboardBlockType,
  DashboardInterface,
  dashboardBlockHasIds,
} from "shared/enterprise";
import React, { ReactNode, useMemo, useRef, useState } from "react";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { isDefined } from "shared/util";
import { PiDotsThreeVertical, PiPlusCircle, PiSparkle } from "react-icons/pi";
import Tooltip from "@/components/Tooltip/Tooltip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/Tabs";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenu,
} from "@/ui/DropdownMenu";
import Avatar from "@/ui/Avatar";
import {
  DASHBOARD_WORKSPACE_NAV_BOTTOM_PADDING,
  DASHBOARD_BUILDER_NAV_HEIGHT,
  DASHBOARD_WORKSPACE_NAV_HEIGHT,
} from "@/enterprise/components/Dashboards/DashboardWorkspace";
import Button from "@/ui/Button";
import {
  BLOCK_SUBGROUPS,
  BLOCK_TYPE_INFO,
  GENERAL_DASHBOARD_BLOCK_TYPES,
  getAvailableBlockTypes,
} from "@/enterprise/components/Dashboards/DashboardEditor/dashboardBlockTypes";
import Text from "@/ui/Text";
import EditSingleBlock from "./EditSingleBlock";

function moveBlocks<T>(
  blocks: Array<T>,
  draggingBlockIndex: number,
  dropLocation: number,
) {
  const otherBlocks = blocks.toSpliced(draggingBlockIndex, 1);
  return [
    ...otherBlocks.slice(0, dropLocation),
    blocks[draggingBlockIndex],
    ...otherBlocks.slice(dropLocation),
  ];
}

function BlockTypePopoverContent({
  blockType,
}: {
  blockType: DashboardBlockType;
}) {
  const blockInfo = BLOCK_TYPE_INFO[blockType];

  return (
    <Flex direction="column" gap="3" style={{ width: 300 }}>
      <Flex align="center" gap="2">
        <Avatar radius="small" color="indigo" variant="soft" size="sm">
          {blockInfo.icon}
        </Avatar>
        <Text size="lg" weight="semibold" color="text-high">
          {blockInfo.name}
        </Text>
      </Flex>
      {blockInfo.description && (
        <Text as="div" size="md" color="text-mid">
          {blockInfo.description}
        </Text>
      )}
    </Flex>
  );
}

interface Props {
  dashboardId: string;
  publishedSavedQueryIds?: string[];
  projects: string[];
  experiment: ExperimentInterfaceStringDates | null;
  isGeneralDashboard?: boolean;
  dashboardGlobalControls?: DashboardInterface["globalControls"];
  open: boolean;
  // Full height at the page's right edge, with no card around it.
  flush?: boolean;
  cancel: () => void;
  submit: (
    blockOverride?: DashboardBlockInterfaceOrData<DashboardBlockInterface>,
  ) => void;
  blocks: DashboardBlockInterfaceOrData<DashboardBlockInterface>[];
  stagedBlock:
    | DashboardBlockInterfaceOrData<DashboardBlockInterface>
    | undefined;
  setBlocks: React.Dispatch<
    DashboardBlockInterfaceOrData<DashboardBlockInterface>[]
  >;
  setStagedBlock: React.Dispatch<
    DashboardBlockInterfaceOrData<DashboardBlockInterface> | undefined
  >;
  addBlockType: (bType: DashboardBlockType) => void;
  focusBlock: (index: number) => void;
  editBlock: (index: number) => void;
  duplicateBlock: (index: number) => void;
  deleteBlock: (index: number) => void;
  // The AI Assistant, in a tab beside the blocks to add.
  assistant?: ReactNode;
  initialTab?: "blocks" | "ai";
}

export default function DashboardEditorSidebar({
  projects,
  dashboardId,
  publishedSavedQueryIds,
  experiment,
  isGeneralDashboard = false,
  dashboardGlobalControls,
  open,
  flush = false,
  cancel,
  submit,
  blocks,
  stagedBlock,
  setBlocks,
  setStagedBlock,
  addBlockType,
  focusBlock,
  editBlock,
  duplicateBlock,
  deleteBlock,
  assistant,
  initialTab = "blocks",
}: Props) {
  const [tab, setTab] = useState(initialTab);
  // The Ask AI tab stays mounted, so its input is focused on each switch to it.
  const aiTabRef = useRef<HTMLDivElement>(null);
  // The conversation needs the panel's full height; the blocks list sizes to itself.
  const chatShown = !!assistant && tab === "ai" && !isDefined(stagedBlock);
  const [draggingBlockIndex, setDraggingBlockIndex] = useState<
    number | undefined
  >(undefined);
  const [previewBlockPlacement, setPreviewBlockPlacement] = useState<
    number | undefined
  >(undefined);

  const resetDragState = () => {
    setDraggingBlockIndex(undefined);
    setPreviewBlockPlacement(undefined);
  };

  const onDrop = (dropLocation: number) => {
    if (!isDefined(draggingBlockIndex) || draggingBlockIndex === dropLocation)
      return;
    setBlocks(moveBlocks(blocks, draggingBlockIndex, dropLocation));
    resetDragState();
  };

  const displayBlocks = useMemo(() => {
    if (!isDefined(draggingBlockIndex) || !isDefined(previewBlockPlacement))
      return blocks;
    return moveBlocks(blocks, draggingBlockIndex, previewBlockPlacement);
  }, [blocks, draggingBlockIndex, previewBlockPlacement]);

  const blockNavigatorEnabled = false;
  const availableBlockTypes = useMemo(
    () => new Set(getAvailableBlockTypes(isGeneralDashboard)),
    [isGeneralDashboard],
  );

  const addBlocksContent = (
    <Flex direction="column" align="start" px="4" pb="4" pt="2" gap="5">
      {BLOCK_SUBGROUPS.map(([subgroup, blockTypes], i) => {
        const allowedBlockTypes = blockTypes.filter((blockType) =>
          availableBlockTypes.has(blockType),
        );

        // Don't render the subgroup if no block types are allowed
        if (allowedBlockTypes.length === 0) {
          return null;
        }

        return (
          <Flex
            direction="column"
            gap="2"
            align="start"
            key={`${subgroup}-${i}`}
            width="100%"
          >
            <Text
              weight="medium"
              size="sm"
              color="text-high"
              textTransform="uppercase"
            >
              {subgroup}
            </Text>

            {allowedBlockTypes.map((bType) => {
              return (
                <Tooltip
                  key={bType}
                  body={<BlockTypePopoverContent blockType={bType} />}
                  tipPosition="left"
                  tipMinWidth="300px"
                  usePortal
                  flipTheme={false}
                  style={{ display: "block", width: "100%" }}
                >
                  <a
                    href="#"
                    onClick={(e) => {
                      e.preventDefault();
                      addBlockType(bType);
                    }}
                    style={{
                      display: "block",
                      padding: "5px",
                      margin: "0 -5px",
                      width: "100%",
                      borderRadius: "6px",
                    }}
                    className="hover-show no-underline hover-border-violet"
                  >
                    <Flex align="center">
                      <Avatar
                        radius="small"
                        color="indigo"
                        variant="soft"
                        mr="2"
                        size="sm"
                      >
                        {BLOCK_TYPE_INFO[bType].icon}
                      </Avatar>
                      <Text size="md" weight="regular" color="text-high">
                        {BLOCK_TYPE_INFO[bType].name}
                      </Text>
                      <div style={{ flex: 1 }} />
                      <span
                        style={{ color: "var(--violet-11)" }}
                        className="ml-auto show-target instant"
                      >
                        <PiPlusCircle /> Add
                      </span>
                    </Flex>
                  </a>
                </Tooltip>
              );
            })}
          </Flex>
        );
      })}
    </Flex>
  );

  return (
    <div
      id="edit-drawer"
      className={flush ? undefined : "mt-3"}
      style={{
        width: flush ? 440 : open ? 480 : 40, // 440 + 40 gutter
        height: flush
          ? `calc(100vh - ${DASHBOARD_BUILDER_NAV_HEIGHT})`
          : `calc(100vh - (${DASHBOARD_WORKSPACE_NAV_HEIGHT} + ${DASHBOARD_WORKSPACE_NAV_BOTTOM_PADDING}))`,
        marginRight: flush ? 0 : -40,
        transition: "width 0.5s cubic-bezier(0.685, 0.0473, 0.346, 1)",
        position: "relative",
        zIndex: 9001,
        overflow: "hidden",
      }}
    >
      <div
        className={flush ? undefined : "appbox"}
        style={{
          width: "440px",
          ...(flush
            ? {
                height: "100%",
                borderLeft: "1px solid var(--gray-a5)",
                background: "var(--color-panel-solid)",
              }
            : {
                [chatShown ? "height" : "maxHeight"]:
                  `calc(100% - ${DASHBOARD_WORKSPACE_NAV_BOTTOM_PADDING})`,
              }),
          ...(chatShown ? { display: "flex", flexDirection: "column" } : {}),
          position: "absolute",
          left: 0,
          top: 0,
          opacity: open ? 1 : 0,
          transition: "opacity 0.4s",
          overflowX: "hidden",
          overflowY: "auto",
        }}
      >
        {isDefined(stagedBlock) ? (
          // Only render EditSingleBlock if we have an experiment or if it's a general dashboard block
          experiment ||
          GENERAL_DASHBOARD_BLOCK_TYPES.includes(stagedBlock.type) ? (
            <EditSingleBlock
              dashboardId={dashboardId}
              publishedSavedQueryIds={publishedSavedQueryIds}
              experiment={experiment}
              projects={projects}
              dashboardGlobalControls={dashboardGlobalControls}
              cancel={cancel}
              submit={submit}
              block={stagedBlock}
              setBlock={setStagedBlock}
            />
          ) : (
            <div style={{ width: "440px", padding: "20px" }}>
              <Text>This block type requires an experiment to edit.</Text>
              <Button onClick={cancel} style={{ marginTop: "10px" }}>
                Cancel
              </Button>
            </div>
          )
        ) : assistant ? (
          <Tabs
            value={tab}
            onValueChange={(v) => {
              setTab(v === "ai" ? "ai" : "blocks");
              if (v !== "ai") return;
              requestAnimationFrame(() =>
                aiTabRef.current
                  ?.querySelector<HTMLElement>("[contenteditable='true']")
                  ?.focus(),
              );
            }}
            style={{
              width: "440px",
              flex: 1,
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
            }}
          >
            <TabsList>
              <TabsTrigger value="blocks">Blocks</TabsTrigger>
              <TabsTrigger value="ai">
                <Flex align="center" gap="1">
                  <PiSparkle />
                  Ask AI
                </Flex>
              </TabsTrigger>
            </TabsList>
            <TabsContent value="blocks">{addBlocksContent}</TabsContent>
            {/* Kept mounted, so a reply carries on while the blocks are shown. */}
            <TabsContent
              value="ai"
              forceMount
              hidden={tab !== "ai"}
              style={{
                flex: 1,
                minHeight: 0,
                display: tab === "ai" ? "flex" : "none",
              }}
            >
              <div ref={aiTabRef} style={{ display: "contents" }}>
                {assistant}
              </div>
            </TabsContent>
          </Tabs>
        ) : !blockNavigatorEnabled ? (
          <div style={{ width: "440px" }}>
            <Box px="4" pt="4">
              <Text size="lg" weight="semibold">
                Add a block
              </Text>
            </Box>
            {addBlocksContent}
          </div>
        ) : (
          <Tabs defaultValue="add-block" style={{ width: "440px" }}>
            <TabsList>
              <TabsTrigger value="add-block">Add block</TabsTrigger>
              <TabsTrigger value="block-navigator">Block navigator</TabsTrigger>
            </TabsList>
            <TabsContent value="add-block">{addBlocksContent}</TabsContent>
            <TabsContent value="block-navigator">
              <Flex direction="column" align="start" p="2">
                <Text color="text-mid" my="3">
                  Drag to reorder blocks. Click to bring block into focus.
                </Text>
                {displayBlocks.map((block, i) => (
                  <Flex
                    width="100%"
                    justify="between"
                    key={dashboardBlockHasIds(block) ? block.id : i}
                    my="2"
                    onClick={() => focusBlock(i)}
                    className="hover-border-violet"
                    align="center"
                    p="1"
                    style={{ cursor: "pointer" }}
                    draggable={true}
                    onDragStart={() => setDraggingBlockIndex(i)}
                    onDragEnd={() => resetDragState()}
                    onDrop={() => onDrop(i)}
                    onDragOver={(e) => e.preventDefault()}
                    onDragEnter={(e) => {
                      if (!isDefined(draggingBlockIndex)) return;
                      if (draggingBlockIndex === i) {
                        setPreviewBlockPlacement(undefined);
                        return;
                      }
                      setPreviewBlockPlacement(i);
                      e.preventDefault();
                    }}
                  >
                    {/* TODO: icon */}
                    <Text>{BLOCK_TYPE_INFO[block.type].name}</Text>

                    <DropdownMenu
                      trigger={
                        <IconButton variant="ghost" size="1">
                          <PiDotsThreeVertical />
                        </IconButton>
                      }
                    >
                      <DropdownMenuItem
                        onClick={() => {
                          editBlock(i);
                        }}
                      >
                        Edit
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => {
                          duplicateBlock(i);
                        }}
                      >
                        Duplicate
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        color="red"
                        onClick={() => {
                          deleteBlock(i);
                        }}
                      >
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenu>
                  </Flex>
                ))}
              </Flex>
            </TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  );
}
