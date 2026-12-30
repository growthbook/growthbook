import React, { useContext, useEffect, useRef, useState } from "react";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  DashboardBlockInterface,
  DashboardBlockInterfaceOrData,
  DashboardBlockType,
  blockHasFieldOfType,
  blockUsesDashboardDateControl,
  DashboardInterface,
  isDashboardGlobalControlSupportedBlock,
  isDashboardExperimentBlock,
  experimentBlockOptedOutOfGlobalFilters,
  getBlockSizeBoundsForBlock,
  DASHBOARD_GRID_ROW_HEIGHT_DEFAULT,
  BLOCK_CHROME_PX,
  blockLabel,
} from "shared/enterprise";
import { Box, Flex, IconButton, Text } from "@radix-ui/themes";
import {
  PiCheck,
  PiDotsSixVertical,
  PiGear,
  PiPencilSimple,
  PiPencilSimpleFill,
  PiX,
} from "react-icons/pi";
import clsx from "clsx";
import { isNumber, isString, isDefined } from "shared/util";
import {
  ExperimentSnapshotAnalysis,
  ExperimentSnapshotInterface,
} from "shared/types/experiment-snapshot";
import { SavedQuery } from "shared/validators";
import {
  expandMetricGroups,
  ExperimentMetricDefinition,
} from "shared/experiments";
import { ErrorBoundary } from "@sentry/nextjs";
import { MetricAnalysisInterface } from "shared/types/metric-analysis";
import { FactMetricInterface } from "shared/types/fact-table";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import styles from "@/enterprise/components/Dashboards/DashboardBuilder.module.scss";
import {
  BlockActionButton,
  DashboardBlockAskAI,
} from "@/enterprise/components/Dashboards/DashboardBlockAskAI";
import { DashboardBlockAnnotations } from "@/enterprise/components/Dashboards/DashboardAnnotations";
import { SSRPolyfills } from "@/hooks/useSSRPolyfills";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownSubMenu,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import { useExperiments } from "@/hooks/useExperiments";
import {
  DashboardSnapshotContext,
  useDashboardMetricAnalysis,
  useDashboardSnapshot,
} from "@/enterprise/components/Dashboards/DashboardSnapshotProvider";
import { useDefinitions } from "@/services/DefinitionsContext";
import useApi from "@/hooks/useApi";
import Field from "@/components/Forms/Field";
import { TextField } from "@/ui/TextField";
import Badge from "@/ui/Badge";
import Tooltip from "@/ui/Tooltip";
import ScrollArea from "@/ui/ScrollArea";
import { isSubmittableConfig } from "@/enterprise/components/ProductAnalytics/util";
import { DashboardBlockTypeMenuItems } from "@/enterprise/components/Dashboards/DashboardEditor/DashboardBlockTypeMenu";
import { BLOCK_TYPE_INFO } from "@/enterprise/components/Dashboards/DashboardEditor/dashboardBlockTypes";
import { gridRowsToPixels } from "@/enterprise/components/Dashboards/DashboardEditor/dashboardLayout";
import MarkdownBlock from "./MarkdownBlock";
import ExperimentMetadataBlock from "./ExperimentMetadataBlock";
import ExperimentMetricBlock from "./ExperimentMetricBlock";
import MetricExperimentsBlock from "./MetricExperimentsBlock";
import ExperimentsScaledImpactBlock from "./ExperimentsScaledImpactBlock";
import ExperimentsWinRateBlock from "./ExperimentsWinRateBlock";
import ExperimentsStatusBlock from "./ExperimentsStatusBlock";
import ExperimentDimensionBlock from "./ExperimentDimensionBlock";
import ExperimentTimeSeriesBlock from "./ExperimentTimeSeriesBlock";
import ExperimentTrafficBlock from "./ExperimentTrafficBlock";
import SqlExplorerBlock from "./SqlExplorerBlock";
import {
  BlockLoadingSnapshot,
  BlockNeedsConfiguration,
  BlockMissingData,
  BlockMissingHealthCheck,
  BlockObjectMissing,
  BlockRenderError,
} from "./BlockErrorStates";
import MetricExplorerBlock from "./MetricExplorerBlock";
import ProductAnalyticsExplorerBlock from "./ProductAnalyticsExplorerBlock";

