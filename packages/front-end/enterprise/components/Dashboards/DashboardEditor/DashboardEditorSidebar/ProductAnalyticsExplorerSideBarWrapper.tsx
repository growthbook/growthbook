import { ReactNode, useCallback, useEffect, useMemo } from "react";
import {
  DashboardBlockInterfaceOrData,
  DashboardInterface,
  MetricExplorationBlockInterface,
  FactTableExplorationBlockInterface,
  DataSourceExplorationBlockInterface,
  SqlExplorationBlockInterface,
  blockUsesDashboardDateControl,
  FunnelExplorationBlockInterface,
  getEffectiveExplorationConfig,
  restoreBlockLocalDateControls,
} from "shared/enterprise";
import type { BlockComparison } from "shared/enterprise";
import { isEqual } from "lodash";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import type { AppFeatures } from "shared/types/app-features";
import TextField from "@/ui/TextField";
import { BLOCK_TYPE_INFO } from "@/enterprise/components/Dashboards/DashboardEditor/dashboardBlockTypes";
import ExplorerSideBar from "@/enterprise/components/ProductAnalytics/SideBar/ExplorerSideBar";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import { stripExplorerDraftFields } from "@/enterprise/components/ProductAnalytics/util";
import { getBigNumberTilesHeightAfterEdit } from "@/enterprise/components/Dashboards/DashboardEditor/dashboardLayout";

