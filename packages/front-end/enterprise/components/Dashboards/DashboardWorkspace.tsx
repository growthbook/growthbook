import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import React, { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  BlockLayout,
  DashboardInterface,
  DashboardBlockInterfaceOrData,
  DashboardBlockInterface,
  DashboardBlockType,
  CREATE_BLOCK_TYPE,
  getBlockData,
  getInitialConfigByBlockType,
  isDashboardGlobalControlSupportedBlock,
  isDashboardExperimentBlock,
  autoEnrollDashboardBlocksInDateControl,
  autoEnrollDashboardBlocksInGlobalFilter,
  blockUsesDashboardDateControl,
  getDefaultExperimentBlockGlobalControlSettings,
  isEnablingDashboardDateControl,
  getEffectiveExplorationConfig,
  globalFilterIsSet,
  DASHBOARD_GLOBAL_FILTER_KEYS,
  resolveBlockComparison,
  resolveComparisonMode,
  resolveComparisonPreviousTimeFrame,
} from "shared/enterprise";
import { LayoutItem } from "react-grid-layout";
import { Container, Flex, IconButton } from "@radix-ui/themes";
import {
  PiCaretDoubleLeft,
  PiCaretDoubleRight,
  PiCheckCircle,
  PiX,
} from "react-icons/pi";
import clsx from "clsx";
import { cloneDeep, pick } from "lodash";
import { isDefined } from "shared/util";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";

import Button from "@/ui/Button";
import Link from "@/ui/Link";
import Tooltip from "@/components/Tooltip/Tooltip";
import { useDefinitions } from "@/services/DefinitionsContext";
import LoadingSpinner from "@/components/LoadingSpinner";
import { useExploreData } from "@/enterprise/components/ProductAnalytics/useExploreData";
import DashboardEditor, { DASHBOARD_TOPBAR_HEIGHT } from "./DashboardEditor";
import { applyGridLayout } from "./DashboardEditor/DashboardCanvas";
import { SubmitDashboard, UpdateDashboardArgs } from "./DashboardsTab";
import DashboardEditorSidebar from "./DashboardEditor/DashboardEditorSidebar";
import { isBlockTypeAllowed } from "./DashboardEditor/dashboardBlockTypes";
import {
  AddBlockOptions,
  insertBlockAtIndex,
} from "./DashboardEditor/dashboardLayout";
import DashboardModal from "./DashboardModal";
import styles from "./DashboardWorkspace.module.scss";

export const DASHBOARD_WORKSPACE_NAV_HEIGHT = "72px";
// The builder's bar: 12px above and below a 32px button.
export const DASHBOARD_BUILDER_NAV_HEIGHT = "56px";
export const DASHBOARD_WORKSPACE_NAV_BOTTOM_PADDING = "12px";

type StagedInsert = {
  block: DashboardBlockInterfaceOrData<DashboardBlockInterface>;
  index: number;
  placement?: AddBlockOptions["placement"];
  // The block it goes in before, once the blocks under it may have been reloaded.
  beforeId?: string;
};

interface Props {
  isTabActive: boolean;
  experiment: ExperimentInterfaceStringDates | null;
  dashboard: DashboardInterface;
  dashboardFirstSave?: boolean;
  mutate: () => void;
  submitDashboard: SubmitDashboard<UpdateDashboardArgs>;
  close: (savedDashboardId?: string) => void;
  // for quick editing a block from the display view
  initialEditBlockIndex?: number | null;
  onConsumeInitialEditBlockIndex?: () => void;
  // Opens with a block of this type being added.
  initialBlockType?: DashboardBlockType;
  // Where edits go, when not straight to the dashboard.
  savedNote?: string;
  updateTemporaryDashboard?: (update: {
    blocks?: DashboardBlockInterfaceOrData<DashboardBlockInterface>[];
    globalControls?: DashboardInterface["globalControls"];
    comparison?: DashboardInterface["comparison"];
  }) => void;
  publishedSavedQueryIds?: string[];
  // The AI Assistant, in a tab beside the blocks to add; it opens first when set to.
  assistant?: ReactNode;
  assistantFirst?: boolean;
}

// A block not saved yet has no id: duplicates carry the key with nothing in it.
const savedBlockId = (
  block: DashboardBlockInterfaceOrData<DashboardBlockInterface>,
) => ("id" in block && block.id) || null;