// Typescript helpers for passing objects to the block components based on id fields
interface BlockIdFieldToObjectMap {
  experimentId: ExperimentInterfaceStringDates;
  metricIds: ExperimentMetricDefinition[];
  factMetricId: FactMetricInterface;
  savedQueryId: SavedQuery;
  metricAnalysisId: MetricAnalysisInterface;
}
type ObjectProps<Block> = {
  [K in keyof BlockIdFieldToObjectMap as K extends keyof Block
    ? // Formatting to strip the trailing Id or Ids so metricId: string becomes metric: ExperimentMetricDefinition
      K extends `${infer Base}Id`
      ? Base
      : K extends `${infer Base}Ids`
        ? `${Base}s`
        : never
    : never]: BlockIdFieldToObjectMap[K];
};

export type BlockProps<T extends DashboardBlockInterface> = {
  isTabActive: boolean;
  block: DashboardBlockInterfaceOrData<T>;
  dashboardGlobalControls?: DashboardInterface["globalControls"];
  dashboardComparison?: DashboardInterface["comparison"];
  blockIndex?: number;
  setBlock: undefined | React.Dispatch<DashboardBlockInterfaceOrData<T>>;
  snapshot: ExperimentSnapshotInterface;
  analysis: ExperimentSnapshotAnalysis;
  mutate: () => void;
  isEditing: boolean;
  ssrPolyfills?: SSRPolyfills;
  // Set where no dashboard header runs the blocks, so a block runs itself
  selfUpdate?: boolean;
  // A spot in the block's title row for the block's own action
  headerActionSlot?: HTMLElement | null;
} & ObjectProps<T>;

interface Props<DashboardBlock extends DashboardBlockInterface> {
  isTabActive: boolean;
  block: DashboardBlockInterfaceOrData<DashboardBlock>;
  dashboardGlobalControls?: DashboardInterface["globalControls"];
  dashboardComparison?: DashboardInterface["comparison"];
  blockIndex?: number;
  isFocused: boolean;
  isEditing: boolean;
  editingBlock: boolean;
  canMoveBlock: boolean;
  disableBlock: "full" | "partial" | "none";
  scrollAreaRef: null | React.MutableRefObject<HTMLDivElement | null>;
  setBlock:
    | undefined
    | React.Dispatch<DashboardBlockInterfaceOrData<DashboardBlock>>;
  editBlock: () => void;
  duplicateBlock: () => void;
  deleteBlock: () => void;
  addBlockBefore?: (bType: DashboardBlockType) => void;
  addBlockAfter?: (bType: DashboardBlockType) => void;
  isGeneralDashboard: boolean;
  mutate: () => void;
  canEdit?: boolean;
  setIsEditing?: (value: boolean) => void;
  enterEditModeForBlock?: (blockIndex: number) => void;
  // Takes the block out of the draft, from its settings menu.
  removeBlock?: (blockIndex: number) => Promise<void> | void;
  selfUpdate?: boolean;
}

const BLOCK_COMPONENTS: {
  [B in DashboardBlockInterface as B["type"]]: React.FC<BlockProps<B>>;
} = {
  markdown: MarkdownBlock,
  "experiment-metadata": ExperimentMetadataBlock,
  "experiment-metric": ExperimentMetricBlock,
  "metric-experiments": MetricExperimentsBlock,
  "experiments-scaled-impact": ExperimentsScaledImpactBlock,
  "experiments-win-rate": ExperimentsWinRateBlock,
  "experiments-status": ExperimentsStatusBlock,
  "experiment-dimension": ExperimentDimensionBlock,
  "experiment-time-series": ExperimentTimeSeriesBlock,
  "experiment-traffic": ExperimentTrafficBlock,
  "sql-explorer": SqlExplorerBlock,
  "metric-explorer": MetricExplorerBlock,
  "metric-exploration": ProductAnalyticsExplorerBlock,
  "fact-table-exploration": ProductAnalyticsExplorerBlock,
  "data-source-exploration": ProductAnalyticsExplorerBlock,
  "sql-exploration": ProductAnalyticsExplorerBlock,
  "funnel-exploration": ProductAnalyticsExplorerBlock,
};