export default function ProductAnalyticsExplorerSideBarWrapper({
  block,
  setBlock,
  dashboardGlobalControls,
  invalidateStaleResults = true,
  hideDataSourceSelector = false,
  sqlExploreConfigOnly = false,
  dashboardHeaderLeadingContent,
}: {
  block: DashboardBlockInterfaceOrData<
    | MetricExplorationBlockInterface
    | FactTableExplorationBlockInterface
    | DataSourceExplorationBlockInterface
    | SqlExplorationBlockInterface
    | FunnelExplorationBlockInterface
  >;
  setBlock: React.Dispatch<
    DashboardBlockInterfaceOrData<
      | MetricExplorationBlockInterface
      | FactTableExplorationBlockInterface
      | DataSourceExplorationBlockInterface
      | SqlExplorationBlockInterface
      | FunnelExplorationBlockInterface
    >
  >;
  dashboardGlobalControls?: DashboardInterface["globalControls"];
  invalidateStaleResults?: boolean;
  hideDataSourceSelector?: boolean;
  sqlExploreConfigOnly?: boolean;
  dashboardHeaderLeadingContent?: ReactNode;
}) {
  const {
    needsFetch,
    needsUpdate,
    draftExploreState,
    setDraftExploreState,
    handleSubmit,
    comparisonMode,
    linkedFunnelMetricId,
  } = useExplorerContext();
  const builderOn = useFeatureIsOn<AppFeatures>("new-dashboard-builder");
  const explorerAnalysisId =
    "explorerAnalysisId" in block ? block.explorerAnalysisId : undefined;
  const dateControlledBlock = blockUsesDashboardDateControl(block)
    ? block
    : null;
  const usesDashboardDateRange =
    dateControlledBlock !== null && Boolean(dashboardGlobalControls?.dateRange);
  const getEffectiveDraftConfig = useCallback(
    () =>
      usesDashboardDateRange && dateControlledBlock
        ? ({
            ...getEffectiveExplorationConfig(
              {
                ...dateControlledBlock,
                config: stripExplorerDraftFields(
                  draftExploreState,
                ) as typeof dateControlledBlock.config,
              } as typeof dateControlledBlock,
              { globalControls: dashboardGlobalControls },
            ),
            previousTimeFrame: draftExploreState.previousTimeFrame,
          } as typeof draftExploreState)
        : draftExploreState,
    [
      dashboardGlobalControls,
      dateControlledBlock,
      draftExploreState,
      usesDashboardDateRange,
    ],
  );

  const nextComparison = useMemo<BlockComparison | undefined>(() => {
    const previousTimeFrame = draftExploreState.previousTimeFrame;
    if (!previousTimeFrame) return undefined;

    return {
      enabled: true,
      mode: comparisonMode,
      // Only a hand-picked window needs persisting; the derived modes roll.
      ...(comparisonMode === "custom" ? { previousTimeFrame } : {}),
    };
  }, [comparisonMode, draftExploreState.previousTimeFrame]);
  const blockLinkedMetricId =
    "linkedFunnelMetricId" in block
      ? (block.linkedFunnelMetricId ?? null)
      : null;
  const linkedMetricChanged = linkedFunnelMetricId !== blockLinkedMetricId;

  useEffect(() => {
    const nextDraftConfig = stripExplorerDraftFields(draftExploreState);
    const nextConfig =
      usesDashboardDateRange && dateControlledBlock
        ? restoreBlockLocalDateControls(
            nextDraftConfig as typeof dateControlledBlock.config,
            dateControlledBlock.config,
          )
        : nextDraftConfig;
    const shouldInvalidateResults =
      needsFetch && invalidateStaleResults && Boolean(explorerAnalysisId);
    const comparisonChanged =
      needsUpdate && !isEqual(block.comparison, nextComparison);
    if (
      (needsUpdate && !isEqual(block.config, nextConfig)) ||
      comparisonChanged ||
      shouldInvalidateResults ||
      linkedMetricChanged
    ) {
      let tilesLayout: typeof block.layout;
      if (block.layout) {
        const h = getBigNumberTilesHeightAfterEdit(
          block.config,
          nextConfig,
          block.layout,
        );
        if (h !== null) tilesLayout = { ...block.layout, h };
      }
      setBlock({
        ...block,
        ...(tilesLayout ? { layout: tilesLayout } : {}),
        config: nextConfig,
        comparison: nextComparison,
        // Only invalidate the cached analysis when the change requires new data
        explorerAnalysisId:
          needsFetch && invalidateStaleResults ? "" : block.explorerAnalysisId,
        comparisonExplorerAnalysisId:
          nextComparison && (!needsFetch || !invalidateStaleResults)
            ? block.comparisonExplorerAnalysisId
            : undefined,
        ...(block.type === "funnel-exploration"
          ? { linkedFunnelMetricId }
          : {}),
      } as
        | MetricExplorationBlockInterface
        | FactTableExplorationBlockInterface
        | DataSourceExplorationBlockInterface
        | SqlExplorationBlockInterface
        | FunnelExplorationBlockInterface);
    }
  }, [
    needsFetch,
    needsUpdate,
    invalidateStaleResults,
    setBlock,
    block,
    draftExploreState,
    dashboardGlobalControls,
    dateControlledBlock,
    nextComparison,
    usesDashboardDateRange,
    explorerAnalysisId,
    linkedMetricChanged,
    linkedFunnelMetricId,
  ]);

  return (
    <>
      <ExplorerSideBar
        renderingInDashboardSidebar
        hideDataSourceSelector={hideDataSourceSelector}
        sqlExploreConfigOnly={sqlExploreConfigOnly}
        dashboardHeaderLeadingContent={dashboardHeaderLeadingContent}
        chartSettingsLeadingContent={
          builderOn ? (
            <>
              <TextField
                label="Title"
                value={block.title}
                placeholder={BLOCK_TYPE_INFO[block.type].name}
                onChange={(e) =>
                  setBlock({ ...block, title: e.target.value } as typeof block)
                }
              />
              <TextField
                label="Description"
                value={block.description}
                placeholder="Add a description"
                onChange={(e) =>
                  setBlock({
                    ...block,
                    description: e.target.value,
                  } as typeof block)
                }
              />
            </>
          ) : undefined
        }
        dashboardDateRange={dashboardGlobalControls?.dateRange}
        useDashboardDateControl={usesDashboardDateRange}
        onSubmit={() =>
          handleSubmit({ force: true, config: getEffectiveDraftConfig() })
        }
        // Writes config, not just the flag: block.config is what reseeds the draft,
        // so this is what makes the edit survive a provider remount.
        onClaimDashboardDateRange={({ dateRange, granularity }) =>
          setBlock({
            ...block,
            globalControlSettings: {
              ...block.globalControlSettings,
              dateRange: false,
            },
            config: {
              ...block.config,
              dateRange,
              dimensions: granularity
                ? block.config.dimensions.map((dimension) =>
                    dimension.dimensionType === "date"
                      ? { ...dimension, dateGranularity: granularity }
                      : dimension,
                  )
                : block.config.dimensions,
            },
          } as
            | MetricExplorationBlockInterface
            | FactTableExplorationBlockInterface
            | DataSourceExplorationBlockInterface
            | FunnelExplorationBlockInterface)
        }
        onGlobalControlSettingsChange={(settings) => {
          const nextSettings = {
            ...block.globalControlSettings,
            ...settings,
          };
          if (settings.dateRange !== undefined) {
            setDraftExploreState((prev) => ({
              ...prev,
              dateRange:
                settings.dateRange && dashboardGlobalControls?.dateRange
                  ? dashboardGlobalControls.dateRange
                  : block.config.dateRange,
              dimensions: prev.dimensions.map((dimension) => {
                if (dimension.dimensionType !== "date") return dimension;
                if (
                  settings.dateRange &&
                  dashboardGlobalControls?.dateGranularity
                ) {
                  return {
                    ...dimension,
                    dateGranularity: dashboardGlobalControls.dateGranularity,
                  };
                }

                const blockDateDimension = block.config.dimensions.find(
                  (blockDimension) => blockDimension.dimensionType === "date",
                );
                return blockDateDimension
                  ? {
                      ...dimension,
                      dateGranularity: blockDateDimension.dateGranularity,
                    }
                  : dimension;
              }),
            }));
          }
          setBlock({
            ...block,
            globalControlSettings: nextSettings,
          } as
            | MetricExplorationBlockInterface
            | FactTableExplorationBlockInterface
            | DataSourceExplorationBlockInterface
            | SqlExplorationBlockInterface);
        }}
      />
    </>
  );
}