export default function DashboardWorkspace({
  isTabActive,
  experiment,
  dashboard,
  dashboardFirstSave,
  mutate,
  submitDashboard,
  close,
  initialEditBlockIndex,
  onConsumeInitialEditBlockIndex,
  initialBlockType,
  updateTemporaryDashboard,
  publishedSavedQueryIds,
  savedNote = "Edits are saved automatically",
  assistant,
  assistantFirst = false,
}: Props) {
  // The builder's panel runs the full height at the right edge, always open.
  const builderOn = useFeatureIsOn<AppFeatures>("new-dashboard-builder");
  const navHeight = builderOn
    ? DASHBOARD_BUILDER_NAV_HEIGHT
    : DASHBOARD_WORKSPACE_NAV_HEIGHT;
  // Determine if this is a general dashboard (no experiment linked)
  const isGeneralDashboard = !experiment || dashboard.experimentId === "";
  useEffect(() => {
    const bodyElements = window.document.getElementsByTagName("body");
    for (const element of bodyElements) {
      element.classList.add("no-scroll");
    }
    return () => {
      for (const element of bodyElements) {
        element.classList.remove("no-scroll");
      }
    };
  }, []);
  useEffect(() => {
    if (dashboard) {
      setBlocks(dashboard.blocks);
      setGlobalControls(dashboard.globalControls);
      setDashboardComparison(dashboard.comparison);
    } else {
      setBlocks([]);
      setGlobalControls(undefined);
      setDashboardComparison(undefined);
    }
  }, [dashboard]);
  const { metricGroups, datasources } = useDefinitions();

  const scrollAreaRef = useRef<HTMLDivElement | null>(null);

  const [saving, setSaving] = useState(false);
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const submit: SubmitDashboard<UpdateDashboardArgs> = useMemo(
    () => async (args) => {
      setSaving(true);
      setSaveError(undefined);
      try {
        // Only what the caller changed. Spreading `dashboard` re-sent a stale
        // snapshot of every field, so each save rolled back the previous one.
        const result = await submitDashboard(args);
        return result;
      } catch (e) {
        setSaveError(e.message);
        throw e;
      } finally {
        setSaving(false);
      }
    },
    [submitDashboard],
  );

  const [blocks, setBlocks] = useState<
    DashboardBlockInterfaceOrData<DashboardBlockInterface>[]
  >(dashboard.blocks);
  const [globalControls, setGlobalControls] = useState<
    DashboardInterface["globalControls"]
  >(dashboard.globalControls);
  const [dashboardComparison, setDashboardComparison] = useState<
    DashboardInterface["comparison"]
  >(dashboard.comparison);
  const { fetchData: fetchExplorationData } = useExploreData();
  const updateTemporaryDashboardResults = async (
    controls: DashboardInterface["globalControls"] = globalControls,
    blocksToRefresh: DashboardBlockInterfaceOrData<DashboardBlockInterface>[] = blocks,
  ) => {
    const nextBlocks = await Promise.all(
      blocksToRefresh.map(async (block) => {
        if (!blockUsesDashboardDateControl(block)) return block;

        const config = getEffectiveExplorationConfig(block, {
          globalControls: controls,
        });
        // Staged state: a toggle in this session hasn't round-tripped yet.
        const comparison = resolveBlockComparison(block, {
          comparison: dashboardComparison,
        });
        const result = await fetchExplorationData(config, {
          cache: "never",
          previousTimeFrame: comparison
            ? resolveComparisonPreviousTimeFrame(config.dateRange, comparison)
            : null,
          comparisonMode: comparison ? resolveComparisonMode(comparison) : null,
        });
        if (!result.data) {
          throw new Error(result.error ?? "Failed to update dashboard block");
        }

        return {
          ...block,
          explorerAnalysisId: result.data.id,
          comparisonExplorerAnalysisId:
            result.comparison?.exploration?.id ?? undefined,
        };
      }),
    );

    setBlocks(nextBlocks);
    updateTemporaryDashboard?.({ blocks: nextBlocks });
  };
  const setBlocksAndSubmit = useMemo(() => {
    return async (
      blocks: DashboardBlockInterfaceOrData<DashboardBlockInterface>[],
    ) => {
      setHasMadeChanges(true);

      // For new dashboards, update temporary state instead of making API call
      if (dashboardFirstSave) {
        setBlocks(blocks);
        updateTemporaryDashboard?.({
          blocks,
        });
      } else {
        setBlocks(blocks);
        // For existing dashboards, make API call via submit
        await submit({
          method: "PUT",
          dashboardId: dashboard.id,
          data: {
            blocks,
          },
        });
      }
    };
  }, [
    setBlocks,
    submit,
    dashboard.id,
    dashboardFirstSave,
    updateTemporaryDashboard,
  ]);

  const setGlobalControlsAndSubmit = useMemo(() => {
    return async (
      nextGlobalControls: DashboardInterface["globalControls"],
      controlBlocks?: DashboardBlockInterfaceOrData<DashboardBlockInterface>[],
    ) => {
      // Only on first enable. Re-enrolling on every date change would flip
      // blocks the user had opted out of back onto the dashboard filter.
      const nextControlBlocks =
        controlBlocks ??
        (isEnablingDashboardDateControl(globalControls, nextGlobalControls)
          ? autoEnrollDashboardBlocksInDateControl(blocks)
          : undefined);
      setHasMadeChanges(true);
      setGlobalControls(nextGlobalControls);
      if (nextControlBlocks) {
        setBlocks(nextControlBlocks);
      }

      if (dashboardFirstSave) {
        updateTemporaryDashboard?.({
          ...(nextControlBlocks ? { blocks: nextControlBlocks } : {}),
          globalControls: nextGlobalControls,
        });
      } else {
        await submit({
          method: "PUT",
          dashboardId: dashboard.id,
          data: {
            ...(nextControlBlocks ? { blocks: nextControlBlocks } : {}),
            globalControls: nextGlobalControls,
          },
        });
      }
    };
  }, [
    dashboard.id,
    dashboardFirstSave,
    blocks,
    globalControls,
    setBlocks,
    submit,
    updateTemporaryDashboard,
  ]);

  const setDashboardComparisonAndSubmit = useMemo(() => {
    return async (comparison: DashboardInterface["comparison"]) => {
      // `{ enabled: false }`, not `undefined`: undefined keys drop out of the
      // PUT body, which the model reads as "leave this field alone".
      const next = comparison ?? { enabled: false };
      setHasMadeChanges(true);
      setDashboardComparison(next);
      if (dashboardFirstSave) {
        updateTemporaryDashboard?.({ comparison: next });
      } else {
        await submit({
          method: "PUT",
          dashboardId: dashboard.id,
          data: { comparison: next },
        });
      }
    };
  }, [dashboard.id, dashboardFirstSave, submit, updateTemporaryDashboard]);

  const [editSidebarExpanded, setEditSidebarExpanded] = useState(true);
  const [editSidebarDirty, setEditSidebarDirty] = useState(false);
  const [hasMadeChanges, setHasMadeChanges] = useState(false);

  const clearEditingState = () => {
    setStagedInsert(undefined);
    setEditingBlockIndex(undefined);
    setStagedEditBlock(undefined);
    setStagedLayouts(null);
    setEditSidebarDirty(false);
    setFocusedBlockIndex(undefined);
  };

  const [focusedBlockIndex, setFocusedBlockIndex] = useState<
    number | undefined
  >(undefined);
  const [editingBlockIndex, setEditingBlockIndex] = useState<
    number | undefined
  >(undefined);

  // One-shot edit (and scroll) when entering edit mode from a specific block.
  useEffect(() => {
    if (!isDefined(initialEditBlockIndex)) return;
    // This sets editingBlockIndex + stagedEditBlock and relies on DashboardBlock's
    // existing scroll behavior (it scrolls when `editingBlock` is true).
    editBlock(initialEditBlockIndex);
    onConsumeInitialEditBlockIndex?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEditBlockIndex, onConsumeInitialEditBlockIndex]);
  const [stagedInsert, setStagedInsert] = useState<StagedInsert | undefined>();
  const [stagedEditBlock, setStagedEditBlock] = useState<
    DashboardBlockInterfaceOrData<DashboardBlockInterface> | undefined
  >(undefined);
  // Where the other blocks moved to make way for the one being edited; saved
  // and discarded with it.
  const [stagedLayouts, setStagedLayouts] = useState<
    (BlockLayout | undefined)[] | null
  >(null);
  // The assistant can add or remove blocks while one is open, so follow it by id.
  const editingId = stagedEditBlock ? savedBlockId(stagedEditBlock) : null;
  const editingAt = editingId
    ? blocks.findIndex((b) => savedBlockId(b) === editingId)
    : -1;
  if (builderOn && isDefined(editingBlockIndex) && editingId) {
    if (editingAt === -1) clearEditingState();
    else if (editingAt !== editingBlockIndex) setEditingBlockIndex(editingAt);
  }
  // ponytail: any change to the grid under an open block drops its staged place, a height its settings set (Big Number tiles) too; keep that height if blocks show clipped.
  const grid = blocks
    .map((b) => {
      const l = b.layout;
      return [savedBlockId(b), l?.x, l?.y, l?.w, l?.h].join(":");
    })
    .join();
  const [stagedOn, setStagedOn] = useState(grid);
  if (builderOn && stagedOn !== grid) {
    setStagedOn(grid);
    if (editingAt !== -1) {
      const layout = blocks[editingAt].layout;
      setStagedLayouts(null);
      setStagedEditBlock((block) => (block ? { ...block, layout } : block));
    }
  }
  if (stagedInsert?.beforeId) {
    const at = blocks.findIndex(
      (b) => "id" in b && b.id === stagedInsert.beforeId,
    );
    if (at !== -1 && at !== stagedInsert.index) {
      setStagedInsert({ ...stagedInsert, index: at });
    }
  } else if (stagedInsert && stagedInsert.index > blocks.length) {
    setStagedInsert({ ...stagedInsert, index: blocks.length });
  }

  useEffect(() => {
    const activeKeys = DASHBOARD_GLOBAL_FILTER_KEYS.filter((key) =>
      globalFilterIsSet(globalControls, key),
    );
    if (activeKeys.length === 0) return;
    const enroll = (
      block: DashboardBlockInterfaceOrData<DashboardBlockInterface>,
    ) =>
      activeKeys.reduce(
        (b, key) => autoEnrollDashboardBlocksInGlobalFilter([b], key)[0],
        block,
      );
    setStagedInsert((insert) =>
      insert ? { ...insert, block: enroll(insert.block) } : insert,
    );
    setStagedEditBlock((block) => (block ? enroll(block) : block));
  }, [globalControls]);

  // Whenever a block becomes staged (via add, duplicate, or edit), make sure
  // the editing drawer is open so the user can actually configure/save it.
  useEffect(() => {
    if (stagedInsert || isDefined(editingBlockIndex)) {
      setEditSidebarExpanded(true);
    }
  }, [stagedInsert, editingBlockIndex]);

  const [dashboardCopy] = useState<DashboardInterface | undefined>(
    cloneDeep(dashboard),
  );

  const addBlockType = (
    bType: DashboardBlockType,
    options: AddBlockOptions = {},
  ) => {
    const { index = blocks.length, placement, initialLayout } = options;
    // Validate that the block type is allowed for this dashboard type
    if (!isBlockTypeAllowed(bType, isGeneralDashboard)) {
      console.warn(
        `Block type ${bType} is not allowed for ${isGeneralDashboard ? "general" : "experiment"} dashboards`,
      );
      return;
    }

    // Create the block with appropriate parameters
    const defaultDatasourceId = datasources[0]?.id ?? "";
    const isExplorationBlock =
      bType === "metric-exploration" ||
      bType === "fact-table-exploration" ||
      bType === "data-source-exploration" ||
      bType === "sql-exploration" ||
      bType === "funnel-exploration";
    // TypeScript can't correlate block type with its config in a discriminated union
    const createBlock = CREATE_BLOCK_TYPE[bType] as (args: {
      experiment: ExperimentInterfaceStringDates;
      metricGroups: typeof metricGroups;
      initialValues?: Record<string, unknown>;
    }) => ReturnType<(typeof CREATE_BLOCK_TYPE)[typeof bType]>;
    const blockData = createBlock({
      experiment: experiment!,
      metricGroups,
      initialValues: isExplorationBlock
        ? {
            config: getInitialConfigByBlockType(bType, defaultDatasourceId),
          }
        : undefined,
    });

    // A new block inherits the dashboard by default: exploration blocks follow
    // the date control, and experiment blocks inherit every filter they support —
    // including ones the dashboard has no value for yet, so a filter set later
    // applies without the block having to be edited.
    let stagedBlock: DashboardBlockInterfaceOrData<DashboardBlockInterface> =
      blockData;
    if (isDashboardGlobalControlSupportedBlock(blockData)) {
      stagedBlock = {
        ...blockData,
        globalControlSettings: {
          ...blockData.globalControlSettings,
          dateRange: true,
        },
      };
    } else if (isDashboardExperimentBlock(blockData)) {
      stagedBlock = {
        ...blockData,
        globalControlSettings: {
          ...blockData.globalControlSettings,
          ...getDefaultExperimentBlockGlobalControlSettings(blockData),
        },
      };
    }
    setStagedInsert({
      block: initialLayout
        ? { ...stagedBlock, layout: initialLayout }
        : stagedBlock,
      index,
      placement,
    });
    setEditSidebarDirty(true);
  };

  // Arriving with a block type picked: start adding it, once.
  const addedInitialBlock = useRef(false);
  useEffect(() => {
    if (!initialBlockType || addedInitialBlock.current) return;
    addedInitialBlock.current = true;
    addBlockType(initialBlockType);
  });

  const blocksWithStagedEdit = blocks.map((block, i) =>
    i === editingBlockIndex
      ? (stagedEditBlock ?? block)
      : stagedLayouts?.[i]
        ? { ...block, layout: stagedLayouts[i] }
        : block,
  );
  const effectiveBlocks = stagedInsert
    ? insertBlockAtIndex(
        blocksWithStagedEdit,
        stagedInsert.block,
        stagedInsert.index,
        stagedInsert.placement,
      )
    : blocksWithStagedEdit;

  const focusBlock = (i: number) => {
    setFocusedBlockIndex(i);
  };

  const editBlock = (i: number) => {
    setEditSidebarExpanded(true);
    setFocusedBlockIndex(undefined);
    setEditingBlockIndex(i);
    setEditSidebarDirty(true);
    setStagedEditBlock(effectiveBlocks[i]);
    setStagedLayouts(null);
  };

  const deleteBlock = (i: number) => {
    setBlocksAndSubmit([...blocks.slice(0, i), ...blocks.slice(i + 1)]);
    clearEditingState();
  };

  const duplicateBlock = (i: number) => {
    setStagedInsert({
      block: getBlockData(effectiveBlocks[i]),
      index: i + 1,
      placement: "after",
    });
    setEditSidebarDirty(true);
  };

  return (
    <>
      {showSaveModal && (
        <DashboardModal
          mode="edit"
          initial={dashboard}
          close={() => setShowSaveModal(false)}
          submit={async (data) => {
            const result = await submit({
              method: "PUT",
              dashboardId: dashboard.id,
              data,
            });
            close(result.dashboardId);
          }}
          type={isGeneralDashboard ? "general" : "experiment"}
          dashboardFirstSave={dashboardFirstSave}
        />
      )}
      <Container
        position="fixed"
        top="0"
        left="0"
        right="0"
        bottom="0"
        maxWidth="100%"
        className={styles.workspace}
        style={{ zIndex: 9000 }}
      >
        <Flex
          justify="between"
          align="center"
          px={builderOn ? "5" : "7"}
          className={styles.nav}
          style={{
            height: navHeight,
            // The builder's panel meets the bar; its content keeps the gap instead.
            ...(builderOn
              ? { borderBottom: "1px solid var(--gray-a5)" }
              : { borderBottomWidth: DASHBOARD_WORKSPACE_NAV_BOTTOM_PADDING }),
          }}
        >
          <Flex align="center" gap="1">
            {dashboard.id === "new" ? null : saveError ? (
              <Tooltip body={saveError} delay={0}>
                <HelperText status="error" size="sm">
                  Error saving dashboard
                </HelperText>
              </Tooltip>
            ) : saving ? (
              <>
                <LoadingSpinner />
                <Text size="sm">Saving...</Text>
              </>
            ) : (
              <>
                <PiCheckCircle style={{ color: "var(--violet-11)" }} />
                <Text size="sm">{savedNote}</Text>
              </>
            )}
          </Flex>
          <Flex align="center" gap="4">
            {dashboardCopy && hasMadeChanges && !dashboardFirstSave && (
              <Tooltip
                body="Undo all changes made during this current edit session"
                tipPosition="top"
              >
                <Button
                  className={clsx({
                    "dashboard-disabled": editSidebarDirty,
                  })}
                  onClick={async () => {
                    await submit({
                      method: "PUT",
                      dashboardId: dashboard.id,
                      data: {
                        ...pick(dashboardCopy, [
                          "blocks",
                          "title",
                          "editLevel",
                          "enableAutoUpdates",
                          "globalControls",
                        ]),
                        comparison: dashboardCopy.comparison ?? {
                          enabled: false,
                        },
                      },
                    });
                    close();
                  }}
                  variant="ghost"
                  color="red"
                >
                  Undo Changes
                </Button>
              </Tooltip>
            )}
            <Flex align="center" gap="2">
              {dashboardFirstSave && (
                <Link
                  onClick={() => close()}
                  color="red"
                  type="button"
                  weight="bold"
                >
                  Exit without saving
                </Link>
              )}
              <Button
                className={clsx({
                  "dashboard-disabled": editSidebarDirty,
                })}
                onClick={() => {
                  dashboardFirstSave ? setShowSaveModal(true) : close();
                }}
                disabled={
                  dashboard.id === "new" && blocks.length === 0
                    ? true
                    : editSidebarDirty
                }
              >
                Done Editing
              </Button>
            </Flex>
          </Flex>
        </Flex>
        <Flex
          height={`calc(100vh - ${navHeight})`}
          maxHeight={`calc(100vh - ${navHeight})`}
          overflowY="scroll"
          pl="7"
          pr={builderOn ? "0" : "7"}
          gap="4"
          className={styles.canvas}
          ref={scrollAreaRef}
        >
          <div
            style={{
              flexGrow: 1,
              minWidth: 0,
              paddingTop: builderOn
                ? DASHBOARD_WORKSPACE_NAV_BOTTOM_PADDING
                : undefined,
            }}
          >
            <DashboardEditor
              isTabActive={isTabActive}
              id={dashboard.id}
              ownerId={dashboard.userId}
              initialEditLevel={dashboard.editLevel}
              updateSchedule={dashboard.updateSchedule || undefined}
              initialShareLevel={dashboard.shareLevel}
              dashboardOwnerId={dashboard.userId}
              projects={
                dashboard.projects
                  ? dashboard.projects
                  : experiment?.project
                    ? [experiment.project]
                    : []
              }
              title={dashboard.title}
              blocks={effectiveBlocks}
              globalControlBlocks={blocks}
              globalControls={globalControls}
              isEditing={true}
              isGeneralDashboard={isGeneralDashboard}
              enableAutoUpdates={dashboard.enableAutoUpdates}
              nextUpdate={
                experiment
                  ? experiment.nextSnapshotAttempt
                  : dashboard.nextUpdate
              }
              dashboardLastUpdated={dashboard.lastUpdated}
              setBlock={(i, block) => {
                if (i === editingBlockIndex) {
                  setStagedEditBlock(block);
                } else if (i === stagedInsert?.index) {
                  setStagedInsert((insert) =>
                    insert ? { ...insert, block } : insert,
                  );
                } else {
                  setBlocksAndSubmit([
                    ...blocks.slice(0, i),
                    block,
                    ...blocks.slice(i + 1),
                  ]);
                }
              }}
              editBlockProps={{
                editSidebarDirty: editSidebarDirty,
                focusedBlockIndex: focusedBlockIndex,
                stagedBlockIndex: stagedInsert?.index ?? editingBlockIndex,
                isAddingBlock: !!stagedInsert,
                scrollAreaRef: scrollAreaRef,
                updateLayout: (layouts: readonly LayoutItem[]) => {
                  if (stagedInsert) return;
                  const next = applyGridLayout(blocks, layouts);
                  if (!next) return;
                  if (isDefined(editingBlockIndex)) {
                    const editedLayout = next[editingBlockIndex]?.layout;
                    if (editedLayout) {
                      setStagedEditBlock((block) =>
                        block ? { ...block, layout: editedLayout } : block,
                      );
                    }
                    setStagedLayouts(next.map((b) => b.layout));
                    return;
                  }
                  setBlocksAndSubmit(next);
                },
                addBlockType: addBlockType,
                editBlock: editBlock,
                duplicateBlock,
                deleteBlock: deleteBlock,
              }}
              mutate={mutate}
              onGlobalControlsChange={setGlobalControlsAndSubmit}
              dashboardComparison={dashboardComparison}
              onDashboardComparisonChange={setDashboardComparisonAndSubmit}
              updateTemporaryDashboardResults={
                dashboardFirstSave ? updateTemporaryDashboardResults : undefined
              }
            />
          </div>
          <Flex
            direction="column"
            align="end"
            style={{
              position: "sticky",
              top: 0,
            }}
          >
            <Flex
              align="end"
              display={builderOn ? "none" : undefined}
              style={{
                minHeight: DASHBOARD_TOPBAR_HEIGHT,
                maxHeight: DASHBOARD_TOPBAR_HEIGHT,
              }}
            >
              {stagedInsert || isDefined(editingBlockIndex) ? (
                <IconButton
                  mb="1"
                  onClick={clearEditingState}
                  variant="outline"
                >
                  <PiX />
                </IconButton>
              ) : (
                <IconButton
                  mb="1"
                  onClick={() => setEditSidebarExpanded(!editSidebarExpanded)}
                  variant="outline"
                >
                  {editSidebarExpanded ? (
                    <PiCaretDoubleRight />
                  ) : (
                    <PiCaretDoubleLeft />
                  )}
                </IconButton>
              )}
            </Flex>

            <DashboardEditorSidebar
              dashboardId={dashboard.id}
              publishedSavedQueryIds={publishedSavedQueryIds}
              experiment={experiment}
              projects={dashboard.projects || []}
              isGeneralDashboard={isGeneralDashboard}
              dashboardGlobalControls={globalControls}
              open={editSidebarExpanded}
              flush={builderOn}
              cancel={clearEditingState}
              submit={(blockOverride) => {
                const blockToSubmit =
                  blockOverride ?? stagedInsert?.block ?? stagedEditBlock;
                // The page reloads the draft after a save it refuses; the block goes back in the panel to save again.
                const reopen = () => {
                  if (!builderOn || !blockToSubmit) return;
                  setBlocks(blocks);
                  // By id from here on: the reload can bring blocks a colleague added, moved or removed.
                  if (stagedInsert) {
                    const next = blocks[stagedInsert.index];
                    setStagedInsert({
                      ...stagedInsert,
                      block: blockToSubmit,
                      beforeId: next && "id" in next ? next.id : undefined,
                    });
                  } else {
                    setEditingBlockIndex(editingBlockIndex);
                    setStagedEditBlock(blockToSubmit);
                  }
                };
                if (stagedInsert && isDefined(blockToSubmit)) {
                  setBlocksAndSubmit(
                    insertBlockAtIndex(
                      blocks,
                      blockToSubmit,
                      stagedInsert.index,
                      stagedInsert.placement,
                    ),
                  ).catch(reopen);
                } else if (
                  isDefined(editingBlockIndex) &&
                  isDefined(blockToSubmit)
                ) {
                  setBlocksAndSubmit(
                    blocksWithStagedEdit.map((block, i) =>
                      i === editingBlockIndex ? blockToSubmit : block,
                    ),
                  ).catch(reopen);
                }
                clearEditingState();
              }}
              blocks={blocks}
              stagedBlock={stagedInsert?.block ?? stagedEditBlock}
              setBlocks={setBlocksAndSubmit}
              setStagedBlock={(block) => {
                if (stagedInsert) {
                  setStagedInsert(
                    block ? { ...stagedInsert, block } : undefined,
                  );
                } else {
                  setStagedEditBlock(block);
                }
                setEditSidebarDirty(true);
              }}
              addBlockType={addBlockType}
              focusBlock={focusBlock}
              editBlock={editBlock}
              duplicateBlock={duplicateBlock}
              deleteBlock={deleteBlock}
              assistant={assistant}
              initialTab={assistantFirst ? "ai" : "blocks"}
            />
          </Flex>
        </Flex>
      </Container>
    </>
  );
}