export default function DashboardBlock<T extends DashboardBlockInterface>({
  isTabActive,
  block,
  dashboardGlobalControls,
  dashboardComparison,
  blockIndex,
  isEditing,
  isFocused,
  editingBlock,
  canMoveBlock,
  disableBlock,
  scrollAreaRef,
  setBlock,
  editBlock,
  duplicateBlock,
  deleteBlock,
  addBlockBefore,
  addBlockAfter,
  isGeneralDashboard,
  mutate,
  canEdit,
  setIsEditing,
  enterEditModeForBlock,
  removeBlock,
  selfUpdate = false,
}: Props<T>) {
  const { experimentsMap, loading: experimentsLoading } = useExperiments();
  const {
    getExperimentMetricById,
    metricGroups,
    getFactMetricById,
    ready: definitionsReady,
  } = useDefinitions();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const {
    snapshot,
    analysis,
    loading: dashboardSnapshotLoading,
  } = useDashboardSnapshot(block, setBlock);
  const { savedQueriesMap, loading: dashboardContextLoading } = useContext(
    DashboardSnapshotContext,
  );
  const { metricAnalysis, loading: metricAnalysisLoading } =
    useDashboardMetricAnalysis(block, setBlock);
  const blockHasSavedQuery = blockHasFieldOfType(
    block,
    "savedQueryId",
    isString,
  );

  const [editTitle, setEditTitle] = useState(false);
  const [editDescription, setEditDescription] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState("");
  const startDescription = () => {
    setDescriptionDraft(block.description);
    setEditDescription(true);
  };
  const saveDescription = () => {
    setEditDescription(false);
    const description = descriptionDraft.trim();
    if (description !== block.description) {
      setBlock?.({ ...block, description });
    }
  };
  const [titleDraft, setTitleDraft] = useState("");
  const startRename = () => {
    setTitleDraft(block.title || getDefaultValueForTitle(block.type));
    setEditTitle(true);
  };
  const saveTitle = () => {
    setEditTitle(false);
    if (titleDraft !== (block.title || getDefaultValueForTitle(block.type))) {
      setBlock?.({ ...block, title: titleDraft });
    }
  };
  const [headerActionSlot, setHeaderActionSlot] =
    useState<HTMLDivElement | null>(null);
  const shouldShowGlobalControlOptOutBadge =
    Boolean(dashboardGlobalControls?.dateRange) &&
    isDashboardGlobalControlSupportedBlock(block) &&
    !blockUsesDashboardDateControl(block);
  // Experiment blocks follow the dashboard's experiment filters via a single
  // per-block toggle; surface a badge when a block has opted out while the
  // dashboard has active filters it could follow.
  const shouldShowExperimentFilterOptOutBadge =
    isDashboardExperimentBlock(block) &&
    experimentBlockOptedOutOfGlobalFilters(block, dashboardGlobalControls);

  // Type guards for sql-explorer blocks
  const isSqlExplorerWithDataVizIndex = (
    b: typeof block,
  ): b is typeof block & { dataVizConfigIndex: number } => {
    return (
      b.type === "sql-explorer" &&
      blockHasFieldOfType(b, "dataVizConfigIndex", isNumber)
    );
  };

  const isSqlExplorerWithBlockConfig = (
    b: typeof block,
  ): b is typeof block & { blockConfig: string[] } => {
    return b.type === "sql-explorer" && "blockConfig" in b;
  };

  // Use the API directly when the saved query hasn't been attached to the dashboard yet (when editing)
  const shouldFetchSavedQuery = () =>
    blockHasSavedQuery && !savedQueriesMap.has(block.savedQueryId);
  const { data: savedQueryData, isLoading: savedQueryLoading } = useApi<{
    status: number;
    savedQuery: SavedQuery;
  }>(`/saved-queries/${blockHasSavedQuery ? block.savedQueryId : ""}`, {
    shouldRun: shouldFetchSavedQuery,
  });

  const blockHasMetricAnalysis = blockHasFieldOfType(
    block,
    "metricAnalysisId",
    isString,
  );
  const BlockComponent = BLOCK_COMPONENTS[block.type] as React.FC<
    BlockProps<T>
  >;

  // Get objects referenced by ID so the block component doesn't need to handle them being missing
  let objectProps: Partial<ObjectProps<T>> = {};
  const blockHasExperiment = blockHasFieldOfType(
    block,
    "experimentId",
    isString,
  );
  const blockExperiment = blockHasExperiment
    ? experimentsMap.get(block.experimentId)
    : undefined;
  if (blockHasExperiment) {
    objectProps = { ...objectProps, experiment: blockExperiment };
  }
  const blockHasMetrics = blockHasFieldOfType(
    block,
    "metricIds",
    (val): val is string[] => Array.isArray(val),
  );
  if (blockHasMetrics && blockHasExperiment) {
    // TypeScript needs help here - blockHasMetrics narrows the type but TS can't infer it
    const blockWithMetrics = block as Extract<T, { metricIds: string[] }>;
    const blockMetricIds = blockWithMetrics.metricIds;
    const hasGoalSelector = blockMetricIds.includes("experiment-goal");
    const hasSecondarySelector = blockMetricIds.includes(
      "experiment-secondary",
    );
    const hasGuardrailSelector = blockMetricIds.includes(
      "experiment-guardrail",
    );

    let baseMetricIds: string[] = [];
    if (hasGoalSelector || hasSecondarySelector || hasGuardrailSelector) {
      // If any selector is present, include metrics from those categories
      if (hasGoalSelector) {
        baseMetricIds.push(...(blockExperiment?.goalMetrics ?? []));
      }
      if (hasSecondarySelector) {
        baseMetricIds.push(...(blockExperiment?.secondaryMetrics ?? []));
      }
      if (hasGuardrailSelector) {
        baseMetricIds.push(...(blockExperiment?.guardrailMetrics ?? []));
      }
    } else {
      // No selectors - include all metrics (equivalent to "all")
      baseMetricIds = [
        ...(blockExperiment?.goalMetrics ?? []),
        ...(blockExperiment?.secondaryMetrics ?? []),
        ...(blockExperiment?.guardrailMetrics ?? []),
      ];
    }

    let expandedMetricIds = expandMetricGroups(baseMetricIds, metricGroups);

    // Filter by actual metric IDs (excluding selector IDs)
    const actualMetricIds = blockMetricIds.filter(
      (id) =>
        ![
          "experiment-goal",
          "experiment-secondary",
          "experiment-guardrail",
        ].includes(id),
    );
    if (actualMetricIds.length > 0) {
      const filteredMetricIds = expandMetricGroups(
        actualMetricIds,
        metricGroups,
      );
      const filteredMetricIdsSet = new Set(filteredMetricIds);
      expandedMetricIds = expandedMetricIds.filter((id) =>
        filteredMetricIdsSet.has(id),
      );
    }

    const blockMetrics = expandedMetricIds
      .map(getExperimentMetricById)
      .filter(isDefined);
    objectProps = { ...objectProps, metrics: blockMetrics };
  }

  const blockSavedQuery = blockHasSavedQuery
    ? (savedQueriesMap.get(block.savedQueryId) ?? savedQueryData?.savedQuery)
    : undefined;
  if (blockHasSavedQuery) {
    objectProps = {
      ...objectProps,
      savedQuery: blockSavedQuery,
    };
  }

  if (blockHasMetricAnalysis) {
    objectProps = {
      ...objectProps,
      metricAnalysis,
    };
  }

  const blockHasFactMetric = blockHasFieldOfType(
    block,
    "factMetricId",
    isString,
  );
  const blockFactMetric = blockHasFactMetric
    ? getFactMetricById(block.factMetricId)
    : undefined;
  if (blockHasFactMetric) {
    objectProps = {
      ...objectProps,
      factMetric: blockFactMetric,
    };
  }

  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollToBlock = () => {
    if (!scrollRef.current || !scrollAreaRef?.current) return;
    // react-grid-layout positions every block via `position: absolute` +
    // `transform: translate(...)`, leaving `offsetTop` at 0. Use rect math
    // against the current scroll position so we land on the block regardless
    // of how RGL positions it.
    const blockRect = scrollRef.current.getBoundingClientRect();
    const scrollRect = scrollAreaRef.current.getBoundingClientRect();
    const top =
      scrollAreaRef.current.scrollTop + (blockRect.top - scrollRect.top);
    scrollAreaRef.current.scrollTo({
      left: 0,
      top,
      behavior: "smooth",
    });
  };
  useEffect(() => {
    if (editingBlock || isFocused) setTimeout(() => scrollToBlock(), 100);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingBlock, isFocused]);

  // Blocks with metrics don't need configuration - empty metricIds means "all metrics"
  // Selector IDs (experiment-goal, experiment-secondary, experiment-guardrail) are also valid
  const blockNeedsConfiguration =
    (blockHasFieldOfType(block, "dimensionId", isString) &&
      block.dimensionId.length === 0) ||
    (blockHasSavedQuery &&
      (block.savedQueryId.length === 0 || !blockSavedQuery)) ||
    (blockHasSavedQuery &&
      block.type === "sql-explorer" &&
      (isSqlExplorerWithDataVizIndex(block)
        ? block.dataVizConfigIndex === -1 ||
          !blockSavedQuery?.dataVizConfig?.[block.dataVizConfigIndex]
        : isSqlExplorerWithBlockConfig(block)
          ? !block.blockConfig || block.blockConfig.length === 0
          : true)) ||
    (blockHasFactMetric &&
      (block.factMetricId.length === 0 || !blockFactMetric)) ||
    (blockHasMetricAnalysis &&
      (block.metricAnalysisId.length === 0 || !metricAnalysis)) ||
    ((block.type === "metric-exploration" ||
      block.type === "fact-table-exploration" ||
      block.type === "data-source-exploration" ||
      block.type === "sql-exploration" ||
      block.type === "funnel-exploration") &&
      !isSubmittableConfig(block.config));

  const blockMissingHealthCheck =
    block.type === "experiment-traffic" &&
    block.showTimeseries &&
    !snapshot?.health?.traffic;

  const builderOn = useFeatureIsOn<AppFeatures>("new-dashboard-builder");
  // The builder has no edit mode: a block renames wherever it can be moved.
  const canEditTitle =
    (isEditing || (builderOn && canMoveBlock)) &&
    disableBlock === "none" &&
    !isFocused;
  const canEditDescription = builderOn && canEditTitle && !!setBlock;
  const blockTitle =
    block.title || getDefaultValueForTitle(block.type) || blockLabel(block);
  const canDrag = canMoveBlock && disableBlock !== "full";
  const menuWrapStyle = builderOn
    ? { display: "flex", alignItems: "center" }
    : undefined;

  // Only experiment-result blocks require experiment snapshots/analysis.
  // Non-experiment blocks (e.g., markdown, experiment-metadata) should not show
  // "No data yet" just because there's no snapshot.
  const experimentResultBlockTypes = [
    "experiment-metric",
    "experiment-dimension",
    "experiment-time-series",
    "experiment-traffic",
  ] as const;
  const requiresSnapshot = (
    experimentResultBlockTypes as readonly string[]
  ).includes(block.type as string);

  function getDefaultValueForTitle(
    blockType: DashboardBlockInterface["type"],
  ): string {
    return blockType === "markdown" ? "" : BLOCK_TYPE_INFO[blockType].name;
  }

  // Clicked to edit; inside the content, so the wheel still scrolls the block.
  const editOverlay = isEditing && !editingBlock && disableBlock === "none" && (
    <div
      style={{
        position: "absolute",
        inset: 0,
        backgroundColor:
          "color-mix(in srgb, var(--violet-a3) 30%, transparent)",
        cursor: "pointer",
        // This will make the underlying block non-interactive
        // The user must click this overlay to enter editing mode and then they can interact
        opacity: 0.01,
        zIndex: 999,
        borderRadius: 6,
      }}
      className="fade-hover"
      onClick={(e) => {
        e.stopPropagation();
        editBlock();
      }}
    />
  );
  const fills = !!BLOCK_TYPE_INFO[block.type].fills;
  const content = (
    <Flex
      direction="column"
      flexGrow="1"
      minHeight="0"
      px="4"
      pb="3"
      position="relative"
    >
      {editOverlay}
      {builderOn ? null : <Text>{block.description}</Text>}
      <Flex
        direction="column"
        flexGrow="1"
        minHeight="0"
        mt={builderOn ? "2" : undefined}
      >
        {/* Check for possible error states to ensure block component has all necessary data */}
        {!definitionsReady ||
        experimentsLoading ||
        dashboardSnapshotLoading ||
        metricAnalysisLoading ||
        dashboardContextLoading ||
        (blockHasSavedQuery && savedQueryLoading) ||
        (blockHasMetricAnalysis && metricAnalysisLoading) ? (
          <BlockLoadingSnapshot />
        ) : blockNeedsConfiguration ? (
          <BlockNeedsConfiguration block={block} />
        ) : requiresSnapshot &&
          (!snapshot || !analysis || !analysis.results[0]) ? (
          <BlockMissingData />
        ) : blockMissingHealthCheck ? (
          <BlockMissingHealthCheck />
        ) : Object.keys(objectProps).some(
            (key) =>
              !isDefined(objectProps[key]) ||
              (Array.isArray(objectProps[key]) &&
                objectProps[key].some((el) => !isDefined(el))),
          ) ? (
          <BlockObjectMissing block={block} />
        ) : (
          <ErrorBoundary fallback={<BlockRenderError block={block} />}>
            <BlockComponent
              isTabActive={isTabActive}
              block={block}
              dashboardGlobalControls={dashboardGlobalControls}
              dashboardComparison={dashboardComparison}
              blockIndex={blockIndex}
              setBlock={setBlock}
              isEditing={isEditing}
              snapshot={
                requiresSnapshot
                  ? (snapshot as ExperimentSnapshotInterface)
                  : ({} as ExperimentSnapshotInterface)
              }
              analysis={
                requiresSnapshot
                  ? (analysis as ExperimentSnapshotAnalysis)
                  : ({} as ExperimentSnapshotAnalysis)
              }
              mutate={mutate}
              selfUpdate={selfUpdate}
              headerActionSlot={headerActionSlot}
              // objectProps should be validated above to actually contain all the keys and not be Partial
              {...(objectProps as unknown as ObjectProps<T>)}
            />
          </ErrorBoundary>
        )}
      </Flex>
    </Flex>
  );

  return (
    <Flex
      ref={scrollRef}
      className={clsx("appbox dashboard-block mb-0 position-relative", {
        "border-violet": editingBlock || isFocused,
        "dashboard-disabled": disableBlock === "full",
      })}
      style={{ overflow: "hidden", height: "100%", width: "100%" }}
      direction="column"
    >
      <Flex
        align="center"
        mb={builderOn ? undefined : "2"}
        px="4"
        pt="3"
        // Tall enough for the inline title field, so opening it moves nothing.
        minHeight={
          builderOn ? "calc(var(--space-3) + var(--space-5))" : undefined
        }
        className={builderOn ? styles.hoverReveal : undefined}
      >
        {!builderOn && isEditing && canMoveBlock && disableBlock !== "full" && (
          <IconButton
            className="dashboard-block-drag-handle"
            variant="ghost"
            size="1"
            mr="2"
            aria-label="Drag to reorder block"
            // Only swallow click (which would otherwise toggle title edit) -
            // mousedown must bubble to RGL so the drag actually starts.
            onClick={(e) => e.stopPropagation()}
            style={{ cursor: "grab", touchAction: "none" }}
          >
            <PiDotsSixVertical />
          </IconButton>
        )}
        {canEditTitle && editTitle && setBlock && builderOn ? (
          // Inline, at the row's own height; leaving the field drops the change.
          <Flex align="center" gap="3" flexGrow="1" minWidth="0" mr="4">
            <Box flexGrow="1" minWidth="0">
              <TextField
                size="sm"
                autoFocus
                aria-label="Block title"
                placeholder="Title"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onFocus={(e) => e.target.select()}
                onBlur={() => setEditTitle(false)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveTitle();
                  if (e.key === "Escape") setEditTitle(false);
                }}
              />
            </Box>
            <BlockActionButton
              tip="Save"
              aria-label="Save title"
              // Keeps the field focused, so the click lands before the blur resets it.
              onMouseDown={(e) => e.preventDefault()}
              onClick={saveTitle}
            >
              <PiCheck />
            </BlockActionButton>
            <BlockActionButton
              tip="Cancel"
              color="gray"
              aria-label="Cancel rename"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setEditTitle(false)}
            >
              <PiX />
            </BlockActionButton>
          </Flex>
        ) : canEditTitle && editTitle && setBlock ? (
          <Field
            size="legacy"
            autoFocus
            defaultValue={block.title || getDefaultValueForTitle(block.type)}
            placeholder="Title"
            onFocus={(e) => {
              e.target.select();
            }}
            onBlur={(e) => {
              setEditTitle(false);
              const title = e.target.value;
              if (title !== block.title) {
                setBlock({ ...block, title });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                (e.target as HTMLInputElement).blur();
              } else if (e.key === "Escape") {
                setEditTitle(false);
              }
            }}
            containerClassName="flex-1"
          />
        ) : (
          // The whole title bar drags the block; a click on it is not swallowed.
          <Flex
            align="center"
            flexGrow="1"
            minWidth="0"
            mr={builderOn ? "2" : undefined}
            className={
              builderOn && canDrag ? "dashboard-block-drag-handle" : undefined
            }
            style={
              builderOn
                ? canDrag
                  ? { touchAction: "none" }
                  : undefined
                : // No box of its own: the title and the spacer lay out in the header row.
                  { display: "contents" }
            }
          >
            <h4
              onDoubleClick={
                canEditTitle
                  ? (e) => {
                      e.preventDefault();
                      startRename();
                    }
                  : undefined
              }
              style={{
                margin: 0,
                ...(builderOn
                  ? { fontSize: "var(--font-size-3)", fontWeight: 600 }
                  : {}),
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                flexShrink: 1,
              }}
            >
              {block.title || getDefaultValueForTitle(block.type)}
            </h4>
            {!canEditTitle ? null : builderOn ? (
              <Flex ml="2">
                <BlockActionButton
                  tip="Rename"
                  color="gray"
                  className={styles.revealOnHover}
                  aria-label={`Rename ${blockTitle}`}
                  onClick={startRename}
                >
                  <PiPencilSimple />
                </BlockActionButton>
              </Flex>
            ) : (
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  setEditTitle(true);
                }}
                className={clsx("ml-2", builderOn && styles.revealOnHover)}
                style={{ color: "var(--violet-9)" }}
                title="Edit Title"
              >
                <PiPencilSimpleFill />
              </a>
            )}
            {shouldShowGlobalControlOptOutBadge ? (
              <Badge
                label="Uses block date filter"
                color="gray"
                variant="soft"
                size="xs"
                ml="2"
              />
            ) : null}
            {shouldShowExperimentFilterOptOutBadge ? (
              <Badge
                label="Uses block filters"
                color="gray"
                variant="soft"
                size="xs"
                ml="2"
              />
            ) : null}
            {builderOn ? null : (
              <div style={{ flexGrow: 1, marginRight: 30 }} />
            )}
          </Flex>
        )}
        {builderOn && "id" in block && block.id ? (
          <Flex
            align="center"
            // Ghost buttons pull their own padding back in; this leaves their hover squares a hair apart.
            gap="3"
            data-block-actions
          >
            <DashboardBlockAskAI blockId={block.id} blockTitle={blockTitle} />
            {/* Only a chart over time has a day to mark. */}
            {"config" in block &&
            ["line", "area"].includes(block.config?.chartType ?? "") ? (
              <DashboardBlockAnnotations
                blockId={block.id}
                blockTitle={blockTitle}
              />
            ) : null}
            {/* Where the menu below is hidden, this one edits or deletes the block. */}
            {!isEditing &&
            canEdit &&
            !setIsEditing &&
            enterEditModeForBlock &&
            typeof blockIndex === "number" ? (
              <DropdownMenu
                variant="soft"
                menuPlacement="end"
                menuWidth={200}
                trigger={
                  <BlockActionButton
                    tip="Block settings"
                    color="gray"
                    aria-label={`Settings for ${blockTitle}`}
                  >
                    <PiGear />
                  </BlockActionButton>
                }
              >
                <DropdownMenuItem
                  onClick={() => enterEditModeForBlock(blockIndex)}
                >
                  Edit
                </DropdownMenuItem>
                {removeBlock ? (
                  <>
                    <DropdownMenuSeparator />
                    {/* Stays open with a spinner, and shows a failure on the item itself. */}
                    <DropdownMenuItem
                      color="red"
                      keepOpenWhileLoading
                      onClick={() => removeBlock(blockIndex)}
                    >
                      Delete
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenu>
            ) : null}
          </Flex>
        ) : null}

        {selfUpdate && <Flex ref={setHeaderActionSlot} align="center" />}
        {isEditing ? (
          <Box style={menuWrapStyle}>
            {!editingBlock && (
              <DropdownMenu
                open={dropdownOpen}
                onOpenChange={setDropdownOpen}
                variant="soft"
                menuPlacement="end"
                trigger={
                  <MoreMenuTrigger
                    size="sm"
                    label={`More actions for ${block.title || BLOCK_TYPE_INFO[block.type].name}`}
                    onClick={(e) => e.stopPropagation()}
                  />
                }
              >
                <DropdownMenuItem
                  onClick={(e) => {
                    e.stopPropagation();
                    editBlock();
                    setDropdownOpen(false);
                  }}
                >
                  Edit
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={(e) => {
                    e.stopPropagation();
                    duplicateBlock();
                    setDropdownOpen(false);
                  }}
                >
                  Duplicate
                </DropdownMenuItem>
                {disableBlock === "none" && addBlockBefore && addBlockAfter && (
                  <>
                    <DropdownSubMenu trigger="Add block before">
                      <DashboardBlockTypeMenuItems
                        isGeneralDashboard={isGeneralDashboard}
                        onSelect={(bType) => {
                          addBlockBefore(bType);
                          setDropdownOpen(false);
                        }}
                      />
                    </DropdownSubMenu>
                    <DropdownSubMenu trigger="Add block after">
                      <DashboardBlockTypeMenuItems
                        isGeneralDashboard={isGeneralDashboard}
                        onSelect={(bType) => {
                          addBlockAfter(bType);
                          setDropdownOpen(false);
                        }}
                      />
                    </DropdownSubMenu>
                  </>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteBlock();
                    setDropdownOpen(false);
                  }}
                  color="red"
                >
                  Delete
                </DropdownMenuItem>
              </DropdownMenu>
            )}
          </Box>
        ) : canEdit && setIsEditing ? (
          <Box style={menuWrapStyle}>
            <DropdownMenu
              open={dropdownOpen}
              onOpenChange={setDropdownOpen}
              variant="soft"
              menuPlacement="end"
              trigger={
                <MoreMenuTrigger
                  size="sm"
                  label={`More actions for ${block.title || BLOCK_TYPE_INFO[block.type].name}`}
                  onClick={(e) => e.stopPropagation()}
                />
              }
            >
              <DropdownMenuItem
                onClick={(e) => {
                  e.stopPropagation();
                  if (typeof blockIndex === "number" && enterEditModeForBlock) {
                    enterEditModeForBlock(blockIndex);
                  } else {
                    setIsEditing(true);
                  }
                  setDropdownOpen(false);
                }}
              >
                Edit
              </DropdownMenuItem>
            </DropdownMenu>
          </Box>
        ) : null}
      </Flex>
      {/* Above the content, whose edit overlay would take the click. */}
      {builderOn && (block.description || canEditDescription) ? (
        // As tall as the field, so switching to it moves nothing.
        <Flex
          px="4"
          pt="1"
          align="center"
          minHeight={
            canEditDescription
              ? "calc(var(--space-1) + var(--space-5))"
              : undefined
          }
          className={styles.hoverReveal}
        >
          {canEditDescription && editDescription ? (
            // Leaving the editor drops the change; tabbing to Save or Cancel stays inside it.
            <Flex
              align="center"
              gap="3"
              flexGrow="1"
              minWidth="0"
              mr="4"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) {
                  setEditDescription(false);
                }
              }}
            >
              <Flex direction="column" flexGrow="1" minWidth="0">
                <TextField
                  size="sm"
                  autoFocus
                  aria-label="Block description"
                  placeholder="Add a description"
                  value={descriptionDraft}
                  onChange={(e) => setDescriptionDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") saveDescription();
                    if (e.key === "Escape") setEditDescription(false);
                  }}
                />
              </Flex>
              <Tooltip content="Save">
                <IconButton
                  variant="ghost"
                  size="1"
                  aria-label="Save description"
                  // Keeps the field focused, so the click lands before the blur resets it.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={saveDescription}
                >
                  <PiCheck />
                </IconButton>
              </Tooltip>
              <Tooltip content="Cancel">
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="1"
                  aria-label="Cancel description edit"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setEditDescription(false)}
                >
                  <PiX />
                </IconButton>
              </Tooltip>
            </Flex>
          ) : canEditDescription ? (
            <Flex align="center" gap="1" minWidth="0">
              <Text size="1" color="gray">
                {block.description || "Add a description"}
              </Text>
              <Tooltip content="Edit description">
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="1"
                  aria-label={`Edit description of ${block.title || getDefaultValueForTitle(block.type)}`}
                  className={styles.revealOnHover}
                  onClick={startDescription}
                >
                  <PiPencilSimple />
                </IconButton>
              </Tooltip>
            </Flex>
          ) : (
            <Text size="1" color="gray">
              {block.description}
            </Text>
          )}
        </Flex>
      ) : null}
      {/* The title and its menu stay put while the content scrolls, unless
          the block's own content does. */}
      {fills ? (
        // Sized to the block, down to what its type's minimum height leaves;
        // a block drawn smaller scrolls.
        <ScrollArea
          fill
          fillMinHeight={`${
            gridRowsToPixels(
              getBlockSizeBoundsForBlock(block).minH,
              DASHBOARD_GRID_ROW_HEIGHT_DEFAULT,
            ) - BLOCK_CHROME_PX
          }px`}
          edgeCue="fade"
          style={{ flex: 1, minHeight: 0 }}
        >
          {content}
        </ScrollArea>
      ) : (
        <ScrollArea
          fill
          direction="both"
          edgeCue="fade"
          style={{ flex: 1, minHeight: 0 }}
        >
          {content}
        </ScrollArea>
      )}
    </Flex>
  );
}
